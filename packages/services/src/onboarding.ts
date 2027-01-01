import type { OrganizationDoc } from '@ssoc/storage';

export const ALLOWED_CONFIG_PROPOSAL_KEYS = [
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

export type AllowedConfigProposalKey = (typeof ALLOWED_CONFIG_PROPOSAL_KEYS)[number];

const ALLOWED_KEY_SET: ReadonlySet<string> = new Set(ALLOWED_CONFIG_PROPOSAL_KEYS);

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
  pendingConfigProposals: number;
  pendingCampaignPlans: number;
  runs: number;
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
}

const DEFAULT_PROFILE_MARKER = 'configure actual offers, exclusions, and proof library before outreach';

export function isOrgProfileConfigured(org: OrganizationDoc): boolean {
  const hasRealPositioning = Boolean(org.positioning && org.positioning.trim().length >= 12);
  const hasRealProfile =
    Boolean(org.profile && org.profile.trim().length >= 20) &&
    !org.profile.toLowerCase().includes(DEFAULT_PROFILE_MARKER);
  const hasServices = Boolean(org.services && org.services.length > 0);
  return hasServices || hasRealPositioning || hasRealProfile;
}

export function computeOnboardingReadiness(
  org: OrganizationDoc,
  counts: OnboardingCounts
): OnboardingReadiness {
  const profileConfigured = isOrgProfileConfigured(org);
  const hasExclusions = org.prohibitedIndustries.length > 0;
  const hasTerritories = org.allowedTerritories.length > 0;
  const hasServices = Boolean(org.services && org.services.length > 0);
  const hasIcps = Boolean(org.icps && org.icps.length > 0);
  const hasProof = org.proofLibrary.length > 0;

  const missing: string[] = [];
  if (!profileConfigured) missing.push('organization_profile');
  if (!hasServices) missing.push('services_and_offers');
  if (!hasIcps) missing.push('ideal_customer_profiles');
  if (!hasTerritories) missing.push('target_markets');
  if (!hasExclusions) missing.push('industry_exclusions');
  if (!hasProof) missing.push('proof_library');
  if (counts.studies === 0) missing.push('market_study');
  if (counts.activeCampaigns === 0) missing.push('active_campaign');

  const blockers: string[] = [];
  if (!profileConfigured) blockers.push('Organization profile and offers are not established yet.');
  if (counts.activeCampaigns === 0) blockers.push('No owner-approved active campaign exists for discovery.');
  if (!org.simulationMode && org.permittedChannels.filter((c) => c !== 'test' && c !== 'manual').length === 0) {
    blockers.push('Live mode has no permitted external channel configured.');
  }

  const recommendedSteps: string[] = [];
  if (counts.connectedAgents === 0) {
    recommendedSteps.push('Connect your AI assistant in Settings -> Connected Agents.');
  }
  if (!profileConfigured) {
    recommendedSteps.push('Research the organization website and propose positioning, services, ICPs, markets, exclusions, and proof via ssoc_config_propose (or edit Settings manually).');
  } else if (counts.pendingConfigProposals > 0) {
    recommendedSteps.push(`Review ${counts.pendingConfigProposals} pending configuration proposal(s) in Settings -> Organization.`);
  }
  if (counts.studies === 0) {
    recommendedSteps.push('Run an international market study via ssoc_study (not restricted to Pakistan or UAE).');
  }
  if (counts.pendingCampaignPlans > 0) {
    recommendedSteps.push(`Review ${counts.pendingCampaignPlans} proposed campaign plan(s) on Research.`);
  } else if (counts.activeCampaigns === 0) {
    recommendedSteps.push('Propose your first campaign via ssoc_campaign_plan (with full reasoning) or create one on Research.');
  }
  if (profileConfigured && counts.activeCampaigns > 0 && counts.runs === 0) {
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
      label: 'Establish your organization profile',
      done: profileConfigured,
      detail: profileConfigured
        ? `${org.services?.length ?? 0} offer(s) · ${org.prohibitedIndustries.length} exclusion(s)`
        : counts.pendingConfigProposals > 0
          ? `${counts.pendingConfigProposals} AI proposal(s) awaiting review`
          : 'Configure via AI assistant or Settings'
    },
    {
      id: 'market_research',
      label: 'Review recommended markets',
      done: counts.studies > 0,
      detail: counts.studies > 0
        ? `${counts.studies} dated market study(ies) recorded`
        : 'Research international markets before launching campaigns'
    },
    {
      id: 'approve_campaign',
      label: 'Approve your first campaign',
      done: counts.activeCampaigns > 0,
      detail: counts.activeCampaigns > 0
        ? `${counts.activeCampaigns} active campaign(s)`
        : counts.pendingCampaignPlans > 0
          ? `${counts.pendingCampaignPlans} proposed plan(s) awaiting approval`
          : 'Activate an AI-proposed or manual campaign'
    },
    {
      id: 'start_day',
      label: 'Start your sales day',
      done: counts.runs > 0,
      detail: counts.runs > 0
        ? `${counts.runs} daily run(s) recorded`
        : 'Run "Start my sales day" once profile and campaign are ready'
    }
  ];

  const complete = profileConfigured && counts.activeCampaigns > 0;
  const anyDone = steps.some((s) => s.done);
  return {
    complete,
    status: complete ? 'ready' : anyDone ? 'in_progress' : 'needs_setup',
    missing,
    blockers,
    recommendedSteps,
    pendingConfigProposals: counts.pendingConfigProposals,
    pendingCampaignPlans: counts.pendingCampaignPlans,
    steps
  };
}
