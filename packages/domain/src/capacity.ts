export interface CapacityInput {
  dailyMinutes: number;
  maxActiveDeals: number;
  maxNewDecisions: number;
  maxOutboundReviews: number;
  activeDeals: number;
  meetingMinutes: number;
  replyMinutes: number;
  followupMinutes: number;
  proposalMinutes: number;
  bufferMinutes?: number;
  outboundReviewsUsed: number;
  overdueHighPriorityCount: number;
  inboxStale: boolean;
  onLeave: boolean;
}

export interface CapacityPlan {
  minutes: number;
  active: number;
  admit: number;
  reviews: number;
  blocked: boolean;
  reason?: string;
}

/**
 * Deterministic capacity budget calculation per 03-RUNBOOK.md.
 * remaining = max(0, minutes - meetings - replies - followups - proposals - buffer)
 * admit = min(maxNewDecisions, freeActiveSlots, remainingOutboundReviews, floor(remaining / 8))
 * Freeze admission when on leave, overdue high-priority work blocks safe new action, or inbox stale.
 */
export function calculateCapacity(input: CapacityInput): CapacityPlan {
  const committed =
    input.meetingMinutes +
    input.replyMinutes +
    input.followupMinutes +
    input.proposalMinutes +
    (input.bufferMinutes ?? 0);
  const remainingMinutes = Math.max(0, input.dailyMinutes - committed);
  const freeActiveSlots = Math.max(0, input.maxActiveDeals - input.activeDeals);
  const remainingReviews = Math.max(0, input.maxOutboundReviews - input.outboundReviewsUsed);

  if (input.onLeave) {
    return {
      minutes: 0,
      active: input.activeDeals,
      admit: 0,
      reviews: 0,
      blocked: true,
      reason: 'Member is on leave; intake paused'
    };
  }
  if (input.inboxStale) {
    return {
      minutes: remainingMinutes,
      active: input.activeDeals,
      admit: 0,
      reviews: remainingReviews,
      blocked: true,
      reason: 'Inbox sync is stale; resolve before admitting new work'
    };
  }
  if (input.overdueHighPriorityCount > 0) {
    return {
      minutes: remainingMinutes,
      active: input.activeDeals,
      admit: 0,
      reviews: remainingReviews,
      blocked: true,
      reason: `${input.overdueHighPriorityCount} overdue high-priority commitment(s) freeze new intake`
    };
  }

  const admit = Math.min(
    input.maxNewDecisions,
    freeActiveSlots,
    remainingReviews,
    Math.floor(remainingMinutes / 8)
  );

  return {
    minutes: remainingMinutes,
    active: input.activeDeals,
    admit: Math.max(0, admit),
    reviews: remainingReviews,
    blocked: false
  };
}
