import {
  compareSemver,
  getPlaybookById,
  getRequiredScope,
  intelligenceBundle,
  validateToolInput,
  validateToolOutput,
  type Money,
  type Stage
} from '@ssoc/contracts';
import {
  assertSafeHttpsUrl,
  assertStageTransition,
  assertStartBeforeEnd,
  assertValidMoney,
  assertValidZone,
  calculateCapacity,
  computeDraftDigest,
  DomainError,
  evaluateCompanyCollision,
  evaluateQualificationGate,
  formatDateInZone,
  isSharedDomain,
  normalizeCompanyName,
  normalizeDomain,
  parseIsoUtc,
  sha256Hex,
  signCursor,
  stripTrackingParams,
  sumMoneyByCurrency,
  sumStepsTotal,
  verifyCursor
} from '@ssoc/domain';
import { isDuplicateKeyError, type Storage, type DealDoc, type MembershipDoc, type OrganizationDoc } from '@ssoc/storage';
import {
  appendEventAndOutbox,
  assertCanAccessDeal,
  canSeeAllDeals,
  isMemberAway,
  newId,
  requireActiveMember,
  requireOrg
} from './audit.js';
import {
  assertAllowedProposalKeys,
  buildBusinessContextSummary,
  computeBusinessContextMissing,
  computeOnboardingReadiness,
  extractBusinessContextSections,
  getBusinessContextStatus,
  isBusinessContextApproved
} from './onboarding.js';
import { WorkService } from './work-service.js';
import { computeOAuthConnectionStats } from './oauth-service.js';
import type { Principal, ServiceConfig, ToolCallEnvelope } from './types.js';

const PAGE_SIZE = 25;

function iso(d: Date): string {
  return d.toISOString();
}

function allowSafeUrl(raw: string): string {
  const cleaned = assertSafeHttpsUrl(raw, { allowInvalidTld: false });
  return cleaned.toString();
}

function formatDealSummary(deal: DealDoc, companyName?: string) {
  const out: {
    id: string;
    version: number;
    company: string;
    stage: string;
    owner: string;
    campaign: string;
    next?: string;
    due?: string;
    qualification?: string;
    rationale?: string;
    amount?: Money;
  } = {
    id: deal._id,
    version: deal.version,
    company: companyName ?? deal.companyId,
    stage: deal.stage,
    owner: deal.ownerMemberId,
    campaign: deal.campaignId
  };
  if (deal.nextActionText) out.next = deal.nextActionText;
  if (deal.dueAt) out.due = iso(deal.dueAt);
  if (deal.qualification) {
    out.qualification = deal.qualification.result;
    out.rationale = deal.qualification.reason;
  }
  if (deal.estimatedAmount) out.amount = deal.estimatedAmount;
  return out;
}

function formatQueueItem(params: {
  id: string;
  version: number;
  label: string;
  status: string;
  owner: string;
  due?: Date;
  next?: string;
  priority?: number;
}) {
  const item: {
    id: string;
    version: number;
    label: string;
    status: string;
    owner: string;
    due?: string;
    next?: string;
    priority?: number;
  } = {
    id: params.id,
    version: params.version,
    label: params.label,
    status: params.status,
    owner: params.owner
  };
  if (params.due) item.due = iso(params.due);
  if (params.next) item.next = params.next;
  if (typeof params.priority === 'number') item.priority = params.priority;
  return item;
}

function toContractCapacity(plan: {
  minutes: number;
  active: number;
  admit: number;
  reviews: number;
  blocked: boolean;
}, member: MembershipDoc, onLeave: boolean) {
  const booked = Math.max(0, member.dailyMinutes - plan.minutes);
  return {
    minutes: member.dailyMinutes,
    booked,
    available: plan.minutes,
    openSlots: Math.max(0, member.maxActiveDeals - plan.active),
    newLimit: plan.admit,
    demoLimit: onLeave || plan.blocked ? 0 : 1,
    away: onLeave
  };
}

export class ToolService {
  constructor(
    private readonly storage: Storage,
    private readonly config: ServiceConfig
  ) {}

  private now(): Date {
    return this.config.clock ? this.config.clock() : new Date();
  }

  private async computeMemberCapacity(org: OrganizationDoc, member: MembershipDoc, at: Date) {
    const activeDeals = await this.storage.deals.countDocuments({
      orgId: org._id,
      ownerMemberId: member._id,
      stage: {
        $in: [
          'discovered',
          'researched',
          'qualified',
          'outreach_prepared',
          'contacted',
          'engaged',
          'discovery_meeting',
          'proposal_sent',
          'negotiation',
          'payment_pending'
        ]
      }
    });
    const dayStr = formatDateInZone(at, member.zone);
    const dayMeetings = await this.storage.meetings
      .find({
        orgId: org._id,
        ownerMemberId: member._id,
        status: { $in: ['confirmed', 'proposed'] }
      })
      .toArray();
    let meetingMinutes = 0;
    for (const m of dayMeetings) {
      if (formatDateInZone(m.start, member.zone) === dayStr) {
        meetingMinutes += Math.max(0, Math.round((m.end.getTime() - m.start.getTime()) / 60000));
      }
    }
    const openTasks = await this.storage.tasks
      .find({ orgId: org._id, ownerMemberId: member._id, status: 'open' })
      .toArray();
    let replyMinutes = 0;
    let followupMinutes = 0;
    let proposalMinutes = 0;
    let overdueHighPriorityCount = 0;
    for (const t of openTasks) {
      if (t.kind === 'reply') replyMinutes += t.estimateMinutes;
      else if (t.kind === 'followup') followupMinutes += t.estimateMinutes;
      else if (t.kind === 'proposal') proposalMinutes += t.estimateMinutes;
      if (t.priority === 'high' && t.dueAt.getTime() < at.getTime()) {
        overdueHighPriorityCount += 1;
      }
    }
    const pendingDraftReviews = await this.storage.drafts.countDocuments({
      orgId: org._id,
      createdByMemberId: member._id,
      reviewState: 'pending'
    });
    const staleSources = await this.storage.freshness
      .find({ orgId: org._id, status: { $in: ['stale', 'disconnected'] } })
      .toArray();
    const inboxStale = staleSources.some((s) => s.source === 'inbox' && s.status === 'stale');
    const onLeave = isMemberAway(member, at);

    const plan = calculateCapacity({
      dailyMinutes: member.dailyMinutes,
      maxActiveDeals: member.maxActiveDeals,
      maxNewDecisions: member.maxNewDecisions,
      maxOutboundReviews: member.maxOutboundReviews,
      activeDeals,
      meetingMinutes,
      replyMinutes,
      followupMinutes,
      proposalMinutes,
      outboundReviewsUsed: pendingDraftReviews,
      overdueHighPriorityCount,
      inboxStale,
      onLeave
    });

    const blockers: string[] = [];
    if (onLeave) blockers.push('Member is on leave; intake paused');
    if (overdueHighPriorityCount > 0) blockers.push(`${overdueHighPriorityCount} overdue high-priority task(s)`);
    for (const s of staleSources) {
      blockers.push(`${s.source} ${s.status}`);
    }

    return {
      capacity: toContractCapacity(plan, member, onLeave),
      plan,
      blockers,
      onLeave
    };
  }

  private async isSuppressed(orgId: string, params: { companyId?: string; destination?: string; channel?: string }) {
    const keys: Array<{ scope: 'org' | 'company' | 'contact' | 'destination'; targetKey: string }> = [{ scope: 'org', targetKey: orgId }];
    if (params.companyId) {
      const comp = await this.storage.companies.findOne({ _id: params.companyId, orgId });
      if (comp?.suppressed) return true;
      keys.push({ scope: 'company', targetKey: params.companyId });
      if (comp?.canonicalDomain) {
        keys.push({ scope: 'destination', targetKey: comp.canonicalDomain });
      }
    }
    if (params.destination) {
      const dest = params.destination.trim().toLowerCase();
      keys.push({ scope: 'destination', targetKey: dest });
      if (dest.includes('@')) {
        const dom = normalizeDomain(dest.split('@')[1]);
        if (dom && !isSharedDomain(dom)) {
          keys.push({ scope: 'destination', targetKey: dom });
        }
      }
    }
    const found = await this.storage.suppressions.findOne({
      orgId,
      $or: keys.map((k) => ({ scope: k.scope, targetKey: k.targetKey }))
    });
    return Boolean(found);
  }

  private evaluateChannelGate(
    org: OrganizationDoc,
    member: MembershipDoc,
    senderId: string,
    channel: string,
    dispatchEnabled: boolean,
    at: Date
  ): { mode: 'host' | 'manual' | 'blocked'; reason: string; checked: string } {
    const checked = iso(at);
    if (!dispatchEnabled) {
      return { mode: 'manual', reason: 'Host dispatch disabled for this connection; manual dispatch only', checked };
    }
    if (!org.permittedChannels.includes(channel)) {
      return { mode: 'blocked', reason: `Channel "${channel}" is not enabled in organization policy`, checked };
    }
    const binding = member.senderBindings.find((s) => s.id === senderId && s.channel === channel);
    if (!binding) {
      return { mode: 'blocked', reason: `Sender "${senderId}" is not bound for channel "${channel}"`, checked };
    }
    if (!binding.verified) {
      return { mode: 'manual', reason: `Sender "${binding.address}" is unverified; manual confirmation required`, checked };
    }
    if (channel === 'manual' || channel === 'clipboard') {
      return { mode: 'manual', reason: 'Manual-only channel; independent evidence required after sending', checked };
    }
    if (org.simulationMode || channel === 'test') {
      return { mode: 'host', reason: 'Simulation/test channel permitted for verified sender', checked };
    }
    return { mode: 'host', reason: `Verified sender "${binding.address}" permitted on "${channel}"`, checked };
  }

  async call<T extends Record<string, unknown>>(
    principal: Principal,
    toolName: string,
    rawArgs: unknown
  ): Promise<ToolCallEnvelope<T>> {
    const traceId = newId('tr');
    const requiredScope = getRequiredScope(toolName);
    if (!requiredScope) {
      throw new DomainError('NOT_FOUND', `Unknown tool: ${toolName}`);
    }
    if (!principal.scopes.includes(requiredScope)) {
      throw new DomainError('FORBIDDEN', `Missing required scope "${requiredScope}" for ${toolName}`);
    }

    const args = (rawArgs ?? {}) as Record<string, unknown>;
    const inCheck = validateToolInput(toolName, args);
    if (!inCheck.valid) {
      throw new DomainError('INVALID_INPUT', `Schema validation failed: ${inCheck.errors.join('; ')}`);
    }

    const now = this.now();
    const org = await requireOrg(this.storage, principal.orgId);
    const member = await requireActiveMember(this.storage, principal.orgId, principal.memberId);

    const output = await this.dispatch(toolName, args, principal, org, member, traceId, now);

    const outCheck = validateToolOutput(toolName, output);
    if (!outCheck.valid) {
      throw new DomainError(
        'INTERNAL',
        `Contract output validation failed for ${toolName}: ${outCheck.errors.join('; ')}`
      );
    }

    return { structuredContent: output as T, traceId };
  }

  private async dispatch(
    toolName: string,
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ): Promise<Record<string, unknown>> {
    switch (toolName) {
      case 'ssoc_context':
        return this.handleContext(principal, org, member, traceId, now);
      case 'ssoc_queue':
        return this.handleQueue(args, principal, org, member, traceId, now);
      case 'ssoc_run':
        return this.handleRun(args, principal, org, member, traceId, now);
      case 'ssoc_find':
        return this.handleFind(args, principal, org, member, traceId, now);
      case 'ssoc_inspect':
        return this.handleInspect(args, principal, org, member, traceId, now);
      case 'ssoc_study':
        return this.handleStudy(args, principal, org, member, traceId, now);
      case 'ssoc_campaign_plan':
        return this.handleCampaignPlan(args, principal, org, member, traceId, now);
      case 'ssoc_capture':
        return this.handleCapture(args, principal, org, member, traceId, now);
      case 'ssoc_research':
        return this.handleResearch(args, principal, org, member, traceId, now);
      case 'ssoc_qualify':
        return this.handleQualify(args, principal, org, member, traceId, now);
      case 'ssoc_strategy':
        return this.handleStrategy(args, principal, org, member, traceId, now);
      case 'ssoc_action':
        return this.handleAction(args, principal, org, member, traceId, now);
      case 'ssoc_asset':
        return this.handleAsset(args, principal, org, member, traceId, now);
      case 'ssoc_draft':
        return this.handleDraft(args, principal, org, member, traceId, now);
      case 'ssoc_review':
        return this.handleReview(args, principal, org, member, traceId, now);
      case 'ssoc_reserve':
        return this.handleReserve(args, principal, org, member, traceId, now);
      case 'ssoc_receipt':
        return this.handleReceipt(args, principal, org, member, traceId, now);
      case 'ssoc_inbound':
        return this.handleInbound(args, principal, org, member, traceId, now);
      case 'ssoc_meeting':
        return this.handleMeeting(args, principal, org, member, traceId, now);
      case 'ssoc_terms':
        return this.handleTerms(args, principal, org, member, traceId, now);
      case 'ssoc_payment_report':
        return this.handlePaymentReport(args, principal, org, member, traceId, now);
      case 'ssoc_handoff':
        return this.handleHandoff(args, principal, org, member, traceId, now);
      case 'ssoc_disposition':
        return this.handleDisposition(args, principal, org, member, traceId, now);
      case 'ssoc_availability':
        return this.handleAvailability(args, principal, org, member, traceId, now);
      case 'ssoc_transfer':
        return this.handleTransfer(args, principal, org, member, traceId, now);
      case 'ssoc_metrics':
        return this.handleMetrics(args, principal, org, member, traceId, now);
      case 'ssoc_brief':
        return this.handleBrief(args, principal, org, member, traceId, now);
      case 'ssoc_playbook':
        return this.handlePlaybook(args, principal, traceId, now);
      case 'ssoc_config_propose':
        return this.handleConfigPropose(args, principal, org, member, traceId, now);
      case 'ssoc_business_context':
        return this.handleBusinessContext(args, org, member, traceId, now);
      case 'ssoc_learning':
        return this.handleLearning(args, principal, org, member, traceId, now);
      case 'ssoc_work_list': {
        const ws = new WorkService(this.storage, this.config.clock);
        const board = await ws.listWorkBoard(
          { orgId: org._id, memberId: member._id, role: member.role, zone: member.zone, source: 'mcp' },
          {
            view: args.view as 'mine' | 'team' | undefined,
            status: args.status as string | undefined,
            parentType: args.parentType as string | undefined,
            parentId: args.parentId as string | undefined,
            blockedOnly: args.blockedOnly as boolean | undefined,
            reviewOnly: args.reviewOnly as boolean | undefined
          }
        );
        return { traceId, asOf: iso(now), items: board.items, initiatives: board.initiatives, counts: board.counts };
      }
      case 'ssoc_work_update': {
        const ws = new WorkService(this.storage, this.config.clock);
        const actor = { orgId: org._id, memberId: member._id, role: member.role, zone: member.zone, source: 'mcp' as const };
        const action = args.action as string;
        if (action === 'create_initiative') {
          const doc = await ws.createInitiative(actor, {
            title: String(args.title ?? ''),
            description: args.description as string | undefined,
            ownerMemberId: args.ownerMemberId as string | undefined
          });
          return { traceId, asOf: iso(now), id: doc._id, version: doc.version, status: doc.status };
        }
        if (action === 'create_work') {
          const doc = await ws.createWorkItem(actor, {
            parentType: (args.parentType as 'initiative' | 'deal') ?? 'initiative',
            parentId: String(args.parentId ?? ''),
            title: String(args.title ?? ''),
            deliverable: String(args.deliverable ?? ''),
            whyMatters: args.whyMatters as string | undefined,
            acceptanceCriteria: args.acceptanceCriteria as string | undefined,
            ownerMemberId: args.ownerMemberId as string | undefined,
            reviewerMemberId: args.reviewerMemberId as string | undefined,
            priority: args.priority as 'urgent' | 'high' | 'normal' | 'low' | undefined,
            dueAt: args.dueAt as string | undefined,
            estimatedMinutes: args.estimatedMinutes as number | undefined,
            dependencies: args.dependencies as string[] | undefined,
            reviewRequired: args.reviewRequired as boolean | undefined,
            requiresArtifact: args.requiresArtifact as boolean | undefined,
            dedupeKey: args.dedupeKey as string | undefined
          });
          return { traceId, asOf: iso(now), id: doc._id, version: doc.version, status: doc.status };
        }
        const workId = String(args.workId ?? '');
        if (action === 'add_artifact') {
          const doc = await ws.addArtifact(actor, workId, {
            expectedVersion: args.expectedVersion as number,
            label: String(args.label ?? ''),
            locator: String(args.locator ?? ''),
            kind: (args.kind as 'link' | 'note' | 'upload' | undefined) ?? 'link',
            visibility: 'internal'
          });
          return { traceId, asOf: iso(now), id: doc._id, version: doc.version, status: doc.status };
        }
        if (action === 'transition') {
          const res = await ws.transitionWorkItem(actor, workId, {
            expectedVersion: args.expectedVersion as number,
            status: args.status as 'planned' | 'ready' | 'in_progress' | 'waiting' | 'in_review' | 'completed' | 'cancelled',
            note: args.note as string | undefined
          });
          return { traceId, asOf: iso(now), id: res.item._id, version: res.item.version, status: res.item.status, unblockedIds: res.unblockedIds };
        }
        if (action === 'comment') {
          const doc = await ws.addComment(actor, workId, String(args.text ?? ''));
          return { traceId, asOf: iso(now), id: doc._id, version: doc.version, status: doc.status };
        }
        throw new DomainError('INVALID_INPUT', `Unsupported work action: ${action}`);
      }
      case 'ssoc_team': {
        const ws = new WorkService(this.storage, this.config.clock);
        const dir = await ws.getTeamDirectory({ orgId: org._id, memberId: member._id, role: member.role, zone: member.zone, source: 'mcp' });
        return { traceId, asOf: iso(now), members: dir.members };
      }
      default:
        throw new DomainError('NOT_FOUND', `Unhandled tool: ${toolName}`);
    }
  }

  private getIntelligence() {
    return this.config.intelligenceProvider ? this.config.intelligenceProvider() : intelligenceBundle;
  }

  private async handlePlaybook(
    args: Record<string, unknown>,
    principal: Principal,
    traceId: string,
    now: Date
  ) {
    const id = args.playbook as string;
    const knownVersion = args.knownVersion as string | undefined;
    const clientVersion = args.clientVersion as string | undefined;
    const bundle = this.getIntelligence();
    const entry = getPlaybookById(id, bundle);
    if (!entry) {
      throw new DomainError('NOT_FOUND', `Playbook "${id}" not found in intelligence release ${bundle.release}`);
    }

    if (clientVersion && principal.tokenId) {
      await this.storage.oauthTokens.updateOne(
        { _id: principal.tokenId },
        { $set: { lastClientVersion: clientVersion.slice(0, 40), lastMcpActivityAt: now } }
      );
    }

    const incompatible = Boolean(clientVersion && compareSemver(clientVersion, entry.minPluginVersion) < 0);
    if (incompatible) {
      return {
        traceId,
        asOf: iso(now),
        id: entry.id,
        skill: entry.skill,
        title: entry.title,
        version: entry.version,
        release: bundle.release,
        changed: true,
        digest: entry.digest,
        dependencies: entry.dependencies,
        changelog: entry.changelog,
        compatibility: {
          status: 'update_required',
          minPluginVersion: entry.minPluginVersion,
          clientVersion,
          message: `Plugin v${clientVersion} is incompatible with playbook ${entry.id}@${entry.version} (requires plugin >= v${entry.minPluginVersion}). Update the SSOC plugin before continuing.`
        }
      };
    }

    const changed = !knownVersion || knownVersion !== entry.version;
    const out: Record<string, unknown> = {
      traceId,
      asOf: iso(now),
      id: entry.id,
      skill: entry.skill,
      title: entry.title,
      version: entry.version,
      release: bundle.release,
      changed,
      digest: entry.digest,
      dependencies: entry.dependencies,
      changelog: entry.changelog,
      compatibility: {
        status: 'ok',
        minPluginVersion: entry.minPluginVersion,
        ...(clientVersion ? { clientVersion } : {})
      }
    };
    if (changed) {
      out.content = entry.content;
    }
    return out;
  }

  private async handleContext(
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const localDate = formatDateInZone(now, member.zone);
    const bundle = this.getIntelligence();
    const [campaigns, totalCampaigns, freshRows, activeRun, coverActive, capData, connStats, studiesCount, pendingConfigProposals, pendingCampaignPlans, runsCount, learningsCount] = await Promise.all([
      this.storage.campaigns.find({ orgId: org._id, active: true }).sort({ createdAt: 1 }).toArray(),
      this.storage.campaigns.countDocuments({ orgId: org._id }),
      this.storage.freshness.find({ orgId: org._id }).toArray(),
      this.storage.runs.findOne({ orgId: org._id, memberId: member._id, day: localDate }),
      this.storage.coverages.findOne({
        orgId: org._id,
        toMemberId: member._id,
        status: 'accepted',
        start: { $lte: now },
        end: { $gt: now }
      }),
      this.computeMemberCapacity(org, member, now),
      computeOAuthConnectionStats(this.storage, org._id, bundle.minPluginVersion, now),
      this.storage.studies.countDocuments({ orgId: org._id }),
      this.storage.configProposals.countDocuments({ orgId: org._id, status: 'pending_owner_review' }),
      this.storage.campaignPlans.countDocuments({ orgId: org._id, status: 'pending_owner_review' }),
      this.storage.runs.countDocuments({ orgId: org._id }),
      this.storage.commercialLearnings.countDocuments({ orgId: org._id })
    ]);
    const onboarding = computeOnboardingReadiness(org, {
      connectedAgents: connStats.activeConnections,
      studies: studiesCount,
      activeCampaigns: campaigns.length,
      totalCampaigns,
      pendingConfigProposals,
      pendingCampaignPlans,
      runs: runsCount,
      learnings: learningsCount,
      activeRunToday: Boolean(activeRun && activeRun.status === 'running')
    });
    const businessContext = buildBusinessContextSummary(org, learningsCount, pendingConfigProposals);
    const inboxFresh = freshRows.find((f) => f.source === 'inbox');
    const calFresh = freshRows.find((f) => f.source === 'calendar');
    const lastOk = freshRows
      .filter((f) => f.status === 'ok' && f.lastSuccessAt)
      .sort((a, b) => (b.lastSuccessAt?.getTime() ?? 0) - (a.lastSuccessAt?.getTime() ?? 0))[0]?.lastSuccessAt;

    const out: Record<string, unknown> = {
      traceId,
      asOf: iso(now),
      org: org._id,
      member: member._id,
      role: member.role,
      zone: member.zone,
      localDate,
      operatingMode: org.simulationMode ? 'simulation' : 'live',
      policyVersion: org.policyVersion,
      campaigns: campaigns.map((c) => ({
        id: c._id,
        region: c.market,
        segment: c.segment,
        offer: c.offer,
        route: c.route,
        exclusions: c.stopRule,
        cap: c.budgetMinutes
      })),
      capacity: capData.capacity,
      allowed: [...principal.scopes],
      profile: org.profile,
      rules: org.rules,
      intelligence: {
        release: bundle.release,
        minPluginVersion: bundle.minPluginVersion,
        digest: bundle.digest,
        playbooks: bundle.playbooks.map((p) => ({
          id: p.id,
          skill: p.skill,
          version: p.version,
          digest: p.digest
        }))
      },
      sync: {
        inbox: inboxFresh?.status ?? 'disconnected',
        calendar: calFresh?.status ?? 'disconnected',
        ...(lastOk ? { lastSuccessAt: iso(lastOk) } : {})
      },
      leave: {
        away: capData.onLeave,
        coverActive: Boolean(coverActive)
      },
      connections: {
        hostDispatchEnabled: principal.dispatchEnabled,
        verifiedSenders: member.senderBindings.filter((s) => s.verified).length
      },
      onboarding,
      businessContext
    };
    if (principal.clientId) out.hostClient = principal.clientId;
    if (activeRun) {
      out.activeRun = {
        id: activeRun._id,
        day: activeRun.day,
        status: activeRun.status,
        step: activeRun.step,
        version: activeRun.version
      };
    }
    return out;
  }

  private async handleQueue(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const view = args.view as 'mine' | 'coverage' | 'team';
    const day = args.day as string;
    const queryHash = sha256Hex(`queue:${day}:${view}`);
    const offset = args.cursor
      ? verifyCursor(
          args.cursor as string,
          { queryHash, memberId: member._id, orgId: org._id },
          this.config.cursorSecret
        )
      : 0;

    if (view === 'team' && !canSeeAllDeals(member.role)) {
      throw new DomainError('FORBIDDEN', 'Team view requires manager or owner role');
    }

    let ownerFilter: Record<string, unknown> = { ownerMemberId: member._id };
    if (view === 'team') {
      ownerFilter = {};
    } else if (view === 'coverage') {
      const accepted = await this.storage.coverages
        .find({
          orgId: org._id,
          toMemberId: member._id,
          status: 'accepted',
          start: { $lte: now },
          end: { $gt: now }
        })
        .toArray();
      const dealIds = accepted.flatMap((c) => c.dealIds);
      const owners = accepted.filter((c) => c.dealIds.length === 0).map((c) => c.fromMemberId);
      if (dealIds.length === 0 && owners.length === 0) {
        const { capacity, blockers } = await this.computeMemberCapacity(org, member, now);
        return { traceId, asOf: iso(now), items: [], capacity, blockers };
      }
      ownerFilter = {
        $or: [
          ...(dealIds.length ? [{ _id: { $in: dealIds } }] : []),
          ...(owners.length ? [{ ownerMemberId: { $in: owners } }] : [])
        ]
      };
    }

    const deals = await this.storage.deals
      .find({ orgId: org._id, ...ownerFilter })
      .sort({ dueAt: 1, updatedAt: -1 })
      .skip(offset)
      .limit(PAGE_SIZE + 1)
      .toArray();

    const hasMore = deals.length > PAGE_SIZE;
    const page = hasMore ? deals.slice(0, PAGE_SIZE) : deals;
    const { capacity, blockers } = await this.computeMemberCapacity(org, member, now);

    const out: Record<string, unknown> = {
      traceId,
      asOf: iso(now),
      items: page.map((d) =>
        formatQueueItem({
          id: d._id,
          version: d.version,
          label: d.title,
          status: d.stage,
          owner: d.ownerMemberId,
          due: d.dueAt,
          next: d.nextActionText
        })
      ),
      capacity,
      blockers
    };
    if (hasMore) {
      out.cursor = signCursor(
        { offset: offset + PAGE_SIZE, queryHash, memberId: member._id, orgId: org._id },
        this.config.cursorSecret
      );
    }
    return out;
  }

  private async handleRun(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const day = args.day as string;
    const mode = args.mode as 'start' | 'resume' | 'checkpoint' | 'complete' | 'partial';
    const step = args.step as string;
    const refs = (args.refs as Array<{ id: string; version: number }>) ?? [];
    const notes = args.notes as string;
    const expectedVersion = args.expectedVersion as number;
    const requestKey = args.requestKey as string;

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_run',
      requestKey,
      payload: args,
      fn: async (session) => {
        const leaseUntil = new Date(now.getTime() + 20 * 60 * 1000);
        const existing = await this.storage.runs.findOne(
          { orgId: org._id, memberId: member._id, day },
          { session }
        );

        let runId: string;
        let version: number;
        let outcome: 'created' | 'updated' | 'unchanged' | 'pending';
        let returnedLease: Date | undefined = leaseUntil;

        if (!existing) {
          if (expectedVersion !== 0) {
            throw new DomainError('STALE', 'Run does not exist yet; use expectedVersion 0', { currentVersion: 0 });
          }
          runId = newId('run');
          version = 1;
          outcome = 'created';
          const status = mode === 'complete' ? 'complete' : mode === 'partial' ? 'partial' : 'running';
          await this.storage.runs.insertOne(
            {
              _id: runId,
              orgId: org._id,
              memberId: member._id,
              day,
              status,
              step,
              refs,
              notes,
              blockers: [],
              leaseToken: status === 'running' ? newId('lse') : undefined,
              leaseUntil: status === 'running' ? leaseUntil : undefined,
              fencingToken: 1,
              lastHeartbeatAt: now,
              version,
              createdAt: now,
              updatedAt: now
            },
            { session }
          );
          if (status !== 'running') returnedLease = undefined;
        } else {
          if (mode === 'start' && existing.status === 'running' && existing.leaseUntil && existing.leaseUntil.getTime() > now.getTime()) {
            // Return existing active run on overlap without double-claiming
            const { capacity } = await this.computeMemberCapacity(org, member, now);
            return {
              id: existing._id,
              version: existing.version,
              outcome: 'unchanged',
              leaseUntil: iso(existing.leaseUntil),
              remaining: capacity
            };
          }
          if (expectedVersion !== existing.version) {
            throw new DomainError('STALE', `Run version mismatch: expected ${expectedVersion}, actual ${existing.version}`, {
              currentVersion: existing.version
            });
          }
          runId = existing._id;
          version = existing.version + 1;
          outcome = 'updated';
          const status =
            mode === 'complete'
              ? 'complete'
              : mode === 'partial'
                ? 'partial'
                : 'running';
          const fencingIncrement = mode === 'start' || mode === 'resume' ? 1 : 0;
          if (status !== 'running') returnedLease = undefined;
          await this.storage.runs.updateOne(
            { _id: existing._id, orgId: org._id, version: existing.version },
            {
              $set: {
                status,
                step,
                refs,
                notes,
                lastHeartbeatAt: now,
                leaseUntil: returnedLease,
                leaseToken: returnedLease ? newId('lse') : undefined,
                updatedAt: now
              },
              $inc: { version: 1, fencingToken: fencingIncrement }
            },
            { session }
          );
        }

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          entityType: 'run',
          entityId: runId,
          type: `run.${mode}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Daily run ${day} (${mode}) at step "${step}"`,
          revision: version,
          at: now,
          emitOutbox: false
        });

        const { capacity } = await this.computeMemberCapacity(org, member, now);
        const res: Record<string, unknown> = { id: runId, version, outcome, remaining: capacity };
        if (returnedLease) res.leaseUntil = iso(returnedLease);
        return res;
      }
    });

    return { traceId, asOf: iso(now), ...result };
  }

  private async handleFind(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const query = (args.query as string).trim();
    const kind = args.kind as 'company' | 'contact' | 'opportunity' | 'asset' | 'run' | 'study' | 'draft';
    const queryHash = sha256Hex(`find:${kind}:${query.toLowerCase()}`);
    const offset = args.cursor
      ? verifyCursor(
          args.cursor as string,
          { queryHash, memberId: member._id, orgId: org._id },
          this.config.cursorSecret
        )
      : 0;
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    const canViewAll = canSeeAllDeals(member.role);

    if (kind === 'company') {
      const all = await this.storage.companies.find({ orgId: org._id }).toArray();
      const col = evaluateCompanyCollision({
        domain: query.includes('.') && !query.includes(' ') ? query : undefined,
        companyName: query,
        existing: all.map((c) => ({
          id: c._id,
          canonicalDomain: c.canonicalDomain,
          aliases: c.aliases,
          normalizedName: c.normalizedName,
          ownerMemberId: c.ownerMemberId
        })),
        actorMemberId: member._id,
        canViewAll
      });

      const visibleMatches = all.filter((c) => {
        const hit =
          regex.test(c.name) ||
          (c.canonicalDomain && regex.test(c.canonicalDomain)) ||
          c.aliases.some((a) => regex.test(a));
        if (!hit) return false;
        return canViewAll || c.ownerMemberId === member._id;
      });
      const slice = visibleMatches.slice(offset, offset + PAGE_SIZE + 1);
      const hasMore = slice.length > PAGE_SIZE;
      const page = hasMore ? slice.slice(0, PAGE_SIZE) : slice;
      const out: Record<string, unknown> = {
        traceId,
        asOf: iso(now),
        items: page.map((c) =>
          formatQueueItem({
            id: c._id,
            version: c.version,
            label: c.name,
            status: c.suppressed ? 'suppressed' : 'active',
            owner: c.ownerMemberId
          })
        ),
        collision: col.state
      };
      if (hasMore) {
        out.cursor = signCursor(
          { offset: offset + PAGE_SIZE, queryHash, memberId: member._id, orgId: org._id },
          this.config.cursorSecret
        );
      }
      return out;
    }

    if (kind === 'opportunity') {
      const filter: Record<string, unknown> = {
        orgId: org._id,
        title: regex,
        ...(canViewAll ? {} : { ownerMemberId: member._id })
      };
      const rows = await this.storage.deals.find(filter).skip(offset).limit(PAGE_SIZE + 1).toArray();
      const hasMore = rows.length > PAGE_SIZE;
      const page = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
      const out: Record<string, unknown> = {
        traceId,
        asOf: iso(now),
        items: page.map((d) =>
          formatQueueItem({
            id: d._id,
            version: d.version,
            label: d.title,
            status: d.stage,
            owner: d.ownerMemberId,
            due: d.dueAt,
            next: d.nextActionText
          })
        ),
        collision: 'clear'
      };
      if (hasMore) {
        out.cursor = signCursor(
          { offset: offset + PAGE_SIZE, queryHash, memberId: member._id, orgId: org._id },
          this.config.cursorSecret
        );
      }
      return out;
    }

    if (kind === 'study') {
      const rows = await this.storage.studies
        .find({ orgId: org._id, question: regex })
        .skip(offset)
        .limit(PAGE_SIZE + 1)
        .toArray();
      const hasMore = rows.length > PAGE_SIZE;
      const page = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
      const out: Record<string, unknown> = {
        traceId,
        asOf: iso(now),
        items: page.map((s) =>
          formatQueueItem({
            id: s._id,
            version: s.version,
            label: s.question,
            status: s.review,
            owner: s.recordedByMemberId
          })
        ),
        collision: 'clear'
      };
      if (hasMore) {
        out.cursor = signCursor(
          { offset: offset + PAGE_SIZE, queryHash, memberId: member._id, orgId: org._id },
          this.config.cursorSecret
        );
      }
      return out;
    }

    if (kind === 'draft') {
      const rows = await this.storage.drafts
        .find({
          orgId: org._id,
          ...(canViewAll ? {} : { createdByMemberId: member._id }),
          $or: [{ body: regex }, { destination: regex }]
        })
        .skip(offset)
        .limit(PAGE_SIZE + 1)
        .toArray();
      const hasMore = rows.length > PAGE_SIZE;
      const page = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
      return {
        traceId,
        asOf: iso(now),
        items: page.map((d) =>
          formatQueueItem({
            id: d._id,
            version: d.version,
            label: `${d.purpose} → ${d.destination}`,
            status: d.reviewState,
            owner: d.createdByMemberId
          })
        ),
        collision: 'clear'
      };
    }

    if (kind === 'asset') {
      const rows = await this.storage.assets
        .find({ orgId: org._id, title: regex })
        .skip(offset)
        .limit(PAGE_SIZE + 1)
        .toArray();
      return {
        traceId,
        asOf: iso(now),
        items: rows.slice(0, PAGE_SIZE).map((a) =>
          formatQueueItem({
            id: a._id,
            version: a.version,
            label: a.title,
            status: a.state,
            owner: a.createdByMemberId
          })
        ),
        collision: 'clear'
      };
    }

    if (kind === 'run') {
      const rows = await this.storage.runs
        .find({
          orgId: org._id,
          ...(canViewAll ? {} : { memberId: member._id }),
          $or: [{ day: regex }, { step: regex }]
        })
        .skip(offset)
        .limit(PAGE_SIZE + 1)
        .toArray();
      return {
        traceId,
        asOf: iso(now),
        items: rows.slice(0, PAGE_SIZE).map((r) =>
          formatQueueItem({
            id: r._id,
            version: r.version,
            label: `${r.day} · ${r.step}`,
            status: r.status,
            owner: r.memberId
          })
        ),
        collision: 'clear'
      };
    }

    // contact
    const rows = await this.storage.contacts
      .find({ orgId: org._id, $or: [{ name: regex }, { email: regex }] })
      .skip(offset)
      .limit(PAGE_SIZE + 1)
      .toArray();
    return {
      traceId,
      asOf: iso(now),
      items: rows.slice(0, PAGE_SIZE).map((c) =>
        formatQueueItem({
          id: c._id,
          version: c.version,
          label: c.name,
          status: c.suppressed ? 'suppressed' : 'active',
          owner: member._id
        })
      ),
      collision: 'clear'
    };
  }

  private async handleInspect(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const target = args.target as string;
    const section = args.section as string;

    if (section === 'study') {
      const study = await this.storage.studies.findOne({ _id: target, orgId: org._id });
      if (!study) throw new DomainError('NOT_FOUND', 'Record not found');
      return {
        traceId,
        asOf: iso(now),
        record: formatQueueItem({
          id: study._id,
          version: study.version,
          label: study.question,
          status: study.review,
          owner: study.recordedByMemberId
        }),
        detail: `${study.decision} | Contrary: ${study.contrary} | Revisit: ${study.revisit}`
      };
    }

    if (section === 'run') {
      const run = await this.storage.runs.findOne({ _id: target, orgId: org._id });
      if (!run) throw new DomainError('NOT_FOUND', 'Record not found');
      if (run.memberId !== member._id && !canSeeAllDeals(member.role)) {
        throw new DomainError('NOT_FOUND', 'Record not found');
      }
      return {
        traceId,
        asOf: iso(now),
        record: formatQueueItem({
          id: run._id,
          version: run.version,
          label: `${run.day} · ${run.step}`,
          status: run.status,
          owner: run.memberId
        }),
        detail: run.notes
      };
    }

    if (section === 'draft') {
      const draft = await this.storage.drafts.findOne({ _id: target, orgId: org._id });
      if (!draft) throw new DomainError('NOT_FOUND', 'Record not found');
      await assertCanAccessDeal(this.storage, {
        orgId: org._id,
        memberId: member._id,
        role: member.role,
        dealId: draft.dealId,
        at: now
      });
      return {
        traceId,
        asOf: iso(now),
        record: formatQueueItem({
          id: draft._id,
          version: draft.version,
          label: `${draft.purpose} → ${draft.destination}`,
          status: draft.reviewState,
          owner: draft.createdByMemberId
        }),
        detail: draft.body
      };
    }

    // Member calendar inspect fallback when target is a memberId
    if (target === member._id || (target.startsWith('mem_') && canSeeAllDeals(member.role))) {
      const targetMember = await this.storage.memberships.findOne({ _id: target, orgId: org._id });
      if (!targetMember) throw new DomainError('NOT_FOUND', 'Record not found');
      return {
        traceId,
        asOf: iso(now),
        record: formatQueueItem({
          id: targetMember._id,
          version: targetMember.version,
          label: targetMember.name,
          status: isMemberAway(targetMember, now) ? 'away' : targetMember.status,
          owner: targetMember._id
        }),
        detail: `Zone: ${targetMember.zone} | Daily minutes: ${targetMember.dailyMinutes} | Senders: ${targetMember.senderBindings.length}`
      };
    }

    const deal = await assertCanAccessDeal(this.storage, {
      orgId: org._id,
      memberId: member._id,
      role: member.role,
      dealId: target,
      at: now
    });
    const company = await this.storage.companies.findOne({ _id: deal.companyId, orgId: org._id });

    const base = {
      traceId,
      asOf: iso(now),
      record: formatQueueItem({
        id: deal._id,
        version: deal.version,
        label: deal.title,
        status: deal.stage,
        owner: deal.ownerMemberId,
        due: deal.dueAt,
        next: deal.nextActionText
      }),
      deal: formatDealSummary(deal, company?.name)
    };

    if (section === 'evidence') {
      const evRows = await this.storage.evidence.find({ orgId: org._id, dealId: deal._id }).sort({ createdAt: 1 }).toArray();
      return {
        ...base,
        detail: `${evRows.length} evidence record(s)`,
        evidenceIds: evRows.map((e) => e._id),
        evidence: evRows.map((e) => ({
          source: e.source,
          accessed: iso(e.accessed),
          claim: e.claim,
          kind: e.kind === 'observed' || e.kind === 'reported' || e.kind === 'inferred' || e.kind === 'unknown' ? e.kind : 'observed',
          limitation: e.limitation
        }))
      };
    }

    if (section === 'thread') {
      const msgs = await this.storage.inbound.find({ orgId: org._id, dealId: deal._id }).sort({ at: 1 }).toArray();
      const attempts = await this.storage.attempts.find({ orgId: org._id, dealId: deal._id }).sort({ createdAt: 1 }).toArray();
      const combined = [
        ...msgs.map((m) => ({
          id: m._id,
          at: iso(m.at),
          direction: 'in' as const,
          channel: m.channel,
          body: m.body,
          status: m.category
        })),
        ...attempts.map((a) => ({
          id: a._id,
          at: iso(a.createdAt),
          direction: 'out' as const,
          channel: a.channel,
          body: `Draft ${a.draftId} (${a.purpose})`,
          status: a.state
        }))
      ].sort((a, b) => a.at.localeCompare(b.at));
      return {
        ...base,
        detail: `${combined.length} message/attempt record(s) · watermark ${deal.threadWatermark}`,
        messages: combined
      };
    }

    if (section === 'assets') {
      const assets = await this.storage.assets.find({ orgId: org._id, dealId: deal._id }).sort({ createdAt: 1 }).toArray();
      return {
        ...base,
        detail: `${assets.length} asset(s)`,
        assets: assets.map((a) => ({
          id: a._id,
          label: a.title,
          status: a.state,
          locator: a.locator ?? `${this.config.baseUrl}/deals/${deal._id}/demo`,
          version: a.version
        }))
      };
    }

    if (section === 'timeline') {
      const evs = await this.storage.events.find({ orgId: org._id, dealId: deal._id }).sort({ at: -1 }).limit(PAGE_SIZE).toArray();
      return {
        ...base,
        detail: `${evs.length} event(s)`,
        history: evs.map((e) => ({
          at: iso(e.at),
          actor: e.actorMemberId,
          action: e.type,
          result: e.summary,
          ref: e.entityId
        }))
      };
    }

    if (section === 'commercial') {
      const terms = await this.storage.terms.find({ orgId: org._id, dealId: deal._id }).sort({ createdAt: -1 }).toArray();
      const payments = await this.storage.payments.find({ orgId: org._id, dealId: deal._id }).toArray();
      return {
        ...base,
        detail: `${terms.length} terms revision(s), ${payments.length} payment record(s)`
      };
    }

    const contacts = await this.storage.contacts.find({ orgId: org._id, companyId: deal.companyId }).toArray();
    return {
      ...base,
      detail: deal.hypothesis ? `Hypothesis: ${deal.hypothesis} | Question: ${deal.validationQuestion ?? 'none'}` : deal.title,
      contacts: contacts.map((c) => ({
        name: c.name,
        role: c.role ?? 'contact',
        ...(c.email ? { address: c.email } : {}),
        source: c.source
      }))
    };
  }

  private async handleStudy(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const requestKey = args.requestKey as string;
    const expectedVersion = args.expectedVersion as number;
    if (expectedVersion !== 0) {
      throw new DomainError('INVALID_INPUT', 'ssoc_study creates a new root; expectedVersion must be 0');
    }
    const sources = args.sources as Array<Record<string, unknown>>;
    for (const s of sources) {
      allowSafeUrl(String(s.source));
    }

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_study',
      requestKey,
      payload: args,
      fn: async (session) => {
        const id = newId('std');
        await this.storage.studies.insertOne(
          {
            _id: id,
            orgId: org._id,
            campaignId: args.campaign as string,
            question: args.question as string,
            date: args.date as string,
            queries: args.queries as string[],
            sampling: args.sampling as string,
            results: args.results as Array<Record<string, unknown>>,
            sources,
            contrary: args.contrary as string,
            decision: args.decision as string,
            revisit: args.revisit as string,
            review: 'recorded',
            recordedByMemberId: member._id,
            version: 1,
            createdAt: now
          },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          entityType: 'study',
          entityId: id,
          type: 'study.recorded',
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Recorded market study: ${args.question}`,
          revision: 1,
          at: now
        });
        return { id, version: 1, outcome: 'created', review: 'recorded' };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleCampaignPlan(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    if ((args.expectedVersion as number) !== 0) {
      throw new DomainError('INVALID_INPUT', 'ssoc_campaign_plan creates a new root; expectedVersion must be 0');
    }
    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_campaign_plan',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const study = await this.storage.studies.findOne(
          { _id: args.study as string, orgId: org._id },
          { session }
        );
        if (!study) {
          throw new DomainError('EVIDENCE_REQUIRED', 'Referenced study does not exist in this organization');
        }
        const id = newId('cpl');
        await this.storage.campaignPlans.insertOne(
          {
            _id: id,
            orgId: org._id,
            market: args.market as string,
            segment: args.segment as string,
            offer: args.offer as string,
            route: args.route as string,
            budgetMinutes: args.budgetMinutes as number,
            stopRule: args.stopRule as string,
            studyId: study._id,
            ...(args.reasoning ? { reasoning: args.reasoning as Record<string, unknown> } : {}),
            status: 'pending_owner_review',
            proposedByMemberId: member._id,
            version: 1,
            createdAt: now,
            updatedAt: now
          },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          entityType: 'campaign_plan',
          entityId: id,
          type: 'campaign_plan.proposed',
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Proposed campaign plan for ${args.market} / ${args.segment}`,
          revision: 1,
          at: now
        });
        return { id, version: 1, outcome: 'created', reviewId: id };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleConfigPropose(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    if ((args.expectedVersion as number) !== 0) {
      throw new DomainError('INVALID_INPUT', 'ssoc_config_propose creates a new proposal; expectedVersion must be 0');
    }
    const changes = (args.changes ?? {}) as Record<string, unknown>;
    try {
      assertAllowedProposalKeys(changes);
    } catch (err) {
      throw new DomainError('FORBIDDEN', err instanceof Error ? err.message : 'Disallowed configuration fields');
    }
    if (typeof changes.website === 'string') {
      allowSafeUrl(changes.website);
    }
    const sources = (args.sources as Array<{ url: string; title: string; accessed: string; limitation?: string }>) ?? [];
    for (const s of sources) {
      allowSafeUrl(s.url);
    }

    const mode = (args.mode as 'proposal' | 'draft' | undefined) ?? 'proposal';
    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_config_propose',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        if (mode === 'draft') {
          const existingBc = org.businessContext ?? {};
          const incomingDraft = (changes.draftNotes as { answered?: Record<string, string>; openQuestions?: string[] } | undefined) ?? {
            answered: {},
            openQuestions: (args.questions as string[]) ?? []
          };
          const mergedDraft = {
            answered: { ...(existingBc.draftNotes?.answered ?? {}), ...(incomingDraft.answered ?? {}) },
            openQuestions: incomingDraft.openQuestions ?? (args.questions as string[]) ?? [],
            updatedAt: iso(now)
          };
          const isApproved = getBusinessContextStatus(org) === 'approved';
          await this.storage.organizations.updateOne(
            { _id: org._id },
            {
              $set: {
                'businessContext.draftNotes': mergedDraft,
                ...(!isApproved ? { businessContextStatus: 'draft' } : {}),
                updatedAt: now
              }
            },
            { session }
          );
          await appendEventAndOutbox(this.storage, session, {
            orgId: org._id,
            entityType: 'business_context',
            entityId: org._id,
            type: 'business_context.draft_saved',
            actorMemberId: member._id,
            actorRole: member.role,
            source: principal.source,
            summary: `Saved onboarding draft: ${String(args.summary).slice(0, 120)}`,
            revision: org.version,
            at: now
          });
          return { id: org._id, version: Math.max(1, org.businessContextVersion ?? 1), outcome: 'created', reviewId: org._id };
        }
        const id = newId('cfg');
        await this.storage.configProposals.insertOne(
          {
            _id: id,
            orgId: org._id,
            status: 'pending_owner_review',
            summary: args.summary as string,
            rationale: args.rationale as string,
            questions: (args.questions as string[]) ?? [],
            sources,
            changes,
            playbookVersion: args.playbookVersion as string | undefined,
            proposedByMemberId: member._id,
            version: 1,
            createdAt: now,
            updatedAt: now
          },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          entityType: 'config_proposal',
          entityId: id,
          type: 'config_proposal.proposed',
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Proposed organization configuration: ${String(args.summary).slice(0, 120)}`,
          revision: 1,
          at: now
        });
        return { id, version: 1, outcome: 'created', reviewId: id };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleBusinessContext(
    args: Record<string, unknown>,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const requested = args.sections as string[] | undefined;
    const includeLearnings = Boolean(args.includeLearnings);
    const includeDraft = Boolean(args.includeDraft);
    const localDate = formatDateInZone(now, member.zone);

    const bundle = this.getIntelligence();
    const [activeCampaigns, totalCampaigns, connStats, studiesCount, pendingConfigProposals, pendingCampaignPlans, runsCount, activeRun, learnings] = await Promise.all([
      this.storage.campaigns.countDocuments({ orgId: org._id, active: true }),
      this.storage.campaigns.countDocuments({ orgId: org._id }),
      computeOAuthConnectionStats(this.storage, org._id, bundle.minPluginVersion, now),
      this.storage.studies.countDocuments({ orgId: org._id }),
      this.storage.configProposals.countDocuments({ orgId: org._id, status: 'pending_owner_review' }),
      this.storage.campaignPlans.countDocuments({ orgId: org._id, status: 'pending_owner_review' }),
      this.storage.runs.countDocuments({ orgId: org._id }),
      this.storage.runs.findOne({ orgId: org._id, memberId: member._id, day: localDate }),
      includeLearnings
        ? this.storage.commercialLearnings.find({ orgId: org._id }).sort({ createdAt: -1 }).limit(30).toArray()
        : Promise.resolve([])
    ]);
    const summaryObj = buildBusinessContextSummary(org, learnings.length, pendingConfigProposals);
    const onboarding = computeOnboardingReadiness(org, {
      connectedAgents: connStats.activeConnections,
      studies: studiesCount,
      activeCampaigns,
      totalCampaigns,
      pendingConfigProposals,
      pendingCampaignPlans,
      runs: runsCount,
      learnings: learnings.length,
      activeRunToday: Boolean(activeRun && activeRun.status === 'running')
    });
    const out: Record<string, unknown> = {
      traceId,
      asOf: iso(now),
      version: summaryObj.version,
      status: summaryObj.status,
      ...(summaryObj.updatedAt ? { updatedAt: summaryObj.updatedAt } : {}),
      summary: summaryObj.summary,
      readiness: onboarding.readiness,
      sections: extractBusinessContextSections(org, requested),
      fieldMeta: org.businessContext?.fieldMeta ?? {},
      missing: computeBusinessContextMissing(org)
    };
    if (includeDraft && org.businessContext?.draftNotes) {
      out.draftNotes = org.businessContext.draftNotes;
    }
    if (includeLearnings) {
      out.learnings = learnings.map((l) => ({
        id: l._id,
        observation: l.observation,
        impact: l.impact,
        campaignId: l.campaignId,
        dealId: l.dealId,
        evidenceRef: l.evidenceRef,
        playbookVersion: l.playbookVersion,
        status: l.status,
        createdAt: iso(l.createdAt)
      }));
    }
    return out;
  }

  private async handleLearning(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    if ((args.expectedVersion as number) !== 0) {
      throw new DomainError('INVALID_INPUT', 'ssoc_learning creates a new record; expectedVersion must be 0');
    }
    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_learning',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const id = newId('lrn');
        const status = args.recommendUpdate ? 'recommended_update' : 'recorded';
        await this.storage.commercialLearnings.insertOne(
          {
            _id: id,
            orgId: org._id,
            campaignId: args.campaignId as string | undefined,
            dealId: args.dealId as string | undefined,
            playbookVersion: args.playbookVersion as string | undefined,
            observation: args.observation as string,
            impact: args.impact as string,
            evidenceRef: args.evidenceRef as string | undefined,
            status,
            createdByMemberId: member._id,
            createdAt: now
          },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          entityType: 'commercial_learning',
          entityId: id,
          type: `learning.${status}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Recorded learning: ${String(args.observation).slice(0, 120)}`,
          revision: 1,
          at: now
        });
        return { id, status };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleCapture(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    if ((args.expectedVersion as number) !== 0) {
      throw new DomainError('INVALID_INPUT', 'ssoc_capture creates a new deal; expectedVersion must be 0');
    }
    const sourceUrl = stripTrackingParams(allowSafeUrl(args.source as string));
    const observedAt = parseIsoUtc(args.observed as string, 'observed');
    const companyName = (args.company as string).trim();
    const rawDomain = args.domain as string | undefined;
    const normDomain = normalizeDomain(rawDomain);
    const shared = normDomain ? isSharedDomain(normDomain) : true;
    const canonicalDomain = !shared && normDomain ? normDomain : undefined;

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_capture',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        // Enforce discovery readiness server-side: approved Business Context + active owner-approved campaign
        if (!isBusinessContextApproved(org)) {
          throw new DomainError(
            'POLICY_CHANGED',
            'Approved Business Context is required before prospect discovery',
            { remedy: 'Explicitly approve Business Context on /context or approve a configuration proposal' }
          );
        }
        const campaign = await this.storage.campaigns.findOne(
          { _id: args.campaign as string, orgId: org._id },
          { session }
        );
        if (!campaign || !campaign.active) {
          throw new DomainError(
            'POLICY_CHANGED',
            'An active owner-approved campaign is required before prospect discovery',
            { remedy: 'Activate or create a campaign on /research before capturing prospects' }
          );
        }

        // Check duplicate signal by org + source + sourceKey
        const dupSignal = await this.storage.deals.findOne(
          { orgId: org._id, source: sourceUrl, sourceKey: args.sourceKey as string },
          { session }
        );
        if (dupSignal) {
          throw new DomainError('COLLISION', 'Signal with this source and sourceKey was already captured');
        }

        // Check company collision strictly via canonical domain and aliases
        const existingCompanies = await this.storage.companies.find({ orgId: org._id }).toArray();
        const col = evaluateCompanyCollision({
          domain: rawDomain,
          companyName,
          existing: existingCompanies.map((c) => ({
            id: c._id,
            canonicalDomain: c.canonicalDomain,
            aliases: c.aliases,
            normalizedName: c.normalizedName,
            ownerMemberId: c.ownerMemberId
          })),
          actorMemberId: member._id,
          canViewAll: canSeeAllDeals(member.role)
        });

        let companyId: string;
        if (col.state === 'restricted') {
          throw new DomainError(
            'COLLISION',
            'Company is claimed by another member in this organization',
            { remedy: 'Request a transfer or coordinate via manager' }
          );
        }
        if (col.state === 'ambiguous') {
          throw new DomainError(
            'COLLISION',
            'Ambiguous company match requires resolution before claiming or outreach',
            { remedy: 'Provide canonical domain or resolve duplicate company manually' }
          );
        }
        if (col.state === 'owned' && col.matchedCompanyId) {
          companyId = col.matchedCompanyId;
        } else {
          companyId = newId('cmpny');
          try {
            await this.storage.companies.insertOne(
              {
                _id: companyId,
                orgId: org._id,
                name: companyName,
                normalizedName: normalizeCompanyName(companyName),
                canonicalDomain,
                aliases: [],
                ownerMemberId: member._id,
                suppressed: false,
                version: 1,
                createdAt: now,
                updatedAt: now
              },
              { session }
            );
          } catch (err) {
            if (isDuplicateKeyError(err)) {
              throw new DomainError('COLLISION', 'Company domain was concurrently claimed by another operation');
            }
            throw err;
          }
        }

        if (args.contact) {
          const c = args.contact as { name: string; role: string; address?: string; source: string };
          allowSafeUrl(c.source);
          await this.storage.contacts.insertOne(
            {
              _id: newId('cnt'),
              orgId: org._id,
              companyId,
              name: c.name,
              role: c.role,
              email: c.address,
              source: c.source,
              suppressed: false,
              version: 1,
              createdAt: now,
              updatedAt: now
            },
            { session }
          );
        }

        const dealId = newId('deal');
        const dealDoc: DealDoc = {
          _id: dealId,
          orgId: org._id,
          companyId,
          campaignId: args.campaign as string,
          ownerMemberId: member._id,
          title: args.title as string,
          buyerType: args.buyerType as DealDoc['buyerType'],
          stage: 'discovered',
          source: sourceUrl,
          sourceKey: args.sourceKey as string,
          observedAt,
          evidenceIds: [],
          threadWatermark: 0,
          version: 1,
          createdAt: now,
          updatedAt: now
        };
        try {
          await this.storage.deals.insertOne(dealDoc, { session });
        } catch (err) {
          if (isDuplicateKeyError(err)) {
            throw new DomainError('COLLISION', 'Signal was concurrently captured');
          }
          throw err;
        }

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'deal',
          entityId: dealId,
          type: 'deal.captured',
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Captured signal "${dealDoc.title}" for ${companyName}`,
          revision: 1,
          at: now
        });

        return {
          id: dealId,
          version: 1,
          outcome: 'created',
          companyId,
          deal: formatDealSummary(dealDoc, companyName)
        };
      }
    });

    return { traceId, asOf: iso(now), ...result };
  }

  private async handleResearch(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const expectedVersion = args.expectedVersion as number;
    const facts = args.facts as Array<{
      source: string;
      accessed: string;
      claim: string;
      kind: string;
      limitation: string;
    }>;
    if (!facts || facts.length === 0) {
      throw new DomainError('EVIDENCE_REQUIRED', 'At least one source-backed observation is required');
    }
    for (const f of facts) {
      allowSafeUrl(f.source);
    }

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_research',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.version !== expectedVersion) {
          throw new DomainError('STALE', `Deal version mismatch: expected ${expectedVersion}, actual ${deal.version}`, {
            currentVersion: deal.version
          });
        }
        const evidenceIds: string[] = [];
        for (const f of facts) {
          const evId = newId('ev');
          evidenceIds.push(evId);
          await this.storage.evidence.insertOne(
            {
              _id: evId,
              orgId: org._id,
              dealId,
              kind: f.kind,
              source: f.source,
              accessed: parseIsoUtc(f.accessed, 'accessed'),
              claim: f.claim,
              limitation: f.limitation,
              provenance: 'model_reported',
              playbookVersion: args.playbookVersion as string | undefined,
              actorMemberId: member._id,
              createdAt: now
            },
            { session }
          );
        }

        const contacts = (args.contacts as Array<{ name: string; role: string; address?: string; source: string }>) ?? [];
        for (const c of contacts) {
          allowSafeUrl(c.source);
          await this.storage.contacts.insertOne(
            {
              _id: newId('cnt'),
              orgId: org._id,
              companyId: deal.companyId,
              name: c.name,
              role: c.role,
              email: c.address,
              source: c.source,
              suppressed: false,
              version: 1,
              createdAt: now,
              updatedAt: now
            },
            { session }
          );
        }

        const nextStage: Stage = deal.stage === 'discovered' ? 'researched' : deal.stage;
        if (nextStage !== deal.stage) assertStageTransition(deal.stage, nextStage);

        const nextVersion = deal.version + 1;
        await this.storage.deals.updateOne(
          { _id: deal._id, orgId: org._id, version: deal.version },
          {
            $set: {
              stage: nextStage,
              counterevidence: args.counter as string,
              hypothesis: args.hypothesis as string,
              validationQuestion: args.question as string,
              nextActionText: 'Qualify with semantic evidence',
              updatedAt: now
            },
            $push: { evidenceIds: { $each: evidenceIds } },
            $inc: { version: 1 }
          },
          { session }
        );

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'deal',
          entityId: dealId,
          type: 'deal.researched',
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Attached ${evidenceIds.length} research observation(s)`,
          revision: nextVersion,
          refs: evidenceIds,
          at: now
        });

        return {
          id: dealId,
          version: nextVersion,
          outcome: 'updated',
          evidenceIds,
          next: 'Call ssoc_qualify after evaluating the full transaction context'
        };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleQualify(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const expectedVersion = args.expectedVersion as number;
    const evidenceIds = args.evidenceIds as string[];

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_qualify',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.version !== expectedVersion) {
          throw new DomainError('STALE', `Deal version mismatch: expected ${expectedVersion}, actual ${deal.version}`, {
            currentVersion: deal.version
          });
        }
        // Validate every referenced evidenceId belongs to THIS deal and org
        const matched = await this.storage.evidence
          .find({ _id: { $in: evidenceIds }, orgId: org._id, dealId }, { session })
          .toArray();
        if (matched.length !== new Set(evidenceIds).size) {
          throw new DomainError('EVIDENCE_REQUIRED', 'All evidenceIds must belong to this deal and organization');
        }

        const suppressed = await this.isSuppressed(org._id, { companyId: deal.companyId });
        const { plan } = await this.computeMemberCapacity(org, member, now);
        const gateEval = evaluateQualificationGate({
          engagement: args.engagement as 'employee' | 'project' | 'agency' | 'partner' | 'rfp' | 'prospect' | 'unknown',
          eligibility: args.eligibility as 'yes' | 'no' | 'unknown',
          geography: args.geography as 'yes' | 'no' | 'unknown',
          intent: args.intent as 'explicit' | 'inferred' | 'unknown',
          ethics: args.ethics as 'pass' | 'review' | 'exclude',
          decision: args.decision as 'qualify' | 'hold' | 'reject',
          evidenceIds,
          suppressed,
          hasCapacity: !plan.blocked,
          maxProjectHours: org.maxProjectHours,
          hours: args.hours as number | undefined
        });

        assertStageTransition(deal.stage, gateEval.result);
        const nextVersion = deal.version + 1;
        const rationale = gateEval.reason ?? (args.reason as string);

        await this.storage.deals.updateOne(
          { _id: deal._id, orgId: org._id, version: deal.version },
          {
            $set: {
              stage: gateEval.result,
              qualification: {
                engagement: args.engagement as string,
                eligibility: args.eligibility as string,
                geography: args.geography as string,
                intent: args.intent as string,
                ethics: args.ethics as string,
                hours: args.hours as number | undefined,
                route: args.route as string,
                transaction: args.transaction as string,
                alternative: args.alternative as string,
                reversal: args.reversal as string,
                evidenceIds,
                decision: args.decision as string,
                result: gateEval.result,
                reason: rationale,
                playbookVersion: args.playbookVersion as string | undefined,
                recordedAt: now,
                actorMemberId: member._id
              },
              nextActionText:
                gateEval.result === 'qualified'
                  ? 'Define strategy and proof'
                  : gateEval.result === 'hold'
                    ? 'Resolve open material fact'
                    : 'Closed (disqualified)',
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'deal',
          entityId: dealId,
          type: `deal.qualified.${gateEval.result}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Qualification -> ${gateEval.result}: ${rationale}`,
          revision: nextVersion,
          refs: evidenceIds,
          at: now
        });

        const channelGate =
          gateEval.result === 'qualified'
            ? { mode: org.simulationMode ? 'host' : 'manual', reason: `Route "${args.route}" requires approved draft before outreach`, checked: iso(now) }
            : { mode: 'blocked', reason: `Outreach blocked in state ${gateEval.result}`, checked: iso(now) };

        return { id: dealId, version: nextVersion, outcome: 'updated', result: gateEval.result, gate: channelGate };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleStrategy(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const expectedVersion = args.expectedVersion as number;
    const targetDate = parseIsoUtc(args.targetDate as string, 'targetDate');
    const estimate = args.estimate ? assertValidMoney(args.estimate as Money, 'estimate') : undefined;

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_strategy',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.version !== expectedVersion) {
          throw new DomainError('STALE', `Deal version mismatch: expected ${expectedVersion}, actual ${deal.version}`, {
            currentVersion: deal.version
          });
        }
        const taskId = newId('tsk');
        await this.storage.tasks.insertOne(
          {
            _id: taskId,
            orgId: org._id,
            dealId,
            ownerMemberId: deal.ownerMemberId,
            kind: 'review',
            dueAt: targetDate,
            reason: args.next as string,
            status: 'open',
            priority: 'normal',
            estimateMinutes: 8,
            version: 1,
            createdAt: now,
            updatedAt: now
          },
          { session }
        );

        const nextVersion = deal.version + 1;
        await this.storage.deals.updateOne(
          { _id: deal._id, orgId: org._id, version: deal.version },
          {
            $set: {
              strategy: {
                approach: args.approach as string,
                pain: args.pain as string,
                offer: args.offer as string,
                proof: args.proof as string,
                objection: args.objection as string,
                next: args.next as string,
                targetDate,
                estimate
              },
              ...(estimate ? { estimatedAmount: estimate } : {}),
              dueAt: targetDate,
              nextActionText: args.next as string,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'deal',
          entityId: dealId,
          type: 'deal.strategy_set',
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Strategy "${args.approach}" -> next: ${args.next}`,
          revision: nextVersion,
          refs: [taskId],
          at: now
        });

        return { id: dealId, version: nextVersion, outcome: 'updated', taskId };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleAction(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const expectedVersion = args.expectedVersion as number;
    const verb = args.verb as 'create' | 'complete' | 'defer' | 'cancel';
    const due = parseIsoUtc(args.due as string, 'due');

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_action',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.version !== expectedVersion) {
          throw new DomainError('STALE', `Deal version mismatch: expected ${expectedVersion}, actual ${deal.version}`, {
            currentVersion: deal.version
          });
        }

        let taskId = args.taskId as string | undefined;
        let status: 'open' | 'completed' | 'deferred' | 'cancelled' = 'open';
        if (verb === 'create') {
          taskId = newId('tsk');
          await this.storage.tasks.insertOne(
            {
              _id: taskId,
              orgId: org._id,
              dealId,
              ownerMemberId: deal.ownerMemberId,
              kind: args.kind as string,
              dueAt: due,
              reason: args.reason as string,
              status: 'open',
              priority: args.kind === 'reply' ? 'high' : 'normal',
              estimateMinutes: args.kind === 'proposal' ? 15 : 8,
              version: 1,
              createdAt: now,
              updatedAt: now
            },
            { session }
          );
        } else {
          if (!taskId) throw new DomainError('INVALID_INPUT', `taskId is required for verb "${verb}"`);
          status = verb === 'complete' ? 'completed' : verb === 'defer' ? 'deferred' : 'cancelled';
          const upd = await this.storage.tasks.updateOne(
            { _id: taskId, orgId: org._id, dealId },
            { $set: { status, dueAt: due, reason: args.reason as string, updatedAt: now }, $inc: { version: 1 } },
            { session }
          );
          if (upd.matchedCount === 0) throw new DomainError('NOT_FOUND', 'Task not found');
        }

        const nextVersion = deal.version + 1;
        await this.storage.deals.updateOne(
          { _id: deal._id, orgId: org._id, version: deal.version },
          {
            $set: {
              ...(verb === 'create' || verb === 'defer' ? { dueAt: due, nextActionText: args.reason as string } : {}),
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'task',
          entityId: taskId,
          type: `action.${verb}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `${verb} ${args.kind}: ${args.reason}`,
          revision: nextVersion,
          at: now
        });

        return {
          id: dealId,
          version: nextVersion,
          outcome: verb === 'create' ? 'created' : 'updated',
          item: formatQueueItem({
            id: taskId,
            version: nextVersion,
            label: args.reason as string,
            status,
            owner: deal.ownerMemberId,
            due
          })
        };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleAsset(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const expectedVersion = args.expectedVersion as number;
    const state = args.state as 'planned' | 'building' | 'ready' | 'failed';
    const evidence = (args.evidence as string[]) ?? [];
    if (state === 'ready' && evidence.length === 0) {
      throw new DomainError('EVIDENCE_REQUIRED', 'Marking an asset ready requires test/access review evidence');
    }
    if (args.locator) allowSafeUrl(args.locator as string);

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_asset',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.version !== expectedVersion) {
          throw new DomainError('STALE', `Deal version mismatch: expected ${expectedVersion}, actual ${deal.version}`, {
            currentVersion: deal.version
          });
        }
        let assetId = args.assetId as string | undefined;
        let assetVersion = 1;
        if (!assetId) {
          assetId = newId('ast');
          await this.storage.assets.insertOne(
            {
              _id: assetId,
              orgId: org._id,
              dealId,
              kind: args.kind as 'prototype' | 'video' | 'proposal' | 'brief',
              state,
              title: args.title as string,
              locator: args.locator as string | undefined,
              evidence,
              synthetic: args.synthetic as boolean,
              visibility: args.visibility as 'private' | 'approved-share',
              createdByMemberId: member._id,
              version: 1,
              createdAt: now,
              updatedAt: now
            },
            { session }
          );
        } else {
          const existing = await this.storage.assets.findOne({ _id: assetId, orgId: org._id, dealId }, { session });
          if (!existing) throw new DomainError('NOT_FOUND', 'Asset not found');
          assetVersion = existing.version + 1;
          await this.storage.assets.updateOne(
            { _id: assetId, orgId: org._id },
            {
              $set: {
                state,
                title: args.title as string,
                locator: args.locator as string | undefined,
                evidence,
                synthetic: args.synthetic as boolean,
                visibility: args.visibility as 'private' | 'approved-share',
                updatedAt: now
              },
              $inc: { version: 1 }
            },
            { session }
          );
          // Any existing pending/approved draft referencing an older asset version is invalidated
          await this.storage.drafts.updateMany(
            {
              orgId: org._id,
              dealId,
              'assets.id': assetId,
              reviewState: { $in: ['pending', 'approved'] }
            },
            { $set: { reviewState: 'invalidated', updatedAt: now }, $inc: { version: 1 } },
            { session }
          );
        }

        const nextVersion = deal.version + 1;
        await this.storage.deals.updateOne(
          { _id: deal._id, orgId: org._id, version: deal.version },
          { $set: { updatedAt: now }, $inc: { version: 1 } },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'asset',
          entityId: assetId,
          type: `asset.${state}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Asset "${args.title}" v${assetVersion} -> ${state}`,
          revision: assetVersion,
          at: now
        });

        return { id: dealId, version: nextVersion, outcome: args.assetId ? 'updated' : 'created', assetRef: assetId };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleDraft(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const expectedVersion = args.expectedVersion as number;
    const sender = args.sender as string;
    const channel = args.channel as string;
    const destination = args.destination as string;
    const subject = args.subject as string | undefined;
    const body = args.body as string;
    const assets = (args.assets as Array<{ id: string; version: number }>) ?? [];
    const termsId = args.termsId as string | undefined;

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_draft',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.version !== expectedVersion) {
          throw new DomainError('STALE', `Deal version mismatch: expected ${expectedVersion}, actual ${deal.version}`, {
            currentVersion: deal.version
          });
        }
        if (await this.isSuppressed(org._id, { companyId: deal.companyId, destination })) {
          throw new DomainError('SUPPRESSED', 'Destination or company is suppressed; cannot draft outreach');
        }
        // Validate asset versions exist in this org/deal
        for (const ref of assets) {
          const a = await this.storage.assets.findOne(
            { _id: ref.id, orgId: org._id, dealId, version: ref.version },
            { session }
          );
          if (!a) {
            throw new DomainError('STALE', `Referenced asset ${ref.id} v${ref.version} not found or outdated`);
          }
        }
        if (termsId) {
          const t = await this.storage.terms.findOne({ _id: termsId, orgId: org._id, dealId }, { session });
          if (!t || t.state === 'superseded') {
            throw new DomainError('POLICY_CHANGED', 'Referenced terms revision does not exist or is superseded');
          }
        }

        const gate = this.evaluateChannelGate(org, member, sender, channel, principal.dispatchEnabled, now);
        const draftId = newId('drf');
        const digest = computeDraftDigest({
          orgId: org._id,
          dealId,
          purpose: args.purpose as string,
          sender,
          channel,
          destination,
          subject,
          body,
          assets,
          termsId,
          threadWatermark: String(deal.threadWatermark)
        });

        // Invalidate any prior active/approved draft on this deal (no more than one pending draft per thread)
        await this.storage.drafts.updateMany(
          {
            orgId: org._id,
            dealId,
            reviewState: { $in: ['pending', 'approved'] }
          },
          { $set: { reviewState: 'invalidated', updatedAt: now }, $inc: { version: 1 } },
          { session }
        );

        await this.storage.drafts.insertOne(
          {
            _id: draftId,
            orgId: org._id,
            dealId,
            purpose: args.purpose as 'first' | 'followup' | 'reply' | 'proposal' | 'calendar' | 'share' | 'handoff' | 'reminder',
            sender,
            channel,
            destination,
            subject,
            body,
            assets,
            previousId: args.previous as string | undefined,
            termsId,
            playbookVersion: args.playbookVersion as string | undefined,
            digest,
            threadWatermark: deal.threadWatermark,
            gate: { mode: gate.mode, reason: gate.reason, checked: now },
            reviewState: 'pending',
            createdByMemberId: member._id,
            version: 1,
            createdAt: now,
            updatedAt: now
          },
          { session }
        );

        const nextStage: Stage =
          deal.stage === 'qualified' || deal.stage === 'researched' || deal.stage === 'discovered'
            ? 'outreach_prepared'
            : deal.stage;
        if (nextStage !== deal.stage) assertStageTransition(deal.stage, nextStage);

        const nextDealVersion = deal.version + 1;
        await this.storage.deals.updateOne(
          { _id: deal._id, orgId: org._id, version: deal.version },
          {
            $set: {
              stage: nextStage,
              activeDraftId: draftId,
              nextActionText: 'Await human approval in SSOC review UI',
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'draft',
          entityId: draftId,
          type: 'draft.created',
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Created draft ${args.purpose} to ${destination} (gate=${gate.mode}, does not send)`,
          revision: 1,
          refs: [draftId],
          at: now
        });

        return {
          id: draftId,
          version: 1,
          outcome: 'created',
          digest,
          gate,
          reviewUrl: `${this.config.baseUrl}/today/reviews/${draftId}`
        };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleReview(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const draftId = args.draftId as string;
    const draft = await this.storage.drafts.findOne({ _id: draftId, orgId: org._id });
    if (!draft) throw new DomainError('NOT_FOUND', 'Draft not found');
    await assertCanAccessDeal(this.storage, {
      orgId: org._id,
      memberId: member._id,
      role: member.role,
      dealId: draft.dealId,
      at: now
    });

    let reviewState = draft.reviewState;
    if (reviewState === 'approved' && draft.grantExpiresAt && draft.grantExpiresAt.getTime() <= now.getTime()) {
      reviewState = 'expired';
    }
    const out: Record<string, unknown> = {
      traceId,
      asOf: iso(now),
      state: reviewState,
      sender: draft.sender,
      destination: draft.destination,
      channel: draft.channel,
      body: draft.body,
      assets: draft.assets,
      digest: draft.digest,
      version: draft.version,
      reviewUrl: `${this.config.baseUrl}/today/reviews/${draft._id}`
    };
    if (draft.subject) out.subject = draft.subject;
    if (draft.grantExpiresAt) out.expires = iso(draft.grantExpiresAt);
    return out;
  }

  private async handleReserve(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const draftId = args.draftId as string;
    const digest = args.digest as string;
    const sender = args.sender as string;
    const expectedVersion = args.expectedVersion as number;

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_reserve',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        if (!principal.dispatchEnabled) {
          throw new DomainError('FORBIDDEN', 'Dispatch is disabled for this host connection');
        }
        const draft = await this.storage.drafts.findOne({ _id: draftId, orgId: org._id }, { session });
        if (!draft) throw new DomainError('NOT_FOUND', 'Draft not found');
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId: draft.dealId, at: now },
          session
        );
        if (isMemberAway(member, now)) {
          throw new DomainError('ON_LEAVE', 'Cannot reserve outbound dispatch while on leave');
        }
        if (draft.version !== expectedVersion) {
          throw new DomainError('STALE', `Draft version mismatch: expected ${expectedVersion}, actual ${draft.version}`, {
            currentVersion: draft.version
          });
        }
        if (draft.reviewState !== 'approved') {
          throw new DomainError('APPROVAL_REQUIRED', `Draft is in state "${draft.reviewState}"; human approval required`);
        }
        if (draft.grantExpiresAt && draft.grantExpiresAt.getTime() <= now.getTime()) {
          await this.storage.drafts.updateOne(
            { _id: draft._id, orgId: org._id },
            { $set: { reviewState: 'expired', updatedAt: now } },
            { session }
          );
          throw new DomainError('EXPIRED', 'Human approval grant has expired');
        }
        if (draft.digest !== digest) {
          throw new DomainError('POLICY_CHANGED', 'Draft digest mismatch; content or assets changed after approval');
        }
        if (draft.sender !== sender) {
          throw new DomainError('FORBIDDEN', 'Sender mismatch against approved draft');
        }
        if (deal.threadWatermark !== draft.threadWatermark) {
          await this.storage.drafts.updateOne(
            { _id: draft._id, orgId: org._id },
            { $set: { reviewState: 'invalidated', updatedAt: now }, $inc: { version: 1 } },
            { session }
          );
          throw new DomainError('STALE', 'New inbound arrived after draft was prepared; grant invalidated');
        }
        if (await this.isSuppressed(org._id, { companyId: deal.companyId, destination: draft.destination })) {
          throw new DomainError('SUPPRESSED', 'Destination or company is suppressed');
        }

        // Check if an UNKNOWN attempt locks this destination + purpose
        const unknownLock = await this.storage.attempts.findOne(
          {
            orgId: org._id,
            destination: draft.destination,
            purpose: draft.purpose,
            state: 'unknown'
          },
          { session }
        );
        if (unknownLock) {
          throw new DomainError(
            'UNKNOWN',
            'Previous attempt to this destination and purpose has unknown outcome; reconcile before retrying'
          );
        }

        const gate = this.evaluateChannelGate(org, member, sender, draft.channel, principal.dispatchEnabled, now);
        if (gate.mode === 'blocked') {
          throw new DomainError('CHANNEL_BLOCKED', gate.reason);
        }

        // Atomically consume approval grant
        const upd = await this.storage.drafts.updateOne(
          { _id: draft._id, orgId: org._id, version: draft.version, reviewState: 'approved' },
          { $set: { reviewState: 'used', updatedAt: now }, $inc: { version: 1 } },
          { session }
        );
        if (upd.modifiedCount !== 1) {
          throw new DomainError('STALE', 'Draft grant was concurrently consumed or modified');
        }

        const attemptId = newId('att');
        const validUntil = new Date(now.getTime() + this.config.attemptTtlSeconds * 1000);
        await this.storage.attempts.insertOne(
          {
            _id: attemptId,
            orgId: org._id,
            dealId: draft.dealId,
            draftId: draft._id,
            draftVersion: draft.version,
            draftDigest: draft.digest,
            sender,
            channel: draft.channel,
            destination: draft.destination,
            purpose: draft.purpose,
            mode: gate.mode,
            state: 'reserved',
            validUntil,
            createdByMemberId: member._id,
            version: 1,
            createdAt: now,
            updatedAt: now
          },
          { session }
        );

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId: draft.dealId,
          entityType: 'attempt',
          entityId: attemptId,
          type: 'attempt.reserved',
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Reserved single-use dispatch attempt for ${draft.destination} (${gate.mode})`,
          revision: 1,
          refs: [draft._id, attemptId],
          at: now
        });

        return {
          id: attemptId,
          version: 1,
          outcome: 'created',
          attemptId,
          validUntil: iso(validUntil),
          mode: gate.mode
        };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleReceipt(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const attemptId = args.attemptId as string;
    const requestedState = args.state as 'reported' | 'confirmed' | 'failed' | 'unknown';
    const expectedVersion = args.expectedVersion as number;

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_receipt',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const attempt = await this.storage.attempts.findOne({ _id: attemptId, orgId: org._id }, { session });
        if (!attempt) throw new DomainError('NOT_FOUND', 'Attempt not found');
        if (attempt.version !== expectedVersion) {
          throw new DomainError('STALE', `Attempt version mismatch: expected ${expectedVersion}, actual ${attempt.version}`, {
            currentVersion: attempt.version
          });
        }

        // Confirmed requires independently verified evidence matching this attempt & channel!
        let finalState: 'reported' | 'confirmed' | 'failed' | 'unknown' = requestedState;
        if (requestedState === 'confirmed') {
          const proofRef = args.proofRef as string | undefined;
          if (!proofRef) {
            finalState = 'reported';
          } else {
            const ev = await this.storage.evidence.findOne(
              { _id: proofRef, orgId: org._id, dealId: attempt.dealId },
              { session }
            );
            if (!ev || ev.provenance !== 'independently_verified' || (ev.channel && ev.channel !== attempt.channel)) {
              finalState = 'reported';
            }
          }
        }

        const nextVersion = attempt.version + 1;
        await this.storage.attempts.updateOne(
          { _id: attempt._id, orgId: org._id, version: attempt.version },
          {
            $set: {
              state: finalState,
              evidenceId: args.proofRef as string | undefined,
              providerEvent: args.providerEvent as string | undefined,
              detail: args.detail as string,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );

        let next = 'Monitor for reply';
        if (finalState === 'unknown') {
          next = 'Locked pending human reconciliation; do NOT retry';
        } else if (finalState === 'reported') {
          next = 'Pending independent read-back or human reconciliation before counting as Contacted';
        } else if (finalState === 'confirmed') {
          const deal = await this.storage.deals.findOne({ _id: attempt.dealId, orgId: org._id }, { session });
          if (deal) {
            const targetStage: Stage =
              attempt.purpose === 'proposal'
                ? 'proposal_sent'
                : deal.stage === 'outreach_prepared' || deal.stage === 'qualified'
                  ? 'contacted'
                  : deal.stage;
            if (targetStage !== deal.stage) assertStageTransition(deal.stage, targetStage);
            await this.storage.deals.updateOne(
              { _id: deal._id, orgId: org._id },
              {
                $set: {
                  stage: targetStage,
                  ...(deal.lastConfirmedSendAt ? {} : { lastConfirmedSendAt: parseIsoUtc(args.at as string, 'at') }),
                  updatedAt: now
                },
                $inc: { version: 1 }
              },
              { session }
            );
          }
        } else if (finalState === 'failed') {
          next = 'Review failure cause before creating a fresh draft';
        }

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId: attempt.dealId,
          entityType: 'attempt',
          entityId: attempt._id,
          type: `attempt.${finalState}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Attempt receipt -> ${finalState}: ${args.detail}`,
          revision: nextVersion,
          at: now
        });

        return { id: attempt._id, version: nextVersion, outcome: 'updated', status: finalState, next };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleInbound(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const channel = args.channel as string;
    const externalId = args.externalId as string;
    const category = args.category as 'interest' | 'question' | 'decline' | 'stop' | 'bounce' | 'away' | 'other';
    const at = parseIsoUtc(args.at as string, 'at');
    const from = (args.from as string).trim();

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_inbound',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        // Inbound must be stored even when queue is full or seller is away
        const deal = await this.storage.deals.findOne({ _id: dealId, orgId: org._id }, { session });
        if (!deal) throw new DomainError('NOT_FOUND', 'Record not found');

        const existingInbound = await this.storage.inbound.findOne(
          { orgId: org._id, channel, externalId },
          { session }
        );
        if (existingInbound) {
          return {
            id: existingInbound._id,
            version: deal.version,
            outcome: 'unchanged',
            paused: true,
            suppressed: category === 'stop'
          };
        }

        const msgId = newId('inb');
        await this.storage.inbound.insertOne(
          {
            _id: msgId,
            orgId: org._id,
            dealId,
            channel,
            externalId,
            at,
            from,
            body: args.body as string,
            category,
            returnAt: args.returnAt ? parseIsoUtc(args.returnAt as string, 'returnAt') : undefined,
            actorMemberId: member._id,
            createdAt: now
          },
          { session }
        );

        // Immediately pause ALL pending or approved drafts for this deal
        await this.storage.drafts.updateMany(
          { orgId: org._id, dealId, reviewState: { $in: ['pending', 'approved'] } },
          { $set: { reviewState: 'invalidated', updatedAt: now }, $inc: { version: 1 } },
          { session }
        );

        let suppressed = false;
        let nextStage: Stage = deal.stage;
        if (category === 'stop') {
          suppressed = true;
          nextStage = 'suppressed';
          await this.storage.companies.updateOne(
            { _id: deal.companyId, orgId: org._id },
            { $set: { suppressed: true, suppressionReason: 'Inbound opt-out (stop)', suppressionAt: now, updatedAt: now } },
            { session }
          );
          await this.storage.suppressions.insertOne(
            {
              _id: newId('sup'),
              orgId: org._id,
              scope: 'company',
              targetKey: deal.companyId,
              channel,
              reason: 'Inbound opt-out (stop)',
              actorMemberId: member._id,
              createdAt: now
            },
            { session }
          );
          await this.storage.suppressions.insertOne(
            {
              _id: newId('sup'),
              orgId: org._id,
              scope: 'destination',
              targetKey: from.toLowerCase(),
              channel,
              reason: 'Inbound opt-out (stop)',
              actorMemberId: member._id,
              createdAt: now
            },
            { session }
          );
        } else if (category === 'decline') {
          nextStage = 'lost';
        } else if (category === 'bounce') {
          nextStage = 'hold';
        } else if (category === 'interest' || category === 'question') {
          if (deal.stage !== 'suppressed' && deal.stage !== 'won' && deal.stage !== 'handed_over') {
            nextStage = 'engaged';
          }
        }

        if (nextStage !== deal.stage && deal.stage !== 'suppressed') {
          assertStageTransition(deal.stage, nextStage);
        }

        const nextVersion = deal.version + 1;
        await this.storage.deals.updateOne(
          { _id: deal._id, orgId: org._id },
          {
            $set: {
              stage: deal.stage === 'suppressed' ? 'suppressed' : nextStage,
              lastInboundAt: at,
              nextActionText:
                category === 'stop'
                  ? 'Suppressed — do not contact'
                  : category === 'interest' || category === 'question'
                    ? 'Reply to buyer message'
                    : category === 'away' && args.returnAt
                      ? `Deferred until ${args.returnAt}`
                      : `Review inbound (${category})`,
              updatedAt: now
            },
            $inc: { version: 1, threadWatermark: 1 }
          },
          { session }
        );

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'inbound',
          entityId: msgId,
          type: `inbound.${category}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Inbound (${category}) from ${from}; queued outbound paused${suppressed ? ' and suppressed' : ''}`,
          revision: nextVersion,
          refs: [msgId],
          at: now
        });

        return { id: msgId, version: nextVersion, outcome: 'created', paused: true, suppressed };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleMeeting(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const expectedVersion = args.expectedVersion as number;
    const { start, end } = assertStartBeforeEnd(args.start as string, args.end as string);
    const zone = assertValidZone(args.zone as string);
    const status = args.status as 'proposed' | 'confirmed' | 'cancelled' | 'moved' | 'held' | 'missed';

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_meeting',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.version !== expectedVersion) {
          throw new DomainError('STALE', `Deal version mismatch: expected ${expectedVersion}, actual ${deal.version}`, {
            currentVersion: deal.version
          });
        }
        if (status === 'confirmed' && !args.evidenceId) {
          throw new DomainError('EVIDENCE_REQUIRED', 'Confirming a meeting requires evidenceId');
        }

        // Check overlapping confirmed meetings for this owner
        if (status === 'confirmed') {
          const overlap = await this.storage.meetings.findOne(
            {
              orgId: org._id,
              ownerMemberId: deal.ownerMemberId,
              status: 'confirmed',
              start: { $lt: end },
              end: { $gt: start },
              ...(args.eventId ? { _id: { $ne: args.eventId as string } } : {})
            },
            { session }
          );
          if (overlap) {
            throw new DomainError('CONFLICT', `Calendar conflict with existing confirmed meeting ${overlap._id}`);
          }
        }

        const meetingId = (args.eventId as string | undefined) ?? newId('mtg');
        if (args.eventId) {
          const upd = await this.storage.meetings.updateOne(
            { _id: meetingId, orgId: org._id, dealId },
            {
              $set: {
                start,
                end,
                zone,
                status,
                evidenceId: args.evidenceId as string | undefined,
                notes: args.notes as string,
                updatedAt: now
              },
              $inc: { version: 1 }
            },
            { session }
          );
          if (upd.matchedCount === 0) throw new DomainError('NOT_FOUND', 'Meeting not found');
        } else {
          await this.storage.meetings.insertOne(
            {
              _id: meetingId,
              orgId: org._id,
              dealId,
              ownerMemberId: deal.ownerMemberId,
              start,
              end,
              zone,
              status,
              evidenceId: args.evidenceId as string | undefined,
              notes: args.notes as string,
              version: 1,
              createdAt: now,
              updatedAt: now
            },
            { session }
          );
        }

        // Held meeting supersedes scheduling reminders
        if (status === 'held' || status === 'confirmed') {
          await this.storage.tasks.updateMany(
            { orgId: org._id, dealId, kind: 'meeting', status: 'open' },
            { $set: { status: status === 'held' ? 'completed' : 'open', updatedAt: now } },
            { session }
          );
        }

        let nextStage: Stage = deal.stage;
        if (status === 'confirmed' && deal.stage !== 'suppressed' && deal.stage !== 'won' && deal.stage !== 'handed_over') {
          nextStage = 'discovery_meeting';
          assertStageTransition(deal.stage, nextStage);
        }
        const nextVersion = deal.version + 1;
        await this.storage.deals.updateOne(
          { _id: deal._id, orgId: org._id, version: deal.version },
          {
            $set: {
              stage: nextStage,
              nextActionText:
                status === 'held'
                  ? 'Log recap and draft scope/terms'
                  : status === 'missed'
                    ? 'Offer one reschedule'
                    : status === 'confirmed'
                      ? 'Prepare discovery brief'
                      : 'Confirm mutual calendar slot',
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );

        const fmtShort = (d: Date) =>
          new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);
        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'meeting',
          entityId: meetingId,
          type: `meeting.${status}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Meeting ${status} (${fmtShort(start)} ${zone})`,
          revision: nextVersion,
          at: now
        });

        return {
          id: meetingId,
          version: nextVersion,
          outcome: args.eventId ? 'updated' : 'created',
          next: status === 'held' ? 'Record scope via ssoc_terms' : `Meeting status: ${status}`
        };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleTerms(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const expectedVersion = args.expectedVersion as number;
    const steps = args.steps as Array<{ title: string; acceptance: string; cost: Money; hours: number }>;
    const state = args.state as 'draft' | 'accepted' | 'declined';
    const { total, firstDue } = sumStepsTotal(steps);

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_terms',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.version !== expectedVersion) {
          throw new DomainError('STALE', `Deal version mismatch: expected ${expectedVersion}, actual ${deal.version}`, {
            currentVersion: deal.version
          });
        }
        if (state === 'accepted' && !args.evidenceId) {
          throw new DomainError('EVIDENCE_REQUIRED', 'Buyer acceptance requires written evidenceId');
        }
        if (args.previous) {
          await this.storage.terms.updateOne(
            { _id: args.previous as string, orgId: org._id, dealId },
            { $set: { state: 'superseded', updatedAt: now }, $inc: { version: 1 } },
            { session }
          );
          // Superseded terms invalidate any draft pointing at them
          await this.storage.drafts.updateMany(
            { orgId: org._id, dealId, termsId: args.previous as string, reviewState: { $in: ['pending', 'approved'] } },
            { $set: { reviewState: 'invalidated', updatedAt: now }, $inc: { version: 1 } },
            { session }
          );
        }

        const termsId = newId('trm');
        await this.storage.terms.insertOne(
          {
            _id: termsId,
            orgId: org._id,
            dealId,
            previousId: args.previous as string | undefined,
            mode: args.mode as 'pilot' | 'milestone' | 'retainer',
            scope: args.scope as string,
            exclusions: args.exclusions as string,
            steps,
            total,
            firstDue,
            expiry: args.expiry as string,
            state,
            evidenceId: args.evidenceId as string | undefined,
            playbookVersion: args.playbookVersion as string | undefined,
            acceptedAt: state === 'accepted' ? now : undefined,
            createdByMemberId: member._id,
            version: 1,
            createdAt: now,
            updatedAt: now
          },
          { session }
        );

        let nextStage: Stage = deal.stage;
        if (state === 'accepted' && deal.stage !== 'won' && deal.stage !== 'handed_over') {
          nextStage = 'payment_pending';
          assertStageTransition(deal.stage, nextStage);
        } else if (state === 'declined') {
          nextStage = 'lost';
          assertStageTransition(deal.stage, nextStage);
        }
        const nextVersion = deal.version + 1;
        await this.storage.deals.updateOne(
          { _id: deal._id, orgId: org._id, version: deal.version },
          {
            $set: {
              stage: nextStage,
              estimatedAmount: total,
              nextActionText:
                state === 'accepted'
                  ? `Collect first milestone ${firstDue.currency} ${(firstDue.minor / 100).toFixed(2)}`
                  : state === 'declined'
                    ? 'Closed (terms declined)'
                    : 'Approve & send proposal via ssoc_draft',
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'terms',
          entityId: termsId,
          type: `terms.${state}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Terms (${args.mode}, ${state}) total ${total.currency} ${(total.minor / 100).toFixed(2)}`,
          revision: 1,
          refs: [termsId],
          at: now
        });

        return { id: termsId, version: nextVersion, outcome: 'created', total, firstDue };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handlePaymentReport(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const termsId = args.termsId as string;
    const amount = assertValidMoney(args.amount as Money, 'amount');
    const provider = (args.provider as string).trim();
    const reference = (args.reference as string).trim();

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_payment_report',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        const terms = await this.storage.terms.findOne({ _id: termsId, orgId: org._id, dealId }, { session });
        if (!terms) throw new DomainError('NOT_FOUND', 'Terms revision not found');
        if (terms.state !== 'accepted') {
          throw new DomainError('POLICY_CHANGED', 'Payments can only be reported against accepted terms');
        }
        if (amount.currency !== terms.firstDue.currency) {
          throw new DomainError(
            'MONEY_MISMATCH',
            `Payment currency ${amount.currency} does not match accepted currency ${terms.firstDue.currency}`
          );
        }

        const existing = await this.storage.payments.findOne(
          { orgId: org._id, provider, reference },
          { session }
        );
        if (existing) {
          return {
            id: existing._id,
            version: existing.version,
            outcome: 'unchanged',
            verification: existing.status === 'verified' ? 'previously_verified' : 'pending'
          };
        }

        const payId = newId('pay');
        await this.storage.payments.insertOne(
          {
            _id: payId,
            orgId: org._id,
            dealId,
            termsId,
            amount,
            provider,
            reference,
            paidAt: parseIsoUtc(args.paidAt as string, 'paidAt'),
            proofRef: args.proofRef as string,
            status: 'pending',
            reportedByMemberId: member._id,
            version: 1,
            createdAt: now,
            updatedAt: now
          },
          { session }
        );

        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'payment',
          entityId: payId,
          type: 'payment.reported',
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Claimed payment ${amount.currency} ${(amount.minor / 100).toFixed(2)} (${provider}/${reference}) — pending independent verification`,
          revision: 1,
          refs: [payId, termsId],
          at: now
        });

        // Never sets Won or verifies funds!
        return { id: payId, version: 1, outcome: 'created', verification: 'pending' };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleHandoff(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const state = args.state as 'prepare' | 'partial' | 'request_completion';
    const slackRef = args.slackRef as string | undefined;
    const clickupRef = args.clickupRef as string | undefined;

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_handoff',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.stage !== 'won' && deal.stage !== 'handed_over') {
          throw new DomainError('INVALID_TRANSITION', 'Handoff can only be created after verified Won');
        }

        const existing = await this.storage.handoffs.findOne({ orgId: org._id, dealId }, { session });
        const finalSlack = slackRef ?? existing?.slackRef;
        const finalClickup = clickupRef ?? existing?.clickupRef;
        const missing: string[] = [];
        if (!finalSlack) missing.push('slackRef');
        if (!finalClickup) missing.push('clickupRef');
        if (!existing?.acknowledgedAt) missing.push('deliveryOwnerAck');

        const computedState =
          state === 'request_completion' && missing.length === 0
            ? 'request_completion'
            : finalSlack || finalClickup
              ? 'partial'
              : 'prepare';

        if (!existing) {
          const id = newId('hnd');
          await this.storage.handoffs.insertOne(
            {
              _id: id,
              orgId: org._id,
              dealId,
              termsId: args.termsId as string,
              deliveryOwner: args.deliveryOwner as string,
              slackRef: finalSlack,
              clickupRef: finalClickup,
              evidenceIds: args.evidenceIds as string[],
              risks: args.risks as string[],
              state: computedState,
              missing,
              version: 1,
              createdAt: now,
              updatedAt: now
            },
            { session }
          );
          await appendEventAndOutbox(this.storage, session, {
            orgId: org._id,
            dealId,
            entityType: 'handoff',
            entityId: id,
            type: `handoff.${computedState}`,
            actorMemberId: member._id,
            actorRole: member.role,
            source: principal.source,
            summary: `Handoff ${computedState}; missing: ${missing.join(', ') || 'none'}`,
            revision: 1,
            at: now
          });
          return { id, version: 1, outcome: 'created', missing };
        }

        const nextVersion = existing.version + 1;
        await this.storage.handoffs.updateOne(
          { _id: existing._id, orgId: org._id },
          {
            $set: {
              deliveryOwner: args.deliveryOwner as string,
              slackRef: finalSlack,
              clickupRef: finalClickup,
              evidenceIds: args.evidenceIds as string[],
              risks: args.risks as string[],
              state: computedState,
              missing,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'handoff',
          entityId: existing._id,
          type: `handoff.${computedState}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Handoff updated -> ${computedState}; missing: ${missing.join(', ') || 'none'}`,
          revision: nextVersion,
          at: now
        });
        return { id: existing._id, version: nextVersion, outcome: 'updated', missing };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleDisposition(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const expectedVersion = args.expectedVersion as number;
    const state = args.state as 'hold' | 'dormant' | 'lost' | 'disqualified' | 'suppressed' | 'reopen';

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_disposition',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.version !== expectedVersion) {
          throw new DomainError('STALE', `Deal version mismatch: expected ${expectedVersion}, actual ${deal.version}`, {
            currentVersion: deal.version
          });
        }
        if (deal.stage === 'suppressed' && state !== 'suppressed') {
          throw new DomainError('SUPPRESSED', 'Suppression always wins; cannot reopen a suppressed opportunity');
        }
        let targetStage: Stage = state === 'reopen' ? 'researched' : state;
        if (state === 'reopen') {
          if (await this.isSuppressed(org._id, { companyId: deal.companyId })) {
            throw new DomainError('SUPPRESSED', 'Company is suppressed; cannot reopen');
          }
          if (!args.evidenceId) {
            throw new DomainError('EVIDENCE_REQUIRED', 'New signal or inbound evidenceId is required to reopen');
          }
        }
        assertStageTransition(deal.stage, targetStage);

        if (state === 'suppressed') {
          await this.storage.companies.updateOne(
            { _id: deal.companyId, orgId: org._id },
            { $set: { suppressed: true, suppressionReason: args.reason as string, suppressionAt: now, updatedAt: now } },
            { session }
          );
          await this.storage.suppressions.insertOne(
            {
              _id: newId('sup'),
              orgId: org._id,
              scope: 'company',
              targetKey: deal.companyId,
              reason: args.reason as string,
              actorMemberId: member._id,
              createdAt: now
            },
            { session }
          );
          await this.storage.drafts.updateMany(
            { orgId: org._id, dealId, reviewState: { $in: ['pending', 'approved'] } },
            { $set: { reviewState: 'invalidated', updatedAt: now }, $inc: { version: 1 } },
            { session }
          );
        }

        const nextVersion = deal.version + 1;
        await this.storage.deals.updateOne(
          { _id: deal._id, orgId: org._id, version: deal.version },
          {
            $set: {
              stage: targetStage,
              dispositionReason: args.reason as string,
              revisitAt: args.revisit ? parseIsoUtc(args.revisit as string, 'revisit') : undefined,
              updatedAt: now
            },
            $inc: { version: 1 }
          },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'deal',
          entityId: dealId,
          type: `deal.disposition.${state}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Disposition -> ${targetStage}: ${args.reason}`,
          revision: nextVersion,
          at: now
        });

        return { id: dealId, version: nextVersion, outcome: 'updated', stage: targetStage };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleAvailability(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const { start, end } = assertStartBeforeEnd(args.start as string, args.end as string);
    const mode = args.mode as 'away' | 'return';
    const expectedVersion = args.expectedVersion as number;

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_availability',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        if (member.version !== expectedVersion) {
          throw new DomainError('STALE', `Member version mismatch: expected ${expectedVersion}, actual ${member.version}`, {
            currentVersion: member.version
          });
        }

        const affectedDeals = await this.storage.deals
          .find({
            orgId: org._id,
            ownerMemberId: member._id,
            dueAt: { $gte: start, $lt: end }
          }, { session })
          .toArray();

        let uncovered = affectedDeals.length;
        const winId = newId('lv');
        if (mode === 'away') {
          let coverMemberId: string | undefined;
          if (args.coverMember) {
            const cover = await this.storage.memberships.findOne(
              { _id: args.coverMember as string, orgId: org._id, status: 'active' },
              { session }
            );
            if (!cover) throw new DomainError('NOT_FOUND', 'Requested cover member not found in organization');
            coverMemberId = cover._id;
            await this.storage.coverages.insertOne(
              {
                _id: newId('cov'),
                orgId: org._id,
                fromMemberId: member._id,
                toMemberId: cover._id,
                start,
                end,
                dealIds: affectedDeals.map((d) => d._id),
                status: 'pending',
                version: 1,
                createdAt: now,
                updatedAt: now
              },
              { session }
            );
          }
          await this.storage.memberships.updateOne(
            { _id: member._id, orgId: org._id },
            {
              $push: { leaveWindows: { id: winId, start, end, mode: 'away', coverMemberId, status: 'active' } },
              $set: { updatedAt: now },
              $inc: { version: 1 }
            },
            { session }
          );
        } else {
          uncovered = 0;
          await this.storage.memberships.updateOne(
            { _id: member._id, orgId: org._id },
            {
              $set: {
                'leaveWindows.$[w].status': 'returned',
                updatedAt: now
              },
              $inc: { version: 1 }
            },
            { session, arrayFilters: [{ 'w.status': 'active' }] }
          );
        }

        const nextVersion = member.version + 1;
        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          entityType: 'membership',
          entityId: member._id,
          type: `availability.${mode}`,
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Availability ${mode} (${iso(start)} - ${iso(end)}), affected=${affectedDeals.length}, uncovered=${uncovered}`,
          revision: nextVersion,
          at: now
        });

        return { id: member._id, version: nextVersion, outcome: 'updated', affected: affectedDeals.length, uncovered };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleTransfer(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const dealId = args.dealId as string;
    const toMember = args.toMember as string;
    const expectedVersion = args.expectedVersion as number;

    const { result } = await this.storage.runIdempotent({
      orgId: org._id,
      memberId: member._id,
      tool: 'ssoc_transfer',
      requestKey: args.requestKey as string,
      payload: args,
      fn: async (session) => {
        const deal = await assertCanAccessDeal(
          this.storage,
          { orgId: org._id, memberId: member._id, role: member.role, dealId, at: now },
          session
        );
        if (deal.version !== expectedVersion) {
          throw new DomainError('STALE', `Deal version mismatch: expected ${expectedVersion}, actual ${deal.version}`, {
            currentVersion: deal.version
          });
        }
        const recipient = await this.storage.memberships.findOne(
          { _id: toMember, orgId: org._id, status: 'active' },
          { session }
        );
        if (!recipient) throw new DomainError('NOT_FOUND', 'Target member not found in organization');

        const reviewId = newId('xfr');
        await this.storage.transfers.insertOne(
          {
            _id: reviewId,
            orgId: org._id,
            dealId,
            fromMemberId: deal.ownerMemberId,
            toMemberId: toMember,
            reason: args.reason as string,
            expiry: args.expiry ? parseIsoUtc(args.expiry as string, 'expiry') : undefined,
            status: 'pending',
            version: 1,
            createdAt: now,
            updatedAt: now
          },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId: org._id,
          dealId,
          entityType: 'transfer',
          entityId: reviewId,
          type: 'transfer.proposed',
          actorMemberId: member._id,
          actorRole: member.role,
          source: principal.source,
          summary: `Proposed transfer of ${deal.title} to ${recipient.name}: ${args.reason}`,
          revision: 1,
          at: now
        });
        return { id: reviewId, version: 1, outcome: 'created', reviewId };
      }
    });
    return { traceId, asOf: iso(now), ...result };
  }

  private async handleMetrics(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const scope = args.scope as 'mine' | 'team';
    if (scope === 'team' && !canSeeAllDeals(member.role)) {
      throw new DomainError('FORBIDDEN', 'Team metrics require owner or manager role');
    }
    const startDate = new Date(`${args.start as string}T00:00:00.000Z`);
    const endDate = new Date(`${args.end as string}T23:59:59.999Z`);
    const dealFilter: Record<string, unknown> = {
      orgId: org._id,
      createdAt: { $gte: startDate, $lte: endDate },
      ...(scope === 'mine' ? { ownerMemberId: member._id } : {}),
      ...(args.campaign ? { campaignId: args.campaign as string } : {})
    };
    const deals = await this.storage.deals.find(dealFilter).toArray();
    const stageCounts = new Map<string, number>();
    for (const d of deals) {
      stageCounts.set(d.stage, (stageCounts.get(d.stage) ?? 0) + 1);
    }
    const counts = [...stageCounts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, count]) => ({ key, reason: `Cohort stage count`, count }));

    // Only sum independently verified cleared payments, strictly grouped by currency
    const dealIds = deals.map((d) => d._id);
    const verifiedPayments = dealIds.length
      ? await this.storage.payments
          .find({ orgId: org._id, dealId: { $in: dealIds }, status: 'verified' })
          .toArray()
      : [];
    const collected = sumMoneyByCurrency(verifiedPayments.map((p) => p.amount));

    return {
      traceId,
      asOf: iso(now),
      counts,
      collected,
      limitations: [
        'Collected includes independently verified cleared receipts only; proposals and pending escrow are excluded.',
        'Currencies are never summed together without an explicit dated exchange rate.',
        `Cohort window: ${args.start} to ${args.end} (UTC).`
      ]
    };
  }

  private async handleBrief(
    args: Record<string, unknown>,
    principal: Principal,
    org: OrganizationDoc,
    member: MembershipDoc,
    traceId: string,
    now: Date
  ) {
    const day = args.day as string;
    const run = await this.storage.runs.findOne({ orgId: org._id, memberId: member._id, day });
    const stale = await this.storage.freshness
      .find({ orgId: org._id, status: { $in: ['stale', 'disconnected'] } })
      .toArray();
    const unknownAttempts = await this.storage.attempts
      .find({ orgId: org._id, createdByMemberId: member._id, state: 'unknown' })
      .toArray();
    const blockers: string[] = [
      ...stale.map((s) => `${s.source} ${s.status}`),
      ...unknownAttempts.map((a) => `Unknown dispatch lock: ${a.destination} (${a._id})`),
      ...(run?.blockers ?? [])
    ];
    const pendingDrafts = await this.storage.drafts
      .find({ orgId: org._id, createdByMemberId: member._id, reviewState: 'pending' })
      .sort({ createdAt: 1 })
      .limit(25)
      .toArray();

    const items = pendingDrafts.map((d) =>
      formatQueueItem({
        id: d._id,
        version: d.version,
        label: `${d.purpose} → ${d.destination}`,
        status: d.reviewState,
        owner: d.createdByMemberId,
        next: 'Human approval required'
      })
    );

    const lastFresh = await this.storage.freshness
      .find({ orgId: org._id, status: 'ok', lastSuccessAt: { $exists: true } })
      .sort({ lastSuccessAt: -1 })
      .limit(1)
      .toArray();

    const state = !run ? 'missing' : blockers.length > 0 && run.status !== 'complete' ? 'partial' : run.status;
    const summary = !run
      ? 'No daily run recorded yet for this date.'
      : `${items.length} pending decision(s), ${blockers.length} blocker(s). Last step: ${run.step}.`;

    const out: Record<string, unknown> = {
      traceId,
      asOf: iso(now),
      state,
      items,
      blockers,
      summary
    };
    if (lastFresh[0]?.lastSuccessAt) {
      out.lastSync = iso(lastFresh[0].lastSuccessAt);
    }
    return out;
  }
}
