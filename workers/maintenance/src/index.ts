import { formatDateInZone, isBeforeDeadline } from '@ssoc/domain';
import type { Storage } from '@ssoc/storage';
import { appendEventAndOutbox } from '@ssoc/services';

export interface MaintenanceSummary {
  ranAt: string;
  agedAttemptsLockedUnknown: number;
  expiredDrafts: number;
  draftRemindersEmitted: number;
  missedRunsDetected: number;
  outboxProcessed: number;
}

/**
 * Pure deterministic maintenance worker (NO LLM, NO external sending).
 * Safe to invoke on a scheduled timer/cron or serverless invocation.
 */
export async function runMaintenanceCycle(
  storage: Storage,
  options?: { now?: Date; missedRunDeadlineHHMM?: string }
): Promise<MaintenanceSummary> {
  const now = options?.now ?? new Date();
  const deadline = options?.missedRunDeadlineHHMM ?? '10:20';

  // 1. Aged reserved / executing attempts become UNKNOWN (never auto-resend!)
  const agedAttempts = await storage.attempts
    .find({
      state: { $in: ['reserved', 'executing'] },
      validUntil: { $lt: now }
    })
    .toArray();
  let agedAttemptsLockedUnknown = 0;
  for (const a of agedAttempts) {
    const upd = await storage.attempts.updateOne(
      { _id: a._id, state: { $in: ['reserved', 'executing'] } },
      {
        $set: {
          state: 'unknown',
          detail: 'Lease expired without receipt; locked pending reconciliation (never auto-resends)',
          updatedAt: now
        },
        $inc: { version: 1 }
      }
    );
    if (upd.modifiedCount === 1) {
      agedAttemptsLockedUnknown += 1;
      await appendEventAndOutbox(storage, undefined, {
        orgId: a.orgId,
        dealId: a.dealId,
        entityType: 'attempt',
        entityId: a._id,
        type: 'attempt.expired_to_unknown',
        actorMemberId: 'system_worker',
        actorRole: 'system',
        source: 'worker',
        summary: `Attempt ${a._id} lease expired -> locked as unknown`,
        at: now
      });
    }
  }

  // 2. Expire approved drafts whose grantExpiresAt has passed
  const expRes = await storage.drafts.updateMany(
    {
      reviewState: 'approved',
      grantExpiresAt: { $lte: now }
    },
    { $set: { reviewState: 'expired', updatedAt: now }, $inc: { version: 1 } }
  );
  const expiredDrafts = expRes.modifiedCount;

  // 3. Detect stale unsent drafts (>24h pending) and emit internal reminder event once
  const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const staleDrafts = await storage.drafts
    .find({
      reviewState: 'pending',
      createdAt: { $lt: oneDayAgo }
    })
    .toArray();
  let draftRemindersEmitted = 0;
  for (const d of staleDrafts) {
    const already = await storage.events.findOne({
      orgId: d.orgId,
      entityId: d._id,
      type: 'draft.reminder_due'
    });
    if (!already) {
      await appendEventAndOutbox(storage, undefined, {
        orgId: d.orgId,
        dealId: d.dealId,
        entityType: 'draft',
        entityId: d._id,
        type: 'draft.reminder_due',
        actorMemberId: 'system_worker',
        actorRole: 'system',
        source: 'worker',
        summary: `Unsent draft ${d._id} has awaited review for >24h`,
        at: now
      });
      draftRemindersEmitted += 1;
    }
  }

  // 4. Detect missed morning runs after deadline (e.g. 10:20 local member time) on weekdays
  const activeMembers = await storage.memberships.find({ status: 'active' }).toArray();
  let missedRunsDetected = 0;
  for (const m of activeMembers) {
    const localDate = formatDateInZone(now, m.zone);
    const dow = new Intl.DateTimeFormat('en-US', { timeZone: m.zone, weekday: 'short' }).format(now);
    if (dow === 'Sat' || dow === 'Sun') continue;
    const isAway = m.leaveWindows.some(
      (w) => w.mode === 'away' && w.status === 'active' && w.start <= now && now < w.end
    );
    if (isAway) continue;
    if (isBeforeDeadline(now, localDate, deadline, m.zone)) continue;

    const run = await storage.runs.findOne({ orgId: m.orgId, memberId: m._id, day: localDate });
    if (!run) {
      const exists = await storage.events.findOne({
        orgId: m.orgId,
        entityId: `${m._id}:${localDate}`,
        type: 'run.missed_morning'
      });
      if (!exists) {
        await appendEventAndOutbox(storage, undefined, {
          orgId: m.orgId,
          entityType: 'run',
          entityId: `${m._id}:${localDate}`,
          type: 'run.missed_morning',
          actorMemberId: 'system_worker',
          actorRole: 'system',
          source: 'worker',
          summary: `Morning run missing for ${m.name} on ${localDate} after ${deadline} ${m.zone}`,
          at: now
        });
        missedRunsDetected += 1;
      }
    }
  }

  // 5. Mark due outbox events dispatched (simulation/notification-log transport only; no external side effects)
  const pendingOutbox = await storage.outbox
    .find({ status: 'pending', nextAttemptAt: { $lte: now } })
    .limit(100)
    .toArray();
  let outboxProcessed = 0;
  for (const item of pendingOutbox) {
    await storage.outbox.updateOne(
      { _id: item._id, status: 'pending' },
      { $set: { status: 'dispatched', dispatchedAt: now }, $inc: { attempts: 1 } }
    );
    outboxProcessed += 1;
  }

  return {
    ranAt: now.toISOString(),
    agedAttemptsLockedUnknown,
    expiredDrafts,
    draftRemindersEmitted,
    missedRunsDetected,
    outboxProcessed
  };
}
