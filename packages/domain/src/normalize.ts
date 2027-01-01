import type { Stage } from '@ssoc/contracts';
import { DomainError } from './errors.js';

/**
 * Shared consumer/webmail/marketplace domains that must NEVER collapse unrelated companies/users.
 */
const SHARED_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'live.com',
  'aol.com',
  'upwork.com',
  'freelancer.com',
  'peopleperhour.com',
  'fiverr.com',
  'linkedin.com',
  'github.com'
]);

export function normalizeDomain(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  let value = raw.trim().toLowerCase();
  if (!value) return undefined;
  // Strip protocol / path if URL-like
  if (value.includes('://')) {
    try {
      value = new URL(value).hostname.toLowerCase();
    } catch {
      return undefined;
    }
  } else {
    value = value.split('/')[0].split('?')[0].split('#')[0];
  }
  value = value.replace(/^www\./, '').replace(/\.+$/, '');
  if (!value) return undefined;
  return value;
}

export function isSharedDomain(domain: string): boolean {
  const norm = normalizeDomain(domain);
  if (!norm) return true;
  if (SHARED_DOMAINS.has(norm)) return true;
  for (const shared of SHARED_DOMAINS) {
    if (norm.endsWith(`.${shared}`)) return true;
  }
  return false;
}

export function normalizeCompanyName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    throw new DomainError('INVALID_INPUT', `Invalid email address: ${email}`);
  }
  return trimmed;
}

export function normalizeSlug(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) {
    throw new DomainError('INVALID_INPUT', 'Organization slug cannot be empty');
  }
  return slug;
}

export type CollisionState = 'clear' | 'owned' | 'restricted' | 'ambiguous';

export interface CompanyCandidate {
  id: string;
  canonicalDomain?: string;
  aliases: string[];
  normalizedName: string;
  ownerMemberId: string;
}

/**
 * Evaluates company collision strictly by canonical domain and known aliases.
 * Never collapses unrelated marketplace users or webmail domains.
 * Ambiguous match goes to resolution without new outreach.
 */
export function evaluateCompanyCollision(params: {
  domain?: string;
  companyName: string;
  existing: readonly CompanyCandidate[];
  actorMemberId: string;
  canViewAll: boolean;
}): { state: CollisionState; matchedCompanyId?: string } {
  const normDomain = normalizeDomain(params.domain);
  const normName = normalizeCompanyName(params.companyName);
  const shared = normDomain ? isSharedDomain(normDomain) : true;

  const domainMatches = !shared && normDomain
    ? params.existing.filter(
        (c) =>
          c.canonicalDomain === normDomain ||
          c.aliases.some((alias) => normalizeDomain(alias) === normDomain)
      )
    : [];

  if (domainMatches.length > 1) {
    return { state: 'ambiguous' };
  }
  if (domainMatches.length === 1) {
    const match = domainMatches[0];
    if (match.ownerMemberId === params.actorMemberId || params.canViewAll) {
      return { state: 'owned', matchedCompanyId: match.id };
    }
    return { state: 'restricted', matchedCompanyId: match.id };
  }

  // Exact normalized name check when no unique domain match exists
  const nameMatches = params.existing.filter((c) => c.normalizedName === normName);
  if (nameMatches.length === 0) {
    return { state: 'clear' };
  }
  // If multiple or domain differs on shared/unverified domain, treat as ambiguous
  return { state: 'ambiguous' };
}

export const TERMINAL_STAGES: ReadonlySet<Stage> = new Set([
  'handed_over',
  'lost',
  'disqualified',
  'suppressed'
]);

export const ACTIVE_PIPELINE_STAGES: ReadonlySet<Stage> = new Set([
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
]);

/**
 * Deterministic structural gate check for qualification.
 * ZERO keyword lists, ZERO regex scoring, ZERO marketplace defaults, ZERO title rejection.
 * Applies only to explicit structured facts submitted by the contextual host agent.
 */
export function evaluateQualificationGate(input: {
  engagement: 'employee' | 'project' | 'agency' | 'partner' | 'rfp' | 'prospect' | 'unknown';
  eligibility: 'yes' | 'no' | 'unknown';
  geography: 'yes' | 'no' | 'unknown';
  intent: 'explicit' | 'inferred' | 'unknown';
  ethics: 'pass' | 'review' | 'exclude';
  decision: 'qualify' | 'hold' | 'reject';
  evidenceIds: readonly string[];
  suppressed: boolean;
  hasCapacity: boolean;
  maxProjectHours?: number;
  hours?: number;
}): { result: 'qualified' | 'hold' | 'disqualified'; reason?: string } {
  if (input.suppressed) {
    throw new DomainError('SUPPRESSED', 'Target is suppressed; cannot qualify for outreach');
  }
  if (input.evidenceIds.length === 0) {
    throw new DomainError('EVIDENCE_REQUIRED', 'At least one evidence ID belonging to this deal is required');
  }

  // Server applies deterministic structured exclusions before priority.
  if (input.ethics === 'exclude' || input.eligibility === 'no' || input.geography === 'no') {
    if (input.decision === 'qualify') {
      return {
        result: 'disqualified',
        reason: 'Structured exclusion gate failed (ethics, eligibility, or geography)'
      };
    }
    return { result: 'disqualified' };
  }

  if (input.decision === 'reject') {
    return { result: 'disqualified' };
  }

  // Unresolved material facts route to hold.
  if (
    input.ethics === 'review' ||
    input.eligibility === 'unknown' ||
    input.geography === 'unknown' ||
    input.intent === 'unknown' ||
    input.engagement === 'unknown'
  ) {
    if (input.decision === 'qualify') {
      return {
        result: 'hold',
        reason: 'Unresolved material fact requires hold until authoritative evidence arrives'
      };
    }
    return { result: 'hold' };
  }

  if (input.decision === 'hold') {
    return { result: 'hold' };
  }

  // Capacity guardrail (e.g. hold a 40-hour opportunity if delivery capacity is missing)
  if (!input.hasCapacity || (input.maxProjectHours && input.hours && input.hours > input.maxProjectHours)) {
    return {
      result: 'hold',
      reason: 'Delivery capacity constraint exceeded; held until capacity is confirmed'
    };
  }

  return { result: 'qualified' };
}

/**
 * Check allowed stage transitions. Suppression always wins.
 */
export function assertStageTransition(from: Stage, to: Stage): void {
  if (to === 'suppressed') return;
  if (from === 'suppressed') {
    throw new DomainError('SUPPRESSED', 'Suppressed opportunities cannot transition out of suppression');
  }
  if (from === to) return;

  const allowed: Record<Stage, readonly Stage[]> = {
    discovered: ['researched', 'hold', 'disqualified', 'lost', 'engaged', 'discovery_meeting'],
    researched: ['qualified', 'hold', 'disqualified', 'lost', 'dormant'],
    qualified: ['outreach_prepared', 'proposal_sent', 'discovery_meeting', 'hold', 'disqualified', 'lost', 'dormant', 'engaged'],
    outreach_prepared: ['contacted', 'proposal_sent', 'engaged', 'hold', 'disqualified', 'lost', 'dormant'],
    contacted: ['engaged', 'discovery_meeting', 'proposal_sent', 'hold', 'lost', 'dormant'],
    engaged: ['discovery_meeting', 'proposal_sent', 'negotiation', 'payment_pending', 'hold', 'lost', 'dormant'],
    discovery_meeting: ['engaged', 'proposal_sent', 'negotiation', 'payment_pending', 'hold', 'lost', 'dormant'],
    proposal_sent: ['negotiation', 'payment_pending', 'won', 'hold', 'lost', 'dormant', 'engaged'],
    negotiation: ['proposal_sent', 'payment_pending', 'won', 'hold', 'lost', 'dormant', 'engaged'],
    payment_pending: ['won', 'negotiation', 'hold', 'lost', 'dormant'],
    won: ['handed_over'],
    handed_over: [],
    hold: ['researched', 'qualified', 'outreach_prepared', 'engaged', 'disqualified', 'lost', 'dormant'],
    dormant: ['researched', 'qualified', 'engaged', 'hold', 'lost', 'disqualified'],
    lost: ['researched', 'engaged'],
    disqualified: ['researched'],
    suppressed: []
  };

  if (!allowed[from]?.includes(to)) {
    throw new DomainError('INVALID_TRANSITION', `Invalid stage transition from ${from} to ${to}`);
  }
}
