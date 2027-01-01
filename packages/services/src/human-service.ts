import { randomUUID } from 'node:crypto';
import type { Stage } from '@ssoc/contracts';
import {
  assertStageTransition,
  DomainError,
  randomToken,
  sha256Hex
} from '@ssoc/domain';
import type { Storage } from '@ssoc/storage';
import { appendEventAndOutbox, newId, requireOrg } from './audit.js';
import { ALLOWED_CONFIG_PROPOSAL_KEYS, buildBusinessContextPatch, buildContextSnapshot } from './onboarding.js';
import type { ServiceConfig, WebSessionPrincipal } from './types.js';

/**
 * Human-only trusted web commands behind session + CSRF + RBAC.
 * Never exposed as MCP tools — LLMs cannot approve drafts, verify payments,
 * reconcile unknown attempts, activate campaigns, or acknowledge delivery handoff.
 */
export class HumanService {
  constructor(
    private readonly storage: Storage,
    private readonly config: ServiceConfig
  ) {}

  private now(): Date {
    return this.config.clock ? this.config.clock() : new Date();
  }

  private assertWorkspace(principal: WebSessionPrincipal) {
    if (!principal.activeOrgId || !principal.memberId || !principal.role) {
      throw new DomainError('FORBIDDEN', 'Active workspace membership required');
    }
    return { orgId: principal.activeOrgId, memberId: principal.memberId, role: principal.role };
  }

  async getReviewSnapshot(principal: WebSessionPrincipal, draftId: string) {
    const { orgId } = this.assertWorkspace(principal);
    const draft = await this.storage.drafts.findOne({ _id: draftId, orgId });
    if (!draft) throw new DomainError('NOT_FOUND', 'Draft review not found');
    const deal = await this.storage.deals.findOne({ _id: draft.dealId, orgId });
    const company = deal ? await this.storage.companies.findOne({ _id: deal.companyId, orgId }) : null;
    const assets = draft.assets.length
      ? await this.storage.assets
          .find({ _id: { $in: draft.assets.map((a) => a.id) }, orgId })
          .toArray()
      : [];
    const latestInbound = await this.storage.inbound
      .find({ orgId, dealId: draft.dealId })
      .sort({ at: -1 })
      .limit(1)
      .toArray();
    return {
      draft,
      deal,
      company,
      assets,
      latestInbound: latestInbound[0] ?? null
    };
  }

  /**
   * POST /v2/reviews/:id/decision { revision, digest, decision, selectedIds, requestKey }
   */
  async decideReview(
    principal: WebSessionPrincipal,
    draftId: string,
    input: {
      revision: number;
      digest: string;
      decision: 'approved' | 'rejected';
      selectedIds?: string[];
      requestKey: string;
    }
  ) {
    const { orgId, memberId, role } = this.assertWorkspace(principal);
    const now = this.now();

    const { result } = await this.storage.runIdempotent({
      orgId,
      memberId,
      tool: 'web_review_decision',
      requestKey: input.requestKey,
      payload: { draftId, ...input },
      fn: async (session) => {
        const draft = await this.storage.drafts.findOne({ _id: draftId, orgId }, { session });
        if (!draft) throw new DomainError('NOT_FOUND', 'Draft not found');
        if (draft.version !== input.revision) {
          throw new DomainError('STALE', `Draft revision mismatch: expected ${input.revision}, actual ${draft.version}`, {
            currentVersion: draft.version
          });
        }
        if (draft.digest !== input.digest) {
          throw new DomainError('POLICY_CHANGED', 'Draft digest mismatch; content changed before decision');
        }
        if (draft.reviewState !== 'pending') {
          throw new DomainError('INVALID_TRANSITION', `Draft is already in state "${draft.reviewState}"`);
        }

        const deal = await this.storage.deals.findOne({ _id: draft.dealId, orgId }, { session });
        if (!deal) throw new DomainError('NOT_FOUND', 'Deal not found');

        if (input.decision === 'approved') {
          if (deal.threadWatermark !== draft.threadWatermark) {
            throw new DomainError('STALE', 'New inbound arrived after this draft was created; review and recreate draft');
          }
          // Verify every referenced asset is still at the exact approved revision
          for (const ref of draft.assets) {
            const a = await this.storage.assets.findOne(
              { _id: ref.id, orgId, dealId: deal._id, version: ref.version },
              { session }
            );
            if (!a) {
              throw new DomainError('POLICY_CHANGED', `Asset ${ref.id} changed after draft creation; re-draft required`);
            }
          }
        }

        const grantExpiresAt =
          input.decision === 'approved'
            ? new Date(now.getTime() + this.config.grantTtlSeconds * 1000)
            : undefined;
        const nextVersion = draft.version + 1;
        await this.storage.drafts.updateOne(
          { _id: draft._id, orgId, version: draft.version, reviewState: 'pending' },
          {
            $set: {
              reviewState: input.decision,
              grantExpiresAt,
              reviewedByMemberId: memberId,
              reviewedAt: now,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );

        await appendEventAndOutbox(this.storage, session, {
          orgId,
          dealId: draft.dealId,
          entityType: 'draft',
          entityId: draft._id,
          type: `review.${input.decision}`,
          actorMemberId: memberId,
          actorRole: role,
          source: 'web',
          summary: `Human ${input.decision} draft ${draft._id} rev ${draft.version} (digest ${draft.digest.slice(0, 10)})`,
          revision: nextVersion,
          refs: [draft._id],
          at: now
        });

        return {
          draftId: draft._id,
          version: nextVersion,
          reviewState: input.decision,
          digest: draft.digest,
          grantExpiresAt: grantExpiresAt?.toISOString()
        };
      }
    });
    return result;
  }

  /**
   * POST /v2/attempts/:id/consume
   * One-time atomic transition reserved -> executing bound to executor instance and digest.
   * Returns no right to repeat provider action after an ambiguous response.
   */
  async consumeAttempt(
    principal: WebSessionPrincipal,
    attemptId: string,
    input: { executorInstance: string; digest: string; requestKey: string }
  ) {
    const { orgId, memberId, role } = this.assertWorkspace(principal);
    const now = this.now();

    const { result } = await this.storage.runIdempotent({
      orgId,
      memberId,
      tool: 'web_attempt_consume',
      requestKey: input.requestKey,
      payload: { attemptId, ...input },
      fn: async (session) => {
        const attempt = await this.storage.attempts.findOne({ _id: attemptId, orgId }, { session });
        if (!attempt) throw new DomainError('NOT_FOUND', 'Attempt not found');
        if (attempt.draftDigest !== input.digest) {
          throw new DomainError('POLICY_CHANGED', 'Attempt digest mismatch');
        }
        if (attempt.validUntil.getTime() <= now.getTime()) {
          await this.storage.attempts.updateOne(
            { _id: attempt._id, orgId, state: 'reserved' },
            { $set: { state: 'unknown', detail: 'Reservation window expired before consumption', updatedAt: now }, $inc: { version: 1 } },
            { session }
          );
          throw new DomainError('EXPIRED', 'Attempt reservation window expired');
        }
        if (attempt.state !== 'reserved') {
          throw new DomainError(
            'CONFLICT',
            `Attempt is in state "${attempt.state}" and cannot be executed again`
          );
        }

        // Last-second inbound recheck
        const deal = await this.storage.deals.findOne({ _id: attempt.dealId, orgId }, { session });
        const draft = await this.storage.drafts.findOne({ _id: attempt.draftId, orgId }, { session });
        if (deal && draft && deal.threadWatermark !== draft.threadWatermark) {
          throw new DomainError('STALE', 'New inbound arrived before dispatch; aborting execution');
        }

        const nonce = randomToken(24);
        const upd = await this.storage.attempts.updateOne(
          { _id: attempt._id, orgId, state: 'reserved', version: attempt.version },
          {
            $set: {
              state: 'executing',
              leaseOwner: input.executorInstance,
              consumeNonceHash: sha256Hex(nonce),
              consumedAt: now,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );
        if (upd.modifiedCount !== 1) {
          throw new DomainError('CONFLICT', 'Attempt was already consumed');
        }

        await appendEventAndOutbox(this.storage, session, {
          orgId,
          dealId: attempt.dealId,
          entityType: 'attempt',
          entityId: attempt._id,
          type: 'attempt.executing',
          actorMemberId: memberId,
          actorRole: role,
          source: 'web',
          summary: `Attempt ${attempt._id} atomically consumed by ${input.executorInstance}`,
          revision: attempt.version + 1,
          at: now
        });

        return {
          attemptId: attempt._id,
          version: attempt.version + 1,
          state: 'executing',
          oneTimeProof: nonce,
          channel: attempt.channel,
          destination: attempt.destination
        };
      }
    });
    return result;
  }

  /**
   * POST /v2/attempts/:id/reconcile { outcome, providerRef, evidenceId, expectedVersion, requestKey }
   */
  async reconcileAttempt(
    principal: WebSessionPrincipal,
    attemptId: string,
    input: {
      outcome: 'confirmed' | 'failed' | 'unknown';
      providerRef?: string;
      evidenceId?: string;
      detail?: string;
      expectedVersion: number;
      requestKey: string;
    }
  ) {
    const { orgId, memberId, role } = this.assertWorkspace(principal);
    const now = this.now();

    const { result } = await this.storage.runIdempotent({
      orgId,
      memberId,
      tool: 'web_attempt_reconcile',
      requestKey: input.requestKey,
      payload: { attemptId, ...input },
      fn: async (session) => {
        const attempt = await this.storage.attempts.findOne({ _id: attemptId, orgId }, { session });
        if (!attempt) throw new DomainError('NOT_FOUND', 'Attempt not found');
        if (attempt.version !== input.expectedVersion) {
          throw new DomainError('STALE', `Attempt version mismatch`, { currentVersion: attempt.version });
        }
        if (input.outcome === 'confirmed' && !input.providerRef && !input.evidenceId) {
          throw new DomainError('EVIDENCE_REQUIRED', 'Confirming an attempt requires providerRef or evidenceId');
        }

        const nextVersion = attempt.version + 1;
        await this.storage.attempts.updateOne(
          { _id: attempt._id, orgId, version: attempt.version },
          {
            $set: {
              state: input.outcome,
              providerRef: input.providerRef ?? attempt.providerRef,
              evidenceId: input.evidenceId ?? attempt.evidenceId,
              detail: input.detail ?? `Reconciled as ${input.outcome} by human reviewer`,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );

        if (input.outcome === 'confirmed') {
          const deal = await this.storage.deals.findOne({ _id: attempt.dealId, orgId }, { session });
          if (deal) {
            const targetStage: Stage =
              attempt.purpose === 'proposal'
                ? 'proposal_sent'
                : deal.stage === 'outreach_prepared' || deal.stage === 'qualified'
                  ? 'contacted'
                  : deal.stage;
            if (targetStage !== deal.stage) assertStageTransition(deal.stage, targetStage);
            await this.storage.deals.updateOne(
              { _id: deal._id, orgId },
              {
                $set: {
                  stage: targetStage,
                  ...(deal.lastConfirmedSendAt ? {} : { lastConfirmedSendAt: now }),
                  nextActionText: 'Monitor for reply',
                  updatedAt: now
                },
                $inc: { version: 1 }
              },
              { session }
            );
          }
        }

        await appendEventAndOutbox(this.storage, session, {
          orgId,
          dealId: attempt.dealId,
          entityType: 'attempt',
          entityId: attempt._id,
          type: `attempt.reconciled.${input.outcome}`,
          actorMemberId: memberId,
          actorRole: role,
          source: 'web',
          summary: `Human reconciled attempt ${attempt._id} -> ${input.outcome}`,
          revision: nextVersion,
          refs: [attempt._id, ...(input.evidenceId ? [input.evidenceId] : [])],
          at: now
        });

        return { attemptId: attempt._id, version: nextVersion, state: input.outcome };
      }
    });
    return result;
  }

  /**
   * POST /v2/evidence — records human-uploaded or independently-verified evidence
   */
  async recordEvidence(
    principal: WebSessionPrincipal,
    input: {
      dealId?: string;
      kind: string;
      source: string;
      claim: string;
      limitation?: string;
      provenance: 'human_uploaded' | 'independently_verified';
      objectRef?: string;
      channel?: string;
      providerEvent?: string;
      status?: string;
    }
  ) {
    const { orgId, memberId, role } = this.assertWorkspace(principal);
    if (input.provenance === 'independently_verified' && role === 'seller' && !input.providerEvent) {
      throw new DomainError('FORBIDDEN', 'Independently verified evidence requires providerEvent or owner/manager role');
    }
    const now = this.now();
    const evId = newId('ev');
    await this.storage.evidence.insertOne({
      _id: evId,
      orgId,
      dealId: input.dealId,
      kind: input.kind,
      source: input.source,
      accessed: now,
      claim: input.claim,
      limitation: input.limitation ?? 'Recorded via authenticated web surface',
      provenance: input.provenance,
      objectRef: input.objectRef,
      channel: input.channel,
      providerEvent: input.providerEvent,
      status: input.status,
      actorMemberId: memberId,
      createdAt: now
    });
    return { evidenceId: evId, provenance: input.provenance };
  }

  /**
   * POST /v2/payments/:id/verify { receiptRef, amount, verifiedAt, requestKey }
   * Independent finance verification. Deal transitions to WON only when sum of verified cleared
   * allocations covers accepted terms.firstDue in the exact same currency.
   */
  async verifyPayment(
    principal: WebSessionPrincipal,
    paymentId: string,
    input: {
      receiptRef: string;
      amount: { minor: number; currency: string };
      verifiedAt: string;
      requestKey: string;
    }
  ) {
    const { orgId, memberId, role } = this.assertWorkspace(principal);
    if (role !== 'owner' && role !== 'manager') {
      throw new DomainError('FORBIDDEN', 'Only owners or managers can independently verify cleared funds');
    }
    const now = this.now();

    const { result } = await this.storage.runIdempotent({
      orgId,
      memberId,
      tool: 'web_payment_verify',
      requestKey: input.requestKey,
      payload: { paymentId, ...input },
      fn: async (session) => {
        const payment = await this.storage.payments.findOne({ _id: paymentId, orgId }, { session });
        if (!payment) throw new DomainError('NOT_FOUND', 'Payment not found');
        if (payment.status === 'verified') {
          return { paymentId: payment._id, status: 'verified', dealWon: true, alreadyVerified: true };
        }
        if (payment.status === 'reversed') {
          throw new DomainError('INVALID_TRANSITION', 'Cannot verify a reversed payment');
        }
        if (
          payment.amount.currency !== input.amount.currency.toUpperCase() ||
          payment.amount.minor !== input.amount.minor
        ) {
          throw new DomainError('MONEY_MISMATCH', 'Verified amount/currency does not match reported payment');
        }

        const terms = await this.storage.terms.findOne(
          { _id: payment.termsId, orgId, dealId: payment.dealId },
          { session }
        );
        if (!terms || terms.state !== 'accepted') {
          throw new DomainError('POLICY_CHANGED', 'Accepted commercial terms required before verifying payment');
        }
        if (payment.amount.currency !== terms.firstDue.currency) {
          throw new DomainError('MONEY_MISMATCH', 'Payment currency differs from accepted milestone currency');
        }

        await this.storage.payments.updateOne(
          { _id: payment._id, orgId },
          {
            $set: {
              status: 'verified',
              receiptRef: input.receiptRef,
              verifiedAt: new Date(input.verifiedAt),
              verifiedByMemberId: memberId,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );

        // Sum ALL verified cleared allocations for this termsId in this currency
        const allVerified = await this.storage.payments
          .find(
            {
              orgId,
              dealId: payment.dealId,
              termsId: terms._id,
              status: 'verified',
              'amount.currency': terms.firstDue.currency
            },
            { session }
          )
          .toArray();
        const clearedMinor = allVerified.reduce((acc, p) => acc + p.amount.minor, 0);
        const dealWon = clearedMinor >= terms.firstDue.minor;

        if (dealWon) {
          const deal = await this.storage.deals.findOne({ _id: payment.dealId, orgId }, { session });
          if (deal && deal.stage !== 'won' && deal.stage !== 'handed_over') {
            assertStageTransition(deal.stage, 'won');
            await this.storage.deals.updateOne(
              { _id: deal._id, orgId },
              {
                $set: {
                  stage: 'won',
                  nextActionText: 'Prepare Slack & ClickUp delivery handoff',
                  updatedAt: now
                },
                $inc: { version: 1 }
              },
              { session }
            );
            // Stop prospecting drafts immediately on Won
            await this.storage.drafts.updateMany(
              { orgId, dealId: deal._id, reviewState: { $in: ['pending', 'approved'] } },
              { $set: { reviewState: 'invalidated', updatedAt: now }, $inc: { version: 1 } },
              { session }
            );
          }
        }

        await appendEventAndOutbox(this.storage, session, {
          orgId,
          dealId: payment.dealId,
          entityType: 'payment',
          entityId: payment._id,
          type: dealWon ? 'payment.verified.won' : 'payment.verified.partial',
          actorMemberId: memberId,
          actorRole: role,
          source: 'web',
          summary: `Verified ${payment.amount.currency} ${payment.amount.minor} (cleared ${clearedMinor}/${terms.firstDue.minor})`,
          revision: payment.version + 1,
          refs: [payment._id, terms._id],
          at: now
        });

        return {
          paymentId: payment._id,
          status: 'verified',
          clearedMinor,
          requiredMinor: terms.firstDue.minor,
          currency: terms.firstDue.currency,
          dealWon
        };
      }
    });
    return result;
  }

  /**
   * Refund / reversal — records reversal and emits finance alert without silent deletion.
   */
  async reversePayment(
    principal: WebSessionPrincipal,
    paymentId: string,
    input: { reason: string; requestKey: string }
  ) {
    const { orgId, memberId, role } = this.assertWorkspace(principal);
    if (role !== 'owner' && role !== 'manager') {
      throw new DomainError('FORBIDDEN', 'Only owners or managers can record payment reversals');
    }
    const now = this.now();
    const { result } = await this.storage.runIdempotent({
      orgId,
      memberId,
      tool: 'web_payment_reverse',
      requestKey: input.requestKey,
      payload: { paymentId, ...input },
      fn: async (session) => {
        const payment = await this.storage.payments.findOne({ _id: paymentId, orgId }, { session });
        if (!payment) throw new DomainError('NOT_FOUND', 'Payment not found');
        await this.storage.payments.updateOne(
          { _id: payment._id, orgId },
          {
            $set: { status: 'reversed', reversalReason: input.reason, reversedAt: now, updatedAt: now },
            $inc: { version: 1 }
          },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId,
          dealId: payment.dealId,
          entityType: 'payment',
          entityId: payment._id,
          type: 'payment.reversed.alert',
          actorMemberId: memberId,
          actorRole: role,
          source: 'web',
          summary: `FINANCE ALERT: Reversed ${payment.amount.currency} ${payment.amount.minor} (${payment.reference}): ${input.reason}`,
          revision: payment.version + 1,
          at: now
        });
        return { paymentId: payment._id, status: 'reversed', alertEmitted: true };
      }
    });
    return result;
  }

  /**
   * POST /v2/handoffs/:id/ack { deliveryOwner, refs, requestKey }
   */
  async ackHandoff(
    principal: WebSessionPrincipal,
    handoffId: string,
    input: { deliveryOwner: string; refs?: { slackRef?: string; clickupRef?: string }; requestKey: string }
  ) {
    const { orgId, memberId, role } = this.assertWorkspace(principal);
    const now = this.now();
    const { result } = await this.storage.runIdempotent({
      orgId,
      memberId,
      tool: 'web_handoff_ack',
      requestKey: input.requestKey,
      payload: { handoffId, ...input },
      fn: async (session) => {
        const h = await this.storage.handoffs.findOne({ _id: handoffId, orgId }, { session });
        if (!h) throw new DomainError('NOT_FOUND', 'Handoff not found');
        const slackRef = input.refs?.slackRef ?? h.slackRef;
        const clickupRef = input.refs?.clickupRef ?? h.clickupRef;
        const missing: string[] = [];
        if (!slackRef) missing.push('slackRef');
        if (!clickupRef) missing.push('clickupRef');
        if (missing.length > 0) {
          await this.storage.handoffs.updateOne(
            { _id: h._id, orgId },
            { $set: { slackRef, clickupRef, state: 'partial', missing, updatedAt: now }, $inc: { version: 1 } },
            { session }
          );
          return { handoffId: h._id, state: 'partial', missing };
        }

        await this.storage.handoffs.updateOne(
          { _id: h._id, orgId },
          {
            $set: {
              deliveryOwner: input.deliveryOwner,
              slackRef,
              clickupRef,
              state: 'complete',
              missing: [],
              acknowledgedAt: now,
              acknowledgedByMemberId: memberId,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );
        const deal = await this.storage.deals.findOne({ _id: h.dealId, orgId }, { session });
        if (deal && deal.stage === 'won') {
          assertStageTransition('won', 'handed_over');
          await this.storage.deals.updateOne(
            { _id: deal._id, orgId },
            { $set: { stage: 'handed_over', nextActionText: 'Delivery acknowledged — SSOC complete', updatedAt: now }, $inc: { version: 1 } },
            { session }
          );
        }

        await appendEventAndOutbox(this.storage, session, {
          orgId,
          dealId: h.dealId,
          entityType: 'handoff',
          entityId: h._id,
          type: 'handoff.acknowledged',
          actorMemberId: memberId,
          actorRole: role,
          source: 'web',
          summary: `Handoff acknowledged by ${input.deliveryOwner} (Slack=${slackRef}, ClickUp=${clickupRef})`,
          revision: h.version + 1,
          at: now
        });

        return { handoffId: h._id, state: 'complete', missing: [] };
      }
    });
    return result;
  }

  /**
   * POST /v2/coverage/:id/accept
   */
  async decideCoverage(
    principal: WebSessionPrincipal,
    coverageId: string,
    input: { decision: 'accepted' | 'declined'; requestKey: string }
  ) {
    const { orgId, memberId, role } = this.assertWorkspace(principal);
    const now = this.now();
    const { result } = await this.storage.runIdempotent({
      orgId,
      memberId,
      tool: 'web_coverage_decide',
      requestKey: input.requestKey,
      payload: { coverageId, ...input },
      fn: async (session) => {
        const cov = await this.storage.coverages.findOne({ _id: coverageId, orgId }, { session });
        if (!cov) throw new DomainError('NOT_FOUND', 'Coverage request not found');
        if (cov.toMemberId !== memberId) {
          throw new DomainError('FORBIDDEN', 'Only the nominated cover member can accept or decline');
        }
        await this.storage.coverages.updateOne(
          { _id: cov._id, orgId },
          {
            $set: {
              status: input.decision,
              acceptedAt: input.decision === 'accepted' ? now : undefined,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId,
          entityType: 'coverage',
          entityId: cov._id,
          type: `coverage.${input.decision}`,
          actorMemberId: memberId,
          actorRole: role,
          source: 'web',
          summary: `Coverage ${input.decision} for ${cov.dealIds.length} deal(s)`,
          revision: cov.version + 1,
          at: now
        });
        return { coverageId: cov._id, status: input.decision };
      }
    });
    return result;
  }

  /**
   * Owner activates or rejects a proposed campaign plan
   */
  async decideCampaignPlan(
    principal: WebSessionPrincipal,
    planId: string,
    input: { decision: 'activated' | 'rejected'; name?: string; buyerRole?: string; requestKey: string }
  ) {
    const { orgId, memberId, role } = this.assertWorkspace(principal);
    if (role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can activate or reject campaign plans');
    }
    const now = this.now();
    const { result } = await this.storage.runIdempotent({
      orgId,
      memberId,
      tool: 'web_campaign_plan_decide',
      requestKey: input.requestKey,
      payload: { planId, ...input },
      fn: async (session) => {
        const plan = await this.storage.campaignPlans.findOne({ _id: planId, orgId }, { session });
        if (!plan) throw new DomainError('NOT_FOUND', 'Campaign plan not found');
        await this.storage.campaignPlans.updateOne(
          { _id: plan._id, orgId },
          { $set: { status: input.decision, reviewedByMemberId: memberId, updatedAt: now }, $inc: { version: 1 } },
          { session }
        );
        let campaignId: string | undefined;
        if (input.decision === 'activated') {
          campaignId = newId('cmp');
          await this.storage.campaigns.insertOne(
            {
              _id: campaignId,
              orgId,
              name: input.name ?? `${plan.market} · ${plan.segment}`,
              market: plan.market,
              segment: plan.segment,
              route: plan.route,
              buyerRole: input.buyerRole ?? 'Operator / Implementer',
              offer: plan.offer,
              sourcePermissions: ['permitted_public'],
              active: true,
              budgetMinutes: plan.budgetMinutes,
              stopRule: plan.stopRule,
              studyId: plan.studyId,
              approvedByMemberId: memberId,
              version: 1,
              createdAt: now,
              updatedAt: now
            },
            { session }
          );
        }
        await appendEventAndOutbox(this.storage, session, {
          orgId,
          entityType: 'campaign_plan',
          entityId: plan._id,
          type: `campaign_plan.${input.decision}`,
          actorMemberId: memberId,
          actorRole: role,
          source: 'web',
          summary: `Campaign plan ${input.decision}`,
          revision: plan.version + 1,
          at: now
        });
        return { planId: plan._id, status: input.decision, campaignId };
      }
    });
    return result;
  }

  /**
   * Owner approves (full or partial) or rejects an AI-proposed configuration change.
   * Server strictly enforces the allowed-key whitelist; simulationMode, roles, and approval rules can never be applied via proposal.
   */
  async decideConfigProposal(
    principal: WebSessionPrincipal,
    proposalId: string,
    input: { decision: 'approved' | 'rejected'; selectedKeys?: string[]; note?: string; requestKey: string }
  ) {
    const { orgId, memberId, role } = this.assertWorkspace(principal);
    if (role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can approve or reject organization configuration proposals');
    }
    const now = this.now();
    const allowedSet = new Set<string>(ALLOWED_CONFIG_PROPOSAL_KEYS);
    const { result } = await this.storage.runIdempotent({
      orgId,
      memberId,
      tool: 'web_config_proposal_decide',
      requestKey: input.requestKey,
      payload: { proposalId, ...input },
      fn: async (session) => {
        const prop = await this.storage.configProposals.findOne({ _id: proposalId, orgId }, { session });
        if (!prop) throw new DomainError('NOT_FOUND', 'Configuration proposal not found');
        if (prop.status !== 'pending_owner_review') {
          throw new DomainError('CONFLICT', `Proposal already resolved (${prop.status})`);
        }
        const allKeys = Object.keys(prop.changes);
        if (input.decision === 'rejected') {
          await this.storage.configProposals.updateOne(
            { _id: prop._id, orgId },
            {
              $set: {
                status: 'rejected',
                rejectedKeys: allKeys,
                appliedKeys: [],
                reviewedByMemberId: memberId,
                reviewNote: input.note,
                updatedAt: now
              },
              $inc: { version: 1 }
            },
            { session }
          );
          await appendEventAndOutbox(this.storage, session, {
            orgId,
            entityType: 'config_proposal',
            entityId: prop._id,
            type: 'config_proposal.rejected',
            actorMemberId: memberId,
            actorRole: role,
            source: 'web',
            summary: `Rejected configuration proposal: ${prop.summary}`,
            revision: prop.version + 1,
            at: now
          });
          return { proposalId: prop._id, status: 'rejected', appliedKeys: [] as string[] };
        }

        const requested = input.selectedKeys && input.selectedKeys.length > 0 ? input.selectedKeys : allKeys;
        const bad = requested.filter((k) => !allowedSet.has(k) || !(k in prop.changes));
        if (bad.length > 0) {
          throw new DomainError('INVALID_INPUT', `Invalid or disallowed proposal key(s): ${bad.join(', ')}`);
        }
        const patch: Record<string, unknown> = {};
        for (const k of requested) {
          patch[k] = prop.changes[k];
        }
        const org = await requireOrg(this.storage, orgId, session);
        const nextPolicyVersion = `pol_v${org.version + 1}`;
        const nextCtxVersion = (org.businessContextVersion ?? 0) + 1;
        const { mongoSet, changedSections } = buildBusinessContextPatch(
          org,
          patch,
          'ai_recommended',
          now.toISOString()
        );
        // Clear completed draftNotes when an AI proposal is approved
        const bc = mongoSet.businessContext as Record<string, unknown>;
        if (!('draftNotes' in patch)) {
          delete bc.draftNotes;
        }
        const merged = { ...org, ...mongoSet, businessContext: bc } as typeof org;
        await this.storage.organizations.updateOne(
          { _id: org._id },
          {
            $set: {
              ...mongoSet,
              policyVersion: nextPolicyVersion,
              businessContextVersion: nextCtxVersion,
              businessContextStatus: 'approved',
              businessContextApprovedAt: org.businessContextApprovedAt ?? now,
              businessContextApprovedByMemberId: memberId,
              businessContextUpdatedAt: now,
              onboardingCompletedAt: org.onboardingCompletedAt ?? now,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );
        await this.storage.businessContextVersions.insertOne(
          {
            _id: newId('bcv'),
            orgId,
            version: nextCtxVersion,
            summary: prop.summary,
            changedSections,
            snapshot: buildContextSnapshot(merged),
            source: 'mcp_proposal',
            proposalId: prop._id,
            actorMemberId: memberId,
            createdAt: now
          },
          { session }
        );
        const rejectedKeys = allKeys.filter((k) => !requested.includes(k));
        const status = rejectedKeys.length > 0 ? 'partially_approved' : 'approved';
        await this.storage.configProposals.updateOne(
          { _id: prop._id, orgId },
          {
            $set: {
              status,
              appliedKeys: requested,
              rejectedKeys,
              reviewedByMemberId: memberId,
              reviewNote: input.note,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId,
          entityType: 'config_proposal',
          entityId: prop._id,
          type: `config_proposal.${status}`,
          actorMemberId: memberId,
          actorRole: role,
          source: 'web',
          summary: `Applied ${requested.length} configuration field(s) -> ${nextPolicyVersion}`,
          revision: prop.version + 1,
          at: now
        });
        return { proposalId: prop._id, status, appliedKeys: requested, policyVersion: nextPolicyVersion, businessContextVersion: nextCtxVersion };
      }
    });
    return result;
  }

  /**
   * Export authorized organization records for audit/portability
   */
  async exportTenantData(principal: WebSessionPrincipal) {
    const { orgId, role } = this.assertWorkspace(principal);
    if (role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can export full workspace data');
    }
    const org = await requireOrg(this.storage, orgId);
    const [companies, deals, events, payments, handoffs, suppressions] = await Promise.all([
      this.storage.companies.find({ orgId }).toArray(),
      this.storage.deals.find({ orgId }).toArray(),
      this.storage.events.find({ orgId }).sort({ at: 1 }).toArray(),
      this.storage.payments.find({ orgId }).toArray(),
      this.storage.handoffs.find({ orgId }).toArray(),
      this.storage.suppressions.find({ orgId }).toArray()
    ]);
    return {
      exportedAt: this.now().toISOString(),
      organization: { id: org._id, name: org.name, slug: org.slug, timezone: org.timezone },
      counts: {
        companies: companies.length,
        deals: deals.length,
        events: events.length,
        payments: payments.length,
        handoffs: handoffs.length,
        suppressions: suppressions.length
      },
      companies,
      deals,
      events,
      payments,
      handoffs,
      suppressions
    };
  }
}

export { randomUUID };
