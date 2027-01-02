import { DomainError, sumMoneyByCurrency } from '@ssoc/domain';
import {
  isDuplicateKeyError,
  type CapabilityProfile,
  type Storage,
  type WorkItemDoc,
  type WorkItemStatus
} from '@ssoc/storage';
import { appendEventAndOutbox, isMemberAway, newId } from './audit.js';
import type { Role } from '@ssoc/contracts';

export interface WorkActor {
  orgId: string;
  memberId: string;
  role: Role;
  zone: string;
  source: 'web' | 'mcp' | 'system';
}

const LEGAL_TRANSITIONS: Record<WorkItemStatus, readonly WorkItemStatus[]> = {
  planned: ['ready', 'in_progress', 'waiting', 'cancelled'],
  ready: ['in_progress', 'waiting', 'planned', 'cancelled'],
  in_progress: ['waiting', 'in_review', 'completed', 'cancelled', 'ready'],
  waiting: ['ready', 'in_progress', 'planned', 'cancelled'],
  in_review: ['completed', 'in_progress', 'waiting', 'cancelled'],
  completed: ['in_review', 'in_progress'],
  cancelled: ['planned', 'ready']
};

export class WorkService {
  constructor(
    private readonly storage: Storage,
    private readonly clock?: () => Date
  ) {}

  private now(): Date {
    return this.clock ? this.clock() : new Date();
  }

  private async assertNoCycle(orgId: string, itemId: string | null, dependencies: string[]) {
    if (dependencies.length === 0) return;
    if (itemId && dependencies.includes(itemId)) {
      throw new DomainError('CONFLICT', 'Work item cannot depend on itself');
    }
    const all = await this.storage.workItems
      .find({ orgId }, { projection: { _id: 1, dependencies: 1 } })
      .toArray();
    const depMap = new Map<string, string[]>(all.map((w) => [w._id, w.dependencies ?? []]));
    if (itemId) depMap.set(itemId, dependencies);

    const visited = new Set<string>();
    const stack = new Set<string>();
    const dfs = (id: string) => {
      if (stack.has(id)) {
        throw new DomainError('CONFLICT', 'Dependency cycle detected');
      }
      if (visited.has(id)) return;
      visited.add(id);
      stack.add(id);
      for (const next of depMap.get(id) ?? []) {
        dfs(next);
      }
      stack.delete(id);
    };
    for (const d of dependencies) {
      if (!depMap.has(d)) {
        throw new DomainError('NOT_FOUND', `Dependency work item not found: ${d}`);
      }
      dfs(d);
    }
    if (itemId) dfs(itemId);
  }

  async createInitiative(
    actor: WorkActor,
    input: { title: string; description?: string; ownerMemberId?: string; contributors?: string[] }
  ) {
    const title = input.title.trim();
    if (!title) throw new DomainError('INVALID_INPUT', 'Initiative title is required');
    const now = this.now();
    const ownerMemberId = input.ownerMemberId ?? actor.memberId;
    const owner = await this.storage.memberships.findOne({ _id: ownerMemberId, orgId: actor.orgId, status: 'active' });
    if (!owner) throw new DomainError('NOT_FOUND', 'Active owner member not found');

    const id = newId('ini');
    const doc = {
      _id: id,
      orgId: actor.orgId,
      title,
      description: (input.description ?? '').trim(),
      ownerMemberId,
      contributors: [...new Set(input.contributors ?? [])],
      status: 'active' as const,
      version: 1,
      createdAt: now,
      updatedAt: now
    };
    await this.storage.initiatives.insertOne(doc);
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      entityType: 'initiative',
      entityId: id,
      type: 'initiative.created',
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source === 'system' ? 'worker' : actor.source,
      summary: `Created initiative: ${title}`,
      revision: 1,
      at: now
    });
    return doc;
  }

  async updateInitiative(
    actor: WorkActor,
    initiativeId: string,
    patch: Partial<{ title: string; description: string; ownerMemberId: string; contributors: string[]; status: 'active' | 'paused' | 'completed' | 'archived' }>
  ) {
    if (actor.role !== 'owner' && actor.role !== 'manager') {
      throw new DomainError('FORBIDDEN', 'Only owners or managers can edit initiatives');
    }
    if (patch.ownerMemberId) {
      const m = await this.storage.memberships.findOne({ _id: patch.ownerMemberId, orgId: actor.orgId, status: 'active' });
      if (!m) throw new DomainError('NOT_FOUND', 'Active owner member not found');
    }
    const setPatch: Record<string, unknown> = { updatedAt: this.now() };
    if (patch.title !== undefined) setPatch.title = patch.title.trim();
    if (patch.description !== undefined) setPatch.description = patch.description.trim();
    if (patch.ownerMemberId !== undefined) setPatch.ownerMemberId = patch.ownerMemberId;
    if (patch.contributors !== undefined) setPatch.contributors = [...new Set(patch.contributors)];
    if (patch.status !== undefined) setPatch.status = patch.status;
    const updated = await this.storage.initiatives.findOneAndUpdate(
      { _id: initiativeId, orgId: actor.orgId },
      { $set: setPatch, $inc: { version: 1 } },
      { returnDocument: 'after' }
    );
    if (!updated) throw new DomainError('NOT_FOUND', 'Initiative not found');
    return updated;
  }

  async createWorkItem(
    actor: WorkActor,
    input: {
      parentType: 'initiative' | 'deal';
      parentId: string;
      title: string;
      deliverable: string;
      whyMatters?: string;
      acceptanceCriteria?: string;
      ownerMemberId?: string;
      proposedOwnerMemberId?: string;
      plannedContributorId?: string;
      contributors?: string[];
      reviewerMemberId?: string;
      priority?: 'urgent' | 'high' | 'normal' | 'low';
      dueAt?: string;
      recurrence?: 'none' | 'daily' | 'weekly' | 'monthly';
      zone?: string;
      estimatedMinutes?: number;
      dependencies?: string[];
      reviewRequired?: boolean;
      requiresArtifact?: boolean;
      dedupeKey?: string;
    }
  ): Promise<WorkItemDoc> {
    const title = input.title.trim();
    const deliverable = input.deliverable.trim();
    if (!title || !deliverable) {
      throw new DomainError('INVALID_INPUT', 'title and deliverable are required');
    }
    if (input.parentType === 'initiative') {
      const ini = await this.storage.initiatives.findOne({ _id: input.parentId, orgId: actor.orgId });
      if (!ini) throw new DomainError('NOT_FOUND', 'Parent initiative not found');
    } else {
      const deal = await this.storage.deals.findOne({ _id: input.parentId, orgId: actor.orgId });
      if (!deal) throw new DomainError('NOT_FOUND', 'Parent opportunity not found');
    }

    if (input.ownerMemberId) {
      const m = await this.storage.memberships.findOne({ _id: input.ownerMemberId, orgId: actor.orgId, status: 'active' });
      if (!m) throw new DomainError('NOT_FOUND', 'Assigned member must be active in this workspace');
    }
    if (input.reviewerMemberId) {
      const r = await this.storage.memberships.findOne({ _id: input.reviewerMemberId, orgId: actor.orgId, status: 'active' });
      if (!r) throw new DomainError('NOT_FOUND', 'Reviewer must be active in this workspace');
    }

    const deps = [...new Set(input.dependencies ?? [])];
    await this.assertNoCycle(actor.orgId, null, deps);

    // Check if prerequisites are incomplete -> start in 'waiting'
    let status: WorkItemStatus = 'ready';
    let blockerReason: string | undefined;
    if (deps.length > 0) {
      const depDocs = await this.storage.workItems.find({ _id: { $in: deps }, orgId: actor.orgId }).toArray();
      const incomplete = depDocs.filter((d) => d.status !== 'completed');
      if (incomplete.length > 0) {
        status = 'waiting';
        blockerReason = `Waiting on ${incomplete.map((i) => i.title).join(', ')}`;
      }
    }

    const now = this.now();
    const id = newId('wrk');
    const doc: WorkItemDoc = {
      _id: id,
      orgId: actor.orgId,
      parentType: input.parentType,
      parentId: input.parentId,
      title,
      deliverable,
      whyMatters: input.whyMatters?.trim(),
      acceptanceCriteria: input.acceptanceCriteria?.trim(),
      ownerMemberId: input.ownerMemberId,
      proposedOwnerMemberId: input.proposedOwnerMemberId,
      plannedContributorId: input.plannedContributorId || undefined,
      contributors: [...new Set(input.contributors ?? [])],
      reviewerMemberId: input.reviewerMemberId,
      requesterMemberId: actor.memberId,
      source: actor.source,
      priority: input.priority ?? 'normal',
      dueAt: input.dueAt ? new Date(input.dueAt) : undefined,
      recurrence: input.recurrence ?? 'none',
      zone: input.zone ?? actor.zone,
      estimatedMinutes: input.estimatedMinutes,
      dependencies: deps,
      blockerReason,
      status,
      reviewRequired: Boolean(input.reviewRequired),
      requiresArtifact: input.requiresArtifact ?? Boolean(input.reviewRequired),
      artifacts: [],
      reviews: [],
      comments: [],
      dedupeKey: input.dedupeKey?.trim() || undefined,
      orderIndex: Math.floor(now.getTime() / 1000),
      version: 1,
      createdAt: now,
      updatedAt: now
    };

    try {
      await this.storage.workItems.insertOne(doc);
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const existing = await this.storage.workItems.findOne({ orgId: actor.orgId, dedupeKey: doc.dedupeKey });
        if (existing) return existing;
        throw new DomainError('CONFLICT', 'Duplicate work item dedupeKey');
      }
      throw err;
    }

    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      dealId: input.parentType === 'deal' ? input.parentId : undefined,
      entityType: 'work_item',
      entityId: id,
      type: 'work.created',
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source === 'system' ? 'worker' : actor.source,
      summary: `Created work item "${title}" (${status})`,
      revision: 1,
      at: now
    });
    return doc;
  }

  async updateWorkItem(
    actor: WorkActor,
    workId: string,
    patch: Partial<{
      expectedVersion: number;
      title: string;
      deliverable: string;
      ownerMemberId: string | null;
      plannedContributorId: string | null;
      contributors: string[];
      reviewerMemberId: string | null;
      priority: 'urgent' | 'high' | 'normal' | 'low';
      dueAt: string | null;
      estimatedMinutes: number | null;
      dependencies: string[];
      reviewRequired: boolean;
      requiresArtifact: boolean;
      recurrence: 'none' | 'daily' | 'weekly' | 'monthly';
    }>
  ): Promise<WorkItemDoc> {
    const existing = await this.storage.workItems.findOne({ _id: workId, orgId: actor.orgId });
    if (!existing) throw new DomainError('NOT_FOUND', 'Work item not found');
    if (patch.expectedVersion !== undefined && existing.version !== patch.expectedVersion) {
      throw new DomainError('STALE', `Work item version mismatch: expected ${patch.expectedVersion}, actual ${existing.version}`, {
        currentVersion: existing.version
      });
    }
    if (patch.ownerMemberId) {
      const m = await this.storage.memberships.findOne({ _id: patch.ownerMemberId, orgId: actor.orgId, status: 'active' });
      if (!m) throw new DomainError('NOT_FOUND', 'Assigned member must be active in this workspace');
    }
    if (patch.reviewerMemberId) {
      const r = await this.storage.memberships.findOne({ _id: patch.reviewerMemberId, orgId: actor.orgId, status: 'active' });
      if (!r) throw new DomainError('NOT_FOUND', 'Reviewer must be active in this workspace');
    }
    const setPatch: Record<string, unknown> = { updatedAt: this.now() };
    const unsetPatch: Record<string, ''> = {};
    if (patch.title !== undefined) setPatch.title = patch.title.trim();
    if (patch.deliverable !== undefined) setPatch.deliverable = patch.deliverable.trim();
    if (patch.ownerMemberId !== undefined) {
      if (patch.ownerMemberId) setPatch.ownerMemberId = patch.ownerMemberId;
      else unsetPatch.ownerMemberId = '';
    }
    if (patch.plannedContributorId !== undefined) {
      if (patch.plannedContributorId) setPatch.plannedContributorId = patch.plannedContributorId;
      else unsetPatch.plannedContributorId = '';
    }
    if (patch.reviewerMemberId !== undefined) {
      if (patch.reviewerMemberId) setPatch.reviewerMemberId = patch.reviewerMemberId;
      else unsetPatch.reviewerMemberId = '';
    }
    if (patch.contributors !== undefined) setPatch.contributors = [...new Set(patch.contributors)];
    if (patch.priority !== undefined) setPatch.priority = patch.priority;
    if (patch.dueAt !== undefined) {
      if (patch.dueAt) setPatch.dueAt = new Date(patch.dueAt);
      else unsetPatch.dueAt = '';
    }
    if (patch.estimatedMinutes !== undefined) {
      if (typeof patch.estimatedMinutes === 'number') setPatch.estimatedMinutes = patch.estimatedMinutes;
      else unsetPatch.estimatedMinutes = '';
    }
    if (patch.dependencies !== undefined) {
      const deps = [...new Set(patch.dependencies)];
      await this.assertNoCycle(actor.orgId, workId, deps);
      setPatch.dependencies = deps;
    }
    if (patch.reviewRequired !== undefined) setPatch.reviewRequired = Boolean(patch.reviewRequired);
    if (patch.requiresArtifact !== undefined) setPatch.requiresArtifact = Boolean(patch.requiresArtifact);
    if (patch.recurrence !== undefined) setPatch.recurrence = patch.recurrence;

    const updateDoc: Record<string, unknown> = { $set: setPatch, $inc: { version: 1 } };
    if (Object.keys(unsetPatch).length > 0) updateDoc.$unset = unsetPatch;
    const updated = await this.storage.workItems.findOneAndUpdate(
      { _id: workId, orgId: actor.orgId },
      updateDoc,
      { returnDocument: 'after' }
    );
    if (!updated) throw new DomainError('NOT_FOUND', 'Work item not found');
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      dealId: updated.parentType === 'deal' ? updated.parentId : undefined,
      entityType: 'work_item',
      entityId: workId,
      type: 'work.updated',
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source === 'system' ? 'worker' : actor.source,
      summary: `Updated work item "${updated.title}"`,
      revision: updated.version,
      at: this.now()
    });
    return updated;
  }

  async addArtifact(
    actor: WorkActor,
    workId: string,
    input: {
      expectedVersion: number;
      label: string;
      locator: string;
      kind?: 'link' | 'note' | 'upload';
      visibility?: 'internal' | 'approved_share';
    }
  ): Promise<WorkItemDoc> {
    const existing = await this.storage.workItems.findOne({ _id: workId, orgId: actor.orgId });
    if (!existing) throw new DomainError('NOT_FOUND', 'Work item not found');
    if (existing.version !== input.expectedVersion) {
      throw new DomainError('STALE', `Work item version mismatch: expected ${input.expectedVersion}, actual ${existing.version}`, {
        currentVersion: existing.version
      });
    }
    const nextArtVer = (existing.artifacts.at(-1)?.version ?? 0) + 1;
    const now = this.now();
    const artifact = {
      version: nextArtVer,
      label: input.label.trim(),
      locator: input.locator.trim(),
      kind: input.kind ?? 'link',
      uploadedByMemberId: actor.memberId,
      visibility: input.visibility ?? 'internal',
      createdAt: now
    };
    const res = await this.storage.workItems.findOneAndUpdate(
      { _id: workId, orgId: actor.orgId, version: input.expectedVersion },
      { $push: { artifacts: artifact }, $set: { updatedAt: now }, $inc: { version: 1 } },
      { returnDocument: 'after' }
    );
    if (!res) throw new DomainError('STALE', 'Concurrent update on work item');
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      dealId: res.parentType === 'deal' ? res.parentId : undefined,
      entityType: 'work_item',
      entityId: workId,
      type: 'work.artifact_added',
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source === 'system' ? 'worker' : actor.source,
      summary: `Attached deliverable v${nextArtVer}: ${artifact.label}`,
      revision: res.version,
      at: now
    });
    return res;
  }

  async transitionWorkItem(
    actor: WorkActor,
    workId: string,
    input: {
      expectedVersion: number;
      status: WorkItemStatus;
      note?: string;
      cancelReason?: string;
      actualMinutes?: number;
      ownerMemberId?: string;
      orderIndex?: number;
    }
  ): Promise<{ item: WorkItemDoc; unblockedIds: string[] }> {
    const existing = await this.storage.workItems.findOne({ _id: workId, orgId: actor.orgId });
    if (!existing) throw new DomainError('NOT_FOUND', 'Work item not found');
    if (existing.version !== input.expectedVersion) {
      throw new DomainError('STALE', `Work item version mismatch: expected ${input.expectedVersion}, actual ${existing.version}`, {
        currentVersion: existing.version
      });
    }
    const target = input.status;
    if (target !== existing.status && !LEGAL_TRANSITIONS[existing.status].includes(target)) {
      throw new DomainError('INVALID_INPUT', `Illegal work transition: ${existing.status} -> ${target}`);
    }

    // Dependency gate before active / review / completion
    if (['in_progress', 'in_review', 'completed'].includes(target) && existing.dependencies.length > 0) {
      const deps = await this.storage.workItems.find({ _id: { $in: existing.dependencies }, orgId: actor.orgId }).toArray();
      const pending = deps.filter((d) => d.status !== 'completed');
      if (pending.length > 0) {
        throw new DomainError('CONFLICT', `Blocked by incomplete prerequisite(s): ${pending.map((p) => p.title).join(', ')}`);
      }
    }

    // Artifact gate for review
    if (target === 'in_review' && existing.requiresArtifact && existing.artifacts.length === 0) {
      throw new DomainError('EVIDENCE_REQUIRED', 'Attach at least one deliverable artifact before submitting for review');
    }

    // Reviewer gate: completing review-gated item requires human reviewer / owner / manager
    if (target === 'completed' && existing.reviewRequired) {
      const isReviewer =
        actor.source === 'web' &&
        (actor.role === 'owner' ||
          actor.role === 'manager' ||
          (existing.reviewerMemberId && existing.reviewerMemberId === actor.memberId));
      if (!isReviewer) {
        throw new DomainError('FORBIDDEN', 'Only the designated human reviewer or owner/manager can approve and complete this item');
      }
    }

    const now = this.now();
    const setPatch: Record<string, unknown> = {
      status: target,
      updatedAt: now
    };
    if (target === 'ready' || target === 'in_progress' || target === 'completed') {
      setPatch.blockerReason = undefined;
    }
    if (input.cancelReason) setPatch.cancelReason = input.cancelReason.trim();
    if (typeof input.actualMinutes === 'number') setPatch.actualMinutes = input.actualMinutes;
    if (typeof input.orderIndex === 'number') setPatch.orderIndex = input.orderIndex;
    if (input.ownerMemberId !== undefined) {
      if (input.ownerMemberId) {
        const mem = await this.storage.memberships.findOne({ _id: input.ownerMemberId, orgId: actor.orgId, status: 'active' });
        if (!mem) throw new DomainError('NOT_FOUND', 'Target member is not active in this workspace');
      }
      setPatch.ownerMemberId = input.ownerMemberId || undefined;
    }

    const updated = await this.storage.workItems.findOneAndUpdate(
      { _id: workId, orgId: actor.orgId, version: input.expectedVersion },
      { $set: setPatch, $inc: { version: 1 } },
      { returnDocument: 'after' }
    );
    if (!updated) throw new DomainError('STALE', 'Concurrent update on work item');

    const unblockedIds: string[] = [];
    if (target === 'completed') {
      const dependents = await this.storage.workItems
        .find({ orgId: actor.orgId, dependencies: workId, status: { $in: ['waiting', 'planned'] } })
        .toArray();
      for (const dep of dependents) {
        const prereqs = await this.storage.workItems
          .find({ _id: { $in: dep.dependencies }, orgId: actor.orgId })
          .toArray();
        if (prereqs.every((p) => p.status === 'completed')) {
          await this.storage.workItems.updateOne(
            { _id: dep._id, orgId: actor.orgId },
            { $set: { status: 'ready', blockerReason: undefined, updatedAt: now }, $inc: { version: 1 } }
          );
          unblockedIds.push(dep._id);
          await appendEventAndOutbox(this.storage, undefined, {
            orgId: actor.orgId,
            dealId: dep.parentType === 'deal' ? dep.parentId : undefined,
            entityType: 'work_item',
            entityId: dep._id,
            type: 'work.unblocked',
            actorMemberId: actor.memberId,
            actorRole: actor.role,
            source: actor.source === 'system' ? 'worker' : actor.source,
            summary: `Unblocked "${dep.title}" after "${updated.title}" completed`,
            revision: dep.version + 1,
            at: now
          });
        }
      }
    }

    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      dealId: updated.parentType === 'deal' ? updated.parentId : undefined,
      entityType: 'work_item',
      entityId: workId,
      type: `work.status_${target}`,
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source === 'system' ? 'worker' : actor.source,
      summary: `"${updated.title}" -> ${target.replace(/_/g, ' ')}${input.note ? ` (${input.note})` : ''}`,
      revision: updated.version,
      at: now
    });

    return { item: updated, unblockedIds };
  }

  async reviewWorkItem(
    actor: WorkActor,
    workId: string,
    input: {
      expectedVersion: number;
      decision: 'approved' | 'revision_requested' | 'rejected';
      note: string;
      artifactVersion?: number;
    }
  ): Promise<{ item: WorkItemDoc; unblockedIds: string[] }> {
    const existing = await this.storage.workItems.findOne({ _id: workId, orgId: actor.orgId });
    if (!existing) throw new DomainError('NOT_FOUND', 'Work item not found');
    const isReviewer =
      actor.source === 'web' &&
      (actor.role === 'owner' ||
        actor.role === 'manager' ||
        (existing.reviewerMemberId && existing.reviewerMemberId === actor.memberId));
    if (!isReviewer) {
      throw new DomainError('FORBIDDEN', 'Only designated reviewers, managers, or owners can decide reviews');
    }
    if (existing.version !== input.expectedVersion) {
      throw new DomainError('STALE', `Work item version mismatch: expected ${input.expectedVersion}, actual ${existing.version}`, {
        currentVersion: existing.version
      });
    }
    const now = this.now();
    const rev = {
      id: newId('wrev'),
      artifactVersion: input.artifactVersion ?? existing.artifacts.at(-1)?.version,
      decision: input.decision,
      note: input.note.trim(),
      reviewerMemberId: actor.memberId,
      at: now
    };
    await this.storage.workItems.updateOne(
      { _id: workId, orgId: actor.orgId, version: input.expectedVersion },
      { $push: { reviews: rev }, $set: { updatedAt: now } }
    );
    const nextStatus: WorkItemStatus =
      input.decision === 'approved' ? 'completed' : input.decision === 'revision_requested' ? 'in_progress' : 'waiting';
    return this.transitionWorkItem(actor, workId, {
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      note: `${input.decision}: ${input.note.trim()}`
    });
  }

  async addComment(actor: WorkActor, workId: string, text: string) {
    const clean = text.trim();
    if (!clean) throw new DomainError('INVALID_INPUT', 'Comment cannot be empty');
    const now = this.now();
    const comment = { id: newId('cmt'), authorMemberId: actor.memberId, text: clean, at: now };
    const updated = await this.storage.workItems.findOneAndUpdate(
      { _id: workId, orgId: actor.orgId },
      { $push: { comments: comment }, $set: { updatedAt: now }, $inc: { version: 1 } },
      { returnDocument: 'after' }
    );
    if (!updated) throw new DomainError('NOT_FOUND', 'Work item not found');
    return updated;
  }

  async listWorkBoard(actor: WorkActor, filters?: { view?: 'mine' | 'team'; status?: string; parentType?: string; parentId?: string; ownerMemberId?: string; blockedOnly?: boolean; reviewOnly?: boolean }) {
    const canSeeAll = actor.role === 'owner' || actor.role === 'manager';
    const q: Record<string, unknown> = { orgId: actor.orgId };
    if (filters?.view === 'mine' || !canSeeAll) {
      q.$or = [
        { ownerMemberId: actor.memberId },
        { reviewerMemberId: actor.memberId },
        { contributors: actor.memberId },
        { requesterMemberId: actor.memberId },
        ...(canSeeAll ? [] : [{ ownerMemberId: { $exists: false } }])
      ];
    }
    if (filters?.status) q.status = filters.status;
    if (filters?.parentType) q.parentType = filters.parentType;
    if (filters?.parentId) q.parentId = filters.parentId;
    if (filters?.ownerMemberId) q.ownerMemberId = filters.ownerMemberId;
    if (filters?.blockedOnly) q.status = 'waiting';
    if (filters?.reviewOnly) q.status = 'in_review';

    const nowMs = this.now().getTime();
    const [items, allOrgWork, initiatives, deals, members, plannedContributors] = await Promise.all([
      this.storage.workItems.find(q).sort({ orderIndex: 1, createdAt: -1 }).toArray(),
      this.storage.workItems.find({ orgId: actor.orgId, parentType: 'initiative' }, { projection: { parentId: 1, status: 1 } }).toArray(),
      this.storage.initiatives.find({ orgId: actor.orgId }).sort({ createdAt: -1 }).toArray(),
      this.storage.deals.find({ orgId: actor.orgId }, { projection: { _id: 1, title: 1, stage: 1 } }).toArray(),
      this.storage.memberships.find({ orgId: actor.orgId, status: 'active' }, { projection: { _id: 1, name: 1, email: 1, role: 1 } }).toArray(),
      this.storage.plannedContributors.find({ orgId: actor.orgId, mappedMemberId: { $exists: false } }).sort({ createdAt: 1 }).toArray()
    ]);

    const enrichedInitiatives = initiatives.map((ini) => {
      const children = allOrgWork.filter((w) => w.parentId === ini._id && w.status !== 'cancelled');
      const completed = children.filter((w) => w.status === 'completed').length;
      return {
        ...ini,
        taskCount: children.length,
        completedCount: completed,
        progressPct: children.length ? Math.round((completed / children.length) * 100) : 0
      };
    });

    const enriched = items.map((w) => ({
      ...w,
      overdue: Boolean(w.dueAt && w.dueAt.getTime() < nowMs && !['completed', 'cancelled'].includes(w.status))
    }));
    const counts: Record<string, number> = {};
    for (const st of ['planned', 'ready', 'in_progress', 'waiting', 'in_review', 'completed', 'cancelled']) {
      counts[st] = 0;
    }
    for (const w of enriched) counts[w.status] = (counts[w.status] ?? 0) + 1;

    return { items: enriched, initiatives: enrichedInitiatives, deals, members, plannedContributors, counts };
  }

  async updateMemberCapability(
    actor: WorkActor,
    targetMemberId: string,
    profile: CapabilityProfile
  ) {
    const canEdit = targetMemberId === actor.memberId || actor.role === 'owner' || actor.role === 'manager';
    if (!canEdit) throw new DomainError('FORBIDDEN', 'You can only edit your own capability profile');
    const now = this.now();
    const updated = await this.storage.memberships.findOneAndUpdate(
      { _id: targetMemberId, orgId: actor.orgId },
      {
        $set: {
          capabilityProfile: { ...profile, confirmedAt: now },
          updatedAt: now
        },
        $inc: { version: 1 }
      },
      { returnDocument: 'after' }
    );
    if (!updated) throw new DomainError('NOT_FOUND', 'Member not found');
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      entityType: 'membership',
      entityId: targetMemberId,
      type: 'member.capability_updated',
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source === 'system' ? 'worker' : actor.source,
      summary: `Updated capability profile for ${updated.name}`,
      revision: updated.version,
      at: now
    });
    return updated;
  }

  async createPlannedContributor(
    actor: WorkActor,
    input: {
      name: string;
      targetEmail?: string;
      proposedRole: string;
      strengths?: string[];
      responsibilities?: string;
      supervision?: 'independent' | 'supervised';
      reviewerEligible?: boolean;
      weeklyDeliveryMinutes?: number;
    }
  ) {
    if (actor.role !== 'owner' && actor.role !== 'manager') {
      throw new DomainError('FORBIDDEN', 'Only owners or managers can add planned contributors');
    }
    const name = input.name.trim();
    if (!name || !input.proposedRole.trim()) {
      throw new DomainError('INVALID_INPUT', 'name and proposedRole are required');
    }
    const now = this.now();
    const doc = {
      _id: newId('plc'),
      orgId: actor.orgId,
      name,
      targetEmail: input.targetEmail?.trim().toLowerCase() || undefined,
      proposedRole: input.proposedRole.trim(),
      strengths: input.strengths ?? [],
      responsibilities: (input.responsibilities ?? '').trim(),
      supervision: input.supervision ?? 'independent',
      reviewerEligible: Boolean(input.reviewerEligible),
      weeklyDeliveryMinutes: input.weeklyDeliveryMinutes,
      createdByMemberId: actor.memberId,
      createdAt: now,
      updatedAt: now
    };
    await this.storage.plannedContributors.insertOne(doc);
    return doc;
  }

  async mapPlannedContributorToMember(actor: WorkActor, plannedId: string, memberId: string) {
    if (actor.role !== 'owner' && actor.role !== 'manager') {
      throw new DomainError('FORBIDDEN', 'Only owners or managers can map planned contributors');
    }
    const [planned, mem] = await Promise.all([
      this.storage.plannedContributors.findOne({ _id: plannedId, orgId: actor.orgId }),
      this.storage.memberships.findOne({ _id: memberId, orgId: actor.orgId, status: 'active' })
    ]);
    if (!planned) throw new DomainError('NOT_FOUND', 'Planned contributor not found');
    if (!mem) throw new DomainError('NOT_FOUND', 'Active member not found');
    const now = this.now();
    await this.storage.plannedContributors.updateOne(
      { _id: plannedId, orgId: actor.orgId },
      { $set: { mappedMemberId: memberId, mappedAt: now, updatedAt: now } }
    );
    await this.storage.memberships.updateOne(
      { _id: memberId, orgId: actor.orgId },
      {
        $set: {
          capabilityProfile: {
            preferredRole: mem.capabilityProfile?.preferredRole ?? planned.proposedRole,
            strengths: mem.capabilityProfile?.strengths?.length ? mem.capabilityProfile.strengths : planned.strengths,
            supervision: mem.capabilityProfile?.supervision ?? planned.supervision,
            reviewerEligible: mem.capabilityProfile?.reviewerEligible ?? planned.reviewerEligible,
            weeklyDeliveryMinutes: mem.capabilityProfile?.weeklyDeliveryMinutes ?? planned.weeklyDeliveryMinutes,
            notes: mem.capabilityProfile?.notes ?? planned.responsibilities,
            confirmedAt: mem.capabilityProfile?.confirmedAt ?? now
          },
          updatedAt: now
        },
        $inc: { version: 1 }
      }
    );
    const taskRes = await this.storage.workItems.updateMany(
      { orgId: actor.orgId, plannedContributorId: plannedId, $or: [{ ownerMemberId: { $exists: false } }, { ownerMemberId: null as unknown as string }] },
      { $set: { ownerMemberId: memberId, updatedAt: now }, $inc: { version: 1 } }
    );
    return { plannedId, memberId, reassignedTasks: taskRes.modifiedCount };
  }

  async getTeamDirectory(actor: WorkActor) {
    const now = this.now();
    const [members, invitations, plannedContributors, workCounts, dealCounts, coverages, persons] = await Promise.all([
      this.storage.memberships.find({ orgId: actor.orgId }).sort({ createdAt: 1 }).toArray(),
      this.storage.invitations.find({ orgId: actor.orgId }).sort({ createdAt: -1 }).toArray(),
      this.storage.plannedContributors.find({ orgId: actor.orgId }).sort({ createdAt: 1 }).toArray(),
      this.storage.workItems
        .find({ orgId: actor.orgId, status: { $in: ['ready', 'in_progress', 'in_review', 'waiting'] } }, { projection: { ownerMemberId: 1, estimatedMinutes: 1 } })
        .toArray(),
      this.storage.deals
        .find({ orgId: actor.orgId, stage: { $nin: ['won', 'handed_over', 'lost', 'disqualified', 'suppressed'] } }, { projection: { ownerMemberId: 1 } })
        .toArray(),
      this.storage.coverages.find({ orgId: actor.orgId }).sort({ createdAt: -1 }).toArray(),
      this.storage.persons.find({}, { projection: { _id: 1, emailVerified: 1, adminApproved: 1, mustChangePassword: 1 } }).toArray()
    ]);
    const personMap = new Map(persons.map((p) => [p._id, p]));

    return {
      members: members.map((m) => {
        const myWork = workCounts.filter((w) => w.ownerMemberId === m._id);
        const bookedMinutes = myWork.reduce((acc, w) => acc + (w.estimatedMinutes ?? 0), 0);
        const activeDeals = dealCounts.filter((d) => d.ownerMemberId === m._id).length;
        const per = personMap.get(m.personId);
        return {
          id: m._id,
          name: m.name,
          email: m.email,
          role: m.role,
          status: m.status,
          emailVerified: Boolean(per?.emailVerified),
          adminApproved: Boolean(per?.adminApproved),
          mustChangePassword: Boolean(per?.mustChangePassword),
          zone: m.zone,
          dailyMinutes: m.dailyMinutes,
          maxActiveDeals: m.maxActiveDeals,
          away: isMemberAway(m, now),
          openWorkCount: myWork.length,
          bookedMinutes,
          activeDeals,
          capabilityProfile: m.capabilityProfile ?? null,
          senderBindingsCount: m.senderBindings.length
        };
      }),
      invitations,
      plannedContributors,
      coverages
    };
  }

  async recordAttribution(
    actor: WorkActor,
    input: {
      dealId: string;
      memberId: string;
      role: 'originator' | 'qualifier' | 'booker' | 'holder' | 'proposer' | 'closer' | 'contributor';
      sourcedBy: 'company' | 'member';
      optInAgreement: boolean;
      entitlementNote?: string;
      evidenceRef?: string;
    }
  ) {
    if (actor.role !== 'owner' && actor.role !== 'manager') {
      throw new DomainError('FORBIDDEN', 'Only owners or managers can record attribution entries');
    }
    const [deal, mem] = await Promise.all([
      this.storage.deals.findOne({ _id: input.dealId, orgId: actor.orgId }),
      this.storage.memberships.findOne({ _id: input.memberId, orgId: actor.orgId })
    ]);
    if (!deal) throw new DomainError('NOT_FOUND', 'Opportunity not found');
    if (!mem) throw new DomainError('NOT_FOUND', 'Member not found');

    const now = this.now();
    const doc = {
      _id: newId('atr'),
      orgId: actor.orgId,
      dealId: input.dealId,
      memberId: input.memberId,
      role: input.role,
      sourcedBy: input.sourcedBy,
      optInAgreement: Boolean(input.optInAgreement),
      entitlementNote: input.entitlementNote?.trim(),
      evidenceRef: input.evidenceRef?.trim(),
      createdByMemberId: actor.memberId,
      createdAt: now
    };
    await this.storage.attributions.insertOne(doc);
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      dealId: input.dealId,
      entityType: 'attribution',
      entityId: doc._id,
      type: 'attribution.recorded',
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source === 'system' ? 'worker' : actor.source,
      summary: `Attributed ${mem.name} as ${input.role} (${input.sourcedBy}-sourced)`,
      at: now
    });
    return doc;
  }

  async getRevenueOverview(actor: WorkActor) {
    const isOwner = actor.role === 'owner';
    const [payments, terms, handoffs, deals, members, attributions] = await Promise.all([
      this.storage.payments.find({ orgId: actor.orgId }).sort({ createdAt: -1 }).toArray(),
      this.storage.terms.find({ orgId: actor.orgId }).sort({ createdAt: -1 }).toArray(),
      this.storage.handoffs.find({ orgId: actor.orgId }).toArray(),
      this.storage.deals.find({ orgId: actor.orgId }, { projection: { _id: 1, title: 1, stage: 1, ownerMemberId: 1 } }).toArray(),
      this.storage.memberships.find({ orgId: actor.orgId }, { projection: { _id: 1, name: 1 } }).toArray(),
      this.storage.attributions.find({ orgId: actor.orgId }).sort({ createdAt: -1 }).toArray()
    ]);
    const dealMap = new Map(deals.map((d) => [d._id, d]));
    const memMap = new Map(members.map((m) => [m._id, m.name]));

    // Strict financial privacy: owners see totals; non-owners see ONLY their own attributions & no org payment totals
    const visibleAttributions = isOwner
      ? attributions
      : attributions.filter((a) => a.memberId === actor.memberId);

    const verified = isOwner ? payments.filter((x) => x.status === 'verified') : [];
    const pending = isOwner ? payments.filter((x) => x.status === 'pending') : [];
    const reversed = isOwner ? payments.filter((x) => x.status === 'reversed') : [];

    return {
      scope: isOwner ? 'organization' : 'personal',
      collectedByCurrency: isOwner ? sumMoneyByCurrency(verified.map((x) => x.amount)) : [],
      pendingByCurrency: isOwner ? sumMoneyByCurrency(pending.map((x) => x.amount)) : [],
      reversedByCurrency: isOwner ? sumMoneyByCurrency(reversed.map((x) => x.amount)) : [],
      payments: isOwner
        ? payments.map((p) => ({ ...p, dealTitle: dealMap.get(p.dealId)?.title ?? p.dealId }))
        : [],
      terms: isOwner
        ? terms.map((t) => ({ ...t, dealTitle: dealMap.get(t.dealId)?.title ?? t.dealId }))
        : [],
      handoffs: isOwner
        ? handoffs.map((h) => ({ ...h, dealTitle: dealMap.get(h.dealId)?.title ?? h.dealId }))
        : [],
      attributions: visibleAttributions.map((a) => ({
        ...a,
        dealTitle: dealMap.get(a.dealId)?.title ?? a.dealId,
        memberName: memMap.get(a.memberId) ?? a.memberId,
        // Never leak another person's entitlement note
        entitlementNote: isOwner || a.memberId === actor.memberId ? a.entitlementNote : undefined
      })),
      deals: isOwner ? deals : deals.filter((d) => d.ownerMemberId === actor.memberId),
      members
    };
  }
}
