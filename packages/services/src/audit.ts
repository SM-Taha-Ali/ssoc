import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import type { Role } from '@ssoc/contracts';
import { DomainError } from '@ssoc/domain';
import type { MembershipDoc, OrganizationDoc, Storage } from '@ssoc/storage';

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '')}`;
}

export async function appendEventAndOutbox(
  storage: Storage,
  session: ClientSession | undefined,
  params: {
    orgId: string;
    dealId?: string;
    entityType: string;
    entityId: string;
    type: string;
    actorMemberId: string;
    actorRole: Role | 'system';
    source: 'mcp' | 'web' | 'worker' | 'oauth';
    summary: string;
    revision?: number;
    refs?: string[];
    at: Date;
    emitOutbox?: boolean;
    outboxPayload?: Record<string, unknown>;
  }
): Promise<string> {
  const eventId = newId('evt');
  await storage.events.insertOne(
    {
      _id: eventId,
      eventId,
      orgId: params.orgId,
      dealId: params.dealId,
      entityType: params.entityType,
      entityId: params.entityId,
      type: params.type,
      actorMemberId: params.actorMemberId,
      actorRole: params.actorRole,
      source: params.source,
      summary: params.summary,
      revision: params.revision,
      refs: params.refs,
      at: params.at
    },
    { session }
  );

  if (params.emitOutbox !== false) {
    await storage.outbox.insertOne(
      {
        _id: `obx_${eventId}`,
        eventId,
        orgId: params.orgId,
        type: params.type,
        payload: params.outboxPayload ?? {
          entityType: params.entityType,
          entityId: params.entityId,
          dealId: params.dealId ?? null,
          summary: params.summary
        },
        status: 'pending',
        attempts: 0,
        nextAttemptAt: params.at,
        createdAt: params.at
      },
      { session }
    );
  }
  return eventId;
}

export async function requireOrg(storage: Storage, orgId: string, session?: ClientSession): Promise<OrganizationDoc> {
  const org = await storage.organizations.findOne({ _id: orgId }, { session });
  if (!org) {
    throw new DomainError('NOT_FOUND', 'Organization not found');
  }
  return org;
}

export async function requireActiveMember(
  storage: Storage,
  orgId: string,
  memberId: string,
  session?: ClientSession
): Promise<MembershipDoc> {
  const member = await storage.memberships.findOne(
    { _id: memberId, orgId, status: 'active' },
    { session }
  );
  if (!member) {
    throw new DomainError('FORBIDDEN', 'Active membership required');
  }
  return member;
}

export function isMemberAway(member: MembershipDoc, at: Date): boolean {
  return member.leaveWindows.some(
    (w) => w.mode === 'away' && w.status === 'active' && w.start.getTime() <= at.getTime() && at.getTime() < w.end.getTime()
  );
}

export function canSeeAllDeals(role: Role): boolean {
  return role === 'owner' || role === 'manager';
}

export async function hasAcceptedCoverage(
  storage: Storage,
  params: { orgId: string; coverMemberId: string; ownerMemberId: string; dealId: string; at: Date },
  session?: ClientSession
): Promise<boolean> {
  const cov = await storage.coverages.findOne(
    {
      orgId: params.orgId,
      toMemberId: params.coverMemberId,
      fromMemberId: params.ownerMemberId,
      status: 'accepted',
      start: { $lte: params.at },
      end: { $gt: params.at },
      $or: [{ dealIds: { $size: 0 } }, { dealIds: params.dealId }]
    },
    { session }
  );
  return Boolean(cov);
}

export async function assertCanAccessDeal(
  storage: Storage,
  params: { orgId: string; memberId: string; role: Role; dealId: string; at: Date; requireWrite?: boolean },
  session?: ClientSession
) {
  // Cross-tenant IDs always return indistinguishable NOT_FOUND
  const deal = await storage.deals.findOne({ _id: params.dealId, orgId: params.orgId }, { session });
  if (!deal) {
    throw new DomainError('NOT_FOUND', 'Record not found');
  }
  if (deal.ownerMemberId === params.memberId || canSeeAllDeals(params.role)) {
    return deal;
  }
  const covered = await hasAcceptedCoverage(
    storage,
    {
      orgId: params.orgId,
      coverMemberId: params.memberId,
      ownerMemberId: deal.ownerMemberId,
      dealId: deal._id,
      at: params.at
    },
    session
  );
  if (covered) {
    return deal;
  }
  throw new DomainError('NOT_FOUND', 'Record not found');
}
