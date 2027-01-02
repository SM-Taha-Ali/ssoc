import type { BusinessContextDetails, EpistemicStatus, FieldMetaEntry, OrganizationDoc } from '@ssoc/storage';

export const TOP_LEVEL_ORG_CONFIG_KEYS = [
  'website',
  'positioning',
  'profile',
  'services',
  'allowedSectors',
  'icps',
  'allowedTerritories',
  'pricingNotes',
  'prohibitedIndustries',
  'proofLibrary',
  'rules',
  'maxProjectHours',
  'dailyCapacityMinutes',
  'maxActiveDeals',
  'maxNewDecisions',
  'maxOutboundReviews',
  'permittedChannels'
] as const;

export const BUSINESS_CONTEXT_DETAIL_KEYS = [
  'executiveSummary',
  'objectives',
  'coreCapabilities',
  'differentiation',
  'deliveryConstraints',
  'riskAppetite',
  'salesPreferences',
  'strategicPriorities',
  'explicitlyNoExclusions',
  'explicitlyNoProof',
  'fieldMeta',
  'draftNotes'
] as const;

export const ALLOWED_CONFIG_PROPOSAL_KEYS = [
  ...TOP_LEVEL_ORG_CONFIG_KEYS,
  ...BUSINESS_CONTEXT_DETAIL_KEYS
] as const;

export type AllowedConfigProposalKey = (typeof ALLOWED_CONFIG_PROPOSAL_KEYS)[number];

const ALLOWED_KEY_SET: ReadonlySet<string> = new Set(ALLOWED_CONFIG_PROPOSAL_KEYS);
const DETAIL_KEY_SET: ReadonlySet<string> = new Set(BUSINESS_CONTEXT_DETAIL_KEYS);

export function assertAllowedProposalKeys(changes: Record<string, unknown>): AllowedConfigProposalKey[] {
  const keys = Object.keys(changes);
  if (keys.length === 0) {
    throw new Error('Proposal must include at least one configuration field');
  }
  const forbidden = keys.filter((k) => !ALLOWED_KEY_SET.has(k));
  if (forbidden.length > 0) {
    throw new Error(
      `Disallowed configuration field(s): ${forbidden.join(', ')}. AI cannot change simulationMode, permissions, or approval rules.`
    );
  }
  return keys as AllowedConfigProposalKey[];
}

export interface OnboardingCounts {
  connectedAgents: number;
  studies: number;
  activeCampaigns: number;
  totalCampaigns?: number;
  pendingConfigProposals: number;
  pendingCampaignPlans: number;
  runs: number;
  learnings?: number;
  activeRunToday?: boolean;
}

export interface IndependentReadiness {
  businessContext: 'not_started' | 'draft' | 'pending_review' | 'approved';
  assistantConnectivity: 'disconnected' | 'connected';
  marketResearch: 'none' | 'recorded';
  campaignReadiness: 'missing' | 'pending_review' | 'active' | 'ended';
  prospectDiscovery: 'blocked_context' | 'needs_campaign' | 'ready';
  liveOutreach: 'simulation' | 'blocked_channel' | 'ready';
  dailyOperations: 'idle' | 'ready' | 'active_run';
  // Separated production execution readiness gates (item 7)
  researchReadiness: 'blocked_context' | 'ready';
  internalExecutionReadiness: 'ready';
  commercialDispatchReadiness: 'simulation' | 'blocked_channel' | 'ready_approval_required';
  financialReadiness: 'planned' | 'pending' | 'configured' | 'verified' | 'operational';
}

export interface OnboardingStep {
  id: 'connect_agent' | 'org_profile' | 'market_research' | 'approve_campaign' | 'start_day';
  label: string;
  done: boolean;
  detail: string;
}

export interface OnboardingReadiness {
  complete: boolean;
  status: 'needs_setup' | 'in_progress' | 'ready';
  missing: string[];
  blockers: string[];
  recommendedSteps: string[];
  pendingConfigProposals: number;
  pendingCampaignPlans: number;
  steps: OnboardingStep[];
  readiness: IndependentReadiness;
}

const DEFAULT_PROFILE_MARKER = 'configure actual offers, exclusions, and proof library before outreach';

export function isOrgProfileConfigured(org: OrganizationDoc): boolean {
  if (org.businessContextStatus === 'approved') return true;
  const bc = org.businessContext;
  const hasSummary = Boolean(bc?.executiveSummary && bc.executiveSummary.trim().length >= 12);
  const hasRealPositioning = Boolean(org.positioning && org.positioning.trim().length >= 12);
  const hasRealProfile =
    Boolean(org.profile && org.profile.trim().length >= 20) &&
    !org.profile.toLowerCase().includes(DEFAULT_PROFILE_MARKER);
  const hasServices = Boolean(org.services && org.services.length > 0);
  const hasCaps = Boolean(bc?.coreCapabilities && bc.coreCapabilities.length > 0);
  return hasServices || hasRealPositioning || hasRealProfile || hasSummary || hasCaps;
}

export type BusinessContextLifecycleStatus = 'unconfigured' | 'draft' | 'pending_review' | 'approved';

export function isBusinessContextApproved(org: OrganizationDoc): boolean {
  return org.businessContextStatus === 'approved' || Boolean(org.businessContextApprovedAt);
}

/**
 * Strictly separates profile completeness from explicit owner approval.
 * A previously approved org always stays 'approved' even while revisions await review.
 */
export function getBusinessContextStatus(
  org: OrganizationDoc,
  pendingConfigProposals = 0
): BusinessContextLifecycleStatus {
  if (isBusinessContextApproved(org)) return 'approved';
  if (pendingConfigProposals > 0) return 'pending_review';
  if (
    org.businessContextStatus === 'draft' ||
    Boolean(org.businessContext?.draftNotes) ||
    isOrgProfileConfigured(org)
  ) {
    return 'draft';
  }
  return 'unconfigured';
}

/**
 * Explicit legacy migration policy:
 * - Legacy orgs with onboardingCompletedAt are migrated to 'approved' with audit note.
 * - Legacy orgs with populated fields but NO onboardingCompletedAt stay 'draft' (never auto-approved).
 * - Empty legacy orgs remain 'unconfigured'.
 */
export function planLegacyBusinessContextMigration(org: OrganizationDoc): {
  status: BusinessContextLifecycleStatus;
  shouldApprove: boolean;
  reason: string;
} {
  if (isBusinessContextApproved(org)) {
    return { status: 'approved', shouldApprove: false, reason: 'already_approved' };
  }
  if (org.onboardingCompletedAt) {
    return { status: 'approved', shouldApprove: true, reason: 'migrated_from_onboardingCompletedAt' };
  }
  if (isOrgProfileConfigured(org) || org.businessContext?.draftNotes) {
    return { status: 'draft', shouldApprove: false, reason: 'populated_without_explicit_approval' };
  }
  return { status: 'unconfigured', shouldApprove: false, reason: 'empty_legacy_org' };
}

export function computeBusinessContextMissing(org: OrganizationDoc): string[] {
  const bc = org.businessContext ?? {};
  const missing: string[] = [];
  if (!isOrgProfileConfigured(org)) missing.push('identity_and_positioning');
  if (!org.services || org.services.length === 0) missing.push('services_and_offers');
  if (!bc.objectives || bc.objectives.length === 0) missing.push('business_objectives');
  if (!bc.coreCapabilities || bc.coreCapabilities.length === 0) missing.push('core_capabilities');
  if (!org.icps || org.icps.length === 0) missing.push('ideal_customer_profiles');
  if (!org.allowedTerritories || org.allowedTerritories.length === 0) missing.push('geographic_preferences');
  if ((!org.prohibitedIndustries || org.prohibitedIndustries.length === 0) && !bc.explicitlyNoExclusions) {
    missing.push('ethical_and_industry_exclusions');
  }
  if ((!org.proofLibrary || org.proofLibrary.length === 0) && !bc.explicitlyNoProof) {
    missing.push('credibility_and_proof');
  }
  return missing;
}

export function computeOnboardingReadiness(
  org: OrganizationDoc,
  counts: OnboardingCounts
): OnboardingReadiness {
  const ctxStatus = getBusinessContextStatus(org, counts.pendingConfigProposals);
  const profileConfigured = ctxStatus === 'approved';
  const totalCampaigns = counts.totalCampaigns ?? counts.activeCampaigns;

  const businessContextState: IndependentReadiness['businessContext'] =
    ctxStatus === 'approved'
      ? 'approved'
      : ctxStatus === 'pending_review'
        ? 'pending_review'
        : ctxStatus === 'draft'
          ? 'draft'
          : 'not_started';

  const campaignReadiness: IndependentReadiness['campaignReadiness'] =
    counts.activeCampaigns > 0
      ? 'active'
      : counts.pendingCampaignPlans > 0
        ? 'pending_review'
        : totalCampaigns > 0
          ? 'ended'
          : 'missing';

  const prospectDiscovery: IndependentReadiness['prospectDiscovery'] =
    businessContextState !== 'approved'
      ? 'blocked_context'
      : campaignReadiness !== 'active'
        ? 'needs_campaign'
        : 'ready';

  const hasLiveChannel = org.permittedChannels.some((c) => c !== 'test' && c !== 'manual');
  const liveOutreach: IndependentReadiness['liveOutreach'] =
    org.simulationMode ? 'simulation' : hasLiveChannel ? 'ready' : 'blocked_channel';

  const dailyOperations: IndependentReadiness['dailyOperations'] =
    counts.activeRunToday
      ? 'active_run'
      : businessContextState === 'approved'
        ? 'ready'
        : 'idle';

  const readiness: IndependentReadiness = {
    businessContext: businessContextState,
    assistantConnectivity: counts.connectedAgents > 0 ? 'connected' : 'disconnected',
    marketResearch: counts.studies > 0 ? 'recorded' : 'none',
    campaignReadiness,
    prospectDiscovery,
    liveOutreach,
    dailyOperations,
    researchReadiness: businessContextState === 'approved' ? 'ready' : 'blocked_context',
    internalExecutionReadiness: 'ready',
    commercialDispatchReadiness: org.simulationMode
      ? 'simulation'
      : hasLiveChannel
        ? 'ready_approval_required'
        : 'blocked_channel',
    financialReadiness: org.legalIdentity?.financialStatus ?? 'planned'
  };

  const missing = computeBusinessContextMissing(org);
  if (counts.studies === 0) missing.push('market_study');
  if (counts.activeCampaigns === 0) missing.push('active_campaign');

  const blockers: string[] = [];
  if (businessContextState !== 'approved') {
    blockers.push('Business context is not approved yet.');
  }
  if (campaignReadiness === 'missing') {
    blockers.push('No active campaign exists yet — AI can propose one using your approved Business Context.');
  } else if (campaignReadiness === 'ended') {
    blockers.push('All previous campaigns are paused or completed — approve a new campaign to resume discovery.');
  }
  if (liveOutreach === 'blocked_channel') {
    blockers.push('Live mode has no permitted external channel configured.');
  }

  const recommendedSteps: string[] = [];
  if (counts.connectedAgents === 0) {
    recommendedSteps.push('Connect your AI assistant in Settings -> Connected Agents.');
  }
  if (businessContextState !== 'approved') {
    recommendedSteps.push(
      businessContextState === 'draft'
        ? 'Resume your conversational Business Context draft via ssoc_business_context and submit for owner approval.'
        : 'Investigate the organization website and run a short adaptive interview before proposing Business Context via ssoc_config_propose.'
    );
  } else if (counts.pendingConfigProposals > 0) {
    recommendedSteps.push(`Review ${counts.pendingConfigProposals} pending Business Context proposal(s).`);
  }
  if (businessContextState === 'approved' && campaignReadiness !== 'active') {
    recommendedSteps.push(
      campaignReadiness === 'pending_review'
        ? `Review ${counts.pendingCampaignPlans} proposed campaign plan(s) on Research.`
        : 'Use the approved Business Context and current market evidence to propose a new campaign via ssoc_campaign_plan (do NOT restart business onboarding).'
    );
  }
  if (businessContextState === 'approved' && campaignReadiness === 'active' && counts.runs === 0) {
    recommendedSteps.push('Say "Start my sales day" in your connected AI assistant.');
  }

  const steps: OnboardingStep[] = [
    {
      id: 'connect_agent',
      label: 'Connect your AI assistant',
      done: counts.connectedAgents > 0,
      detail: counts.connectedAgents > 0
        ? `${counts.connectedAgents} authorized agent connection(s)`
        : 'Install SSOC in ChatGPT, Claude, Claude Code, or Antigravity'
    },
    {
      id: 'org_profile',
      label: 'Establish Business Context',
      done: profileConfigured,
      detail: profileConfigured
        ? `Approved v${org.businessContextVersion ?? 1} · ${org.services?.length ?? 0} offer(s)`
        : businessContextState === 'pending_review'
          ? `${counts.pendingConfigProposals} proposal(s) awaiting approval`
          : businessContextState === 'draft'
            ? 'Draft in progress — explicit owner approval required'
            : 'Complete via conversational onboarding or Business Context page'
    },
    {
      id: 'market_research',
      label: 'Review recommended markets',
      done: counts.studies > 0,
      detail: counts.studies > 0
        ? `${counts.studies} dated market study(ies) recorded`
        : 'AI researches target markets using your Business Context'
    },
    {
      id: 'approve_campaign',
      label: 'Approve a campaign',
      done: counts.activeCampaigns > 0,
      detail: counts.activeCampaigns > 0
        ? `${counts.activeCampaigns} active campaign(s)`
        : campaignReadiness === 'ended'
          ? 'Previous campaigns ended — Business Context stays approved'
          : counts.pendingCampaignPlans > 0
            ? `${counts.pendingCampaignPlans} proposed plan(s) awaiting approval`
            : 'Ready for AI-proposed or manual campaign'
    },
    {
      id: 'start_day',
      label: 'Run daily operations',
      done: counts.runs > 0,
      detail: counts.runs > 0
        ? `${counts.runs} daily run(s) recorded`
        : 'Say "Start my sales day" from any connected assistant'
    }
  ];

  // Critical fix: Business onboarding completion is independent of active campaigns!
  const complete = profileConfigured;
  const anyDone = steps.some((s) => s.done);
  return {
    complete,
    status: complete ? 'ready' : anyDone ? 'in_progress' : 'needs_setup',
    missing,
    blockers,
    recommendedSteps,
    pendingConfigProposals: counts.pendingConfigProposals,
    pendingCampaignPlans: counts.pendingCampaignPlans,
    steps,
    readiness
  };
}

export const BUSINESS_SECTION_NAMES = [
  'identity',
  'objectives',
  'capabilities',
  'offers',
  'differentiation',
  'icps',
  'geography',
  'pricing',
  'delivery',
  'proof',
  'exclusions',
  'sales',
  'priorities',
  'capacity'
] as const;

export function buildBusinessContextSummary(org: OrganizationDoc, learningsCount = 0, pendingConfigProposals = 0) {
  const bc = org.businessContext ?? {};
  const status = getBusinessContextStatus(org, pendingConfigProposals);
  const summary =
    bc.executiveSummary?.trim() ||
    org.positioning?.trim() ||
    (isOrgProfileConfigured(org) ? org.profile.slice(0, 320) : 'Business context not yet established.');
  const constraints: string[] = [];
  if (org.simulationMode) constraints.push('Simulation mode active — no external sending.');
  if (bc.explicitlyNoExclusions) constraints.push('Owner explicitly confirmed no industry exclusions.');
  else if (org.prohibitedIndustries.length > 0) constraints.push(`Excluded industries: ${org.prohibitedIndustries.join(', ')}`);
  if (bc.explicitlyNoProof) constraints.push('Owner explicitly confirmed no historical client proof yet.');
  if (org.allowedTerritories.length > 0) constraints.push(`Territories: ${org.allowedTerritories.join(', ')}`);
  if (bc.deliveryConstraints) constraints.push(`Delivery constraint: ${bc.deliveryConstraints.slice(0, 180)}`);
  constraints.push(`Max project hours: ${org.maxProjectHours}`);

  return {
    version: org.businessContextVersion ?? (status === 'approved' ? 1 : 0),
    status,
    summary,
    ...(org.businessContextUpdatedAt ? { updatedAt: org.businessContextUpdatedAt.toISOString() } : {}),
    sectionsAvailable: [...BUSINESS_SECTION_NAMES],
    constraints,
    hasDraft: Boolean(bc.draftNotes && (Object.keys(bc.draftNotes.answered ?? {}).length > 0 || bc.draftNotes.openQuestions?.length > 0)),
    learningsCount
  };
}

export function extractBusinessContextSections(
  org: OrganizationDoc,
  requested?: string[]
): Record<string, unknown> {
  const bc = org.businessContext ?? {};
  const all: Record<string, unknown> = {
    identity: {
      name: org.name,
      website: org.website,
      domain: org.domain,
      timezone: org.timezone,
      executiveSummary: bc.executiveSummary,
      positioning: org.positioning,
      profile: org.profile
    },
    objectives: { objectives: bc.objectives ?? [] },
    capabilities: { coreCapabilities: bc.coreCapabilities ?? [] },
    offers: { services: org.services ?? [] },
    differentiation: { differentiation: bc.differentiation },
    icps: { allowedSectors: org.allowedSectors ?? [], icps: org.icps ?? [] },
    geography: { allowedTerritories: org.allowedTerritories ?? [] },
    pricing: { pricingNotes: org.pricingNotes },
    delivery: { deliveryConstraints: bc.deliveryConstraints, maxProjectHours: org.maxProjectHours },
    proof: { proofLibrary: org.proofLibrary ?? [], explicitlyNoProof: Boolean(bc.explicitlyNoProof) },
    exclusions: { prohibitedIndustries: org.prohibitedIndustries ?? [], explicitlyNoExclusions: Boolean(bc.explicitlyNoExclusions) },
    sales: { riskAppetite: bc.riskAppetite, salesPreferences: bc.salesPreferences, permittedChannels: org.permittedChannels, rules: org.rules },
    priorities: { strategicPriorities: bc.strategicPriorities ?? [] },
    capacity: {
      dailyCapacityMinutes: org.dailyCapacityMinutes,
      maxActiveDeals: org.maxActiveDeals,
      maxNewDecisions: org.maxNewDecisions,
      maxOutboundReviews: org.maxOutboundReviews,
      maxProjectHours: org.maxProjectHours
    }
  };
  if (!requested || requested.length === 0) return all;
  const out: Record<string, unknown> = {};
  for (const key of requested) {
    if (key in all) out[key] = all[key];
  }
  return out;
}

/**
 * Splits a flat config patch into top-level OrganizationDoc fields vs nested businessContext fields,
 * tagging fieldMeta status cleanly without duplicating data.
 */
export function buildBusinessContextPatch(
  org: OrganizationDoc,
  input: Record<string, unknown>,
  defaultMetaStatus: EpistemicStatus,
  nowIso: string,
  author?: { memberId: string; name: string; provenance?: string }
): { mongoSet: Record<string, unknown>; changedSections: string[] } {
  const existingBc: BusinessContextDetails = { ...(org.businessContext ?? {}) };
  const existingMeta: Record<string, FieldMetaEntry> = { ...(existingBc.fieldMeta ?? {}) };
  const mongoSet: Record<string, unknown> = {};
  const changedSections: string[] = [];

  for (const [k, v] of Object.entries(input)) {
    if (k === 'fieldMeta' && v && typeof v === 'object') {
      for (const [fk, fv] of Object.entries(v as Record<string, FieldMetaEntry>)) {
        existingMeta[fk] = { ...fv, updatedAt: fv.updatedAt ?? nowIso };
      }
      continue;
    }
    if (k === 'draftNotes' && v && typeof v === 'object') {
      const dn = v as { answered: Record<string, string>; openQuestions: string[] };
      existingBc.draftNotes = { answered: dn.answered ?? {}, openQuestions: dn.openQuestions ?? [], updatedAt: nowIso };
      changedSections.push('draftNotes');
      continue;
    }
    if (DETAIL_KEY_SET.has(k)) {
      (existingBc as Record<string, unknown>)[k] = v;
      changedSections.push(k);
    } else if (ALLOWED_KEY_SET.has(k)) {
      mongoSet[k] = v;
      changedSections.push(k);
    }
    if (k !== 'fieldMeta' && k !== 'draftNotes') {
      const incomingMeta = input.fieldMeta as Record<string, FieldMetaEntry> | undefined;
      const baseMeta: FieldMetaEntry = incomingMeta?.[k]
        ? { ...incomingMeta[k], updatedAt: nowIso }
        : { status: defaultMetaStatus, updatedAt: nowIso };
      if (author) {
        baseMeta.authorMemberId = author.memberId;
        baseMeta.authorName = author.name;
        if (author.provenance) baseMeta.provenance = author.provenance;
      }
      existingMeta[k] = baseMeta;
    }
  }

  existingBc.fieldMeta = existingMeta;
  mongoSet.businessContext = existingBc;
  return { mongoSet, changedSections };
}

export function buildContextSnapshot(org: OrganizationDoc): Record<string, unknown> {
  return {
    website: org.website,
    positioning: org.positioning,
    profile: org.profile,
    services: org.services,
    allowedSectors: org.allowedSectors,
    icps: org.icps,
    allowedTerritories: org.allowedTerritories,
    pricingNotes: org.pricingNotes,
    prohibitedIndustries: org.prohibitedIndustries,
    proofLibrary: org.proofLibrary,
    rules: org.rules,
    maxProjectHours: org.maxProjectHours,
    dailyCapacityMinutes: org.dailyCapacityMinutes,
    maxActiveDeals: org.maxActiveDeals,
    maxNewDecisions: org.maxNewDecisions,
    maxOutboundReviews: org.maxOutboundReviews,
    permittedChannels: org.permittedChannels,
    businessContext: org.businessContext
  };
}
