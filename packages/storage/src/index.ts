import { MongoClient, type ClientSession, type Collection, type Db } from 'mongodb';
import type { Money, Role, Stage } from '@ssoc/contracts';
import { computePayloadFingerprint, DomainError } from '@ssoc/domain';

export interface PersonDoc {
  _id: string;
  email: string;
  name: string;
  passwordHash: string;
  emailVerified: boolean;
  adminApproved?: boolean;
  adminApprovedAt?: Date;
  adminApprovedByMemberId?: string;
  mustChangePassword?: boolean;
  passwordChangedAt?: Date;
  verifyTokenDigest?: string;
  verifyExpiresAt?: Date;
  resetTokenDigest?: string;
  resetExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface SenderBindingDoc {
  id: string;
  channel: string;
  address: string;
  label: string;
  verified: boolean;
  verifiedAt?: Date;
  providerAccountRef?: string;
}

export interface ServiceOfferDoc {
  name: string;
  description: string;
  pricingGuidance?: string;
  typicalHours?: number;
  exclusions?: string;
}

export type EpistemicStatus =
  | 'draft_edit'
  | 'owner_confirmed'
  | 'verified_evidence'
  | 'ai_recommended'
  | 'assumption'
  | 'unknown';

export interface FieldMetaEntry {
  status: EpistemicStatus;
  note?: string;
  source?: string;
  provenance?: string;
  authorMemberId?: string;
  authorName?: string;
  updatedAt?: string;
}

export interface BusinessContextDetails {
  executiveSummary?: string;
  objectives?: string[];
  coreCapabilities?: string[];
  differentiation?: string;
  deliveryConstraints?: string;
  riskAppetite?: 'conservative' | 'balanced' | 'growth';
  salesPreferences?: string;
  strategicPriorities?: string[];
  explicitlyNoExclusions?: boolean;
  explicitlyNoProof?: boolean;
  fieldMeta?: Record<string, FieldMetaEntry>;
  draftNotes?: {
    answered: Record<string, string>;
    openQuestions: string[];
    updatedAt: string;
  };
}

export interface BusinessContextVersionDoc {
  _id: string;
  orgId: string;
  version: number;
  status?: 'approved' | 'draft_revision';
  summary: string;
  changedSections: string[];
  snapshot: Record<string, unknown>;
  source: 'web' | 'mcp_proposal';
  proposalId?: string;
  actorMemberId: string;
  createdAt: Date;
}

export interface BusinessContextCommentDoc {
  _id: string;
  orgId: string;
  section?: string;
  authorMemberId: string;
  authorName: string;
  text: string;
  createdAt: Date;
}

export interface PlannedContributorDoc {
  _id: string;
  orgId: string;
  name: string;
  targetEmail?: string;
  proposedRole: string;
  strengths: string[];
  responsibilities: string;
  supervision: 'independent' | 'supervised';
  reviewerEligible: boolean;
  weeklyDeliveryMinutes?: number;
  mappedMemberId?: string;
  mappedAt?: Date;
  createdByMemberId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CommercialLearningDoc {
  _id: string;
  orgId: string;
  campaignId?: string;
  dealId?: string;
  playbookVersion?: string;
  observation: string;
  impact: string;
  evidenceRef?: string;
  status: 'recorded' | 'recommended_update' | 'dismissed';
  createdByMemberId: string;
  createdAt: Date;
}

export type LegalFinancialStatus = 'planned' | 'pending' | 'configured' | 'verified' | 'operational';

export interface PaymentProviderConfigDoc {
  id: 'payoneer_manual' | 'bank_swift' | 'upwork_manual' | 'stripe' | 'safepay';
  label: string;
  status: LegalFinancialStatus;
  accountRef?: string;
  instructions?: string;
  defaultCheckoutUrl?: string;
}

export interface LegalIdentityDoc {
  commercialBrand: string;
  registeredLegalName?: string;
  incorporationJurisdiction?: string;
  companyRegNumber?: string;
  ntn?: string;
  taxRegistrations?: string[];
  registeredAddress?: string;
  operatingAddress?: string;
  website?: string;
  authorizedRepresentatives?: string[];
  defaultCurrency: string;
  supportedCurrencies: string[];
  paymentProviders: PaymentProviderConfigDoc[];
  legalStatus: LegalFinancialStatus;
  financialStatus: LegalFinancialStatus;
  verifiedAt?: Date;
  verifiedByMemberId?: string;
}

export interface TaxRateDoc {
  _id: string;
  orgId: string;
  name: string;
  basisPoints: number; // e.g. 25 = 0.25%, 1000 = 10% (NEVER hardcoded!)
  jurisdiction: string;
  effectiveFrom: string; // YYYY-MM-DD
  effectiveTo?: string;
  reviewedByMemberId?: string;
  active: boolean;
  createdAt: Date;
}

export interface InvoiceLineItem {
  description: string;
  quantity: number;
  unitAmountMinor: number;
  totalMinor: number;
}

export interface InvoicePaymentRecord {
  id: string;
  provider: 'payoneer_manual' | 'bank_swift' | 'upwork_manual' | 'stripe' | 'safepay';
  reference: string;
  grossMinor: number;
  processingFeeMinor: number;
  withholdingMinor: number;
  netReceivedMinor: number;
  fxNote?: string;
  kind: 'payment' | 'refund';
  evidenceRef?: string;
  verifiedByMemberId: string;
  at: Date;
}

export interface InvoiceDoc {
  _id: string;
  orgId: string;
  invoiceNumber: string;
  dealId?: string;
  customerName: string;
  customerBillingAddress?: string;
  customerEmail?: string;
  contractRef?: string;
  milestoneRef?: string;
  currency: string;
  lineItems: InvoiceLineItem[];
  subtotalMinor: number;
  taxRateId?: string;
  taxBasisPoints: number;
  taxMinor: number;
  totalMinor: number;
  paidMinor: number;
  processingFeeMinor: number;
  withholdingMinor: number;
  netReceivedMinor: number;
  balanceMinor: number;
  dueDate: string; // YYYY-MM-DD
  status: 'draft' | 'approved' | 'issued' | 'partially_paid' | 'paid' | 'overdue' | 'void' | 'refunded' | 'disputed';
  paymentProvider: 'payoneer_manual' | 'bank_swift' | 'upwork_manual' | 'stripe' | 'safepay';
  paymentInstructions: string;
  paymentUrl?: string;
  terms?: string;
  legalSnapshot: {
    displayName: string;
    legalStatus: LegalFinancialStatus;
    jurisdiction?: string;
    companyRegNumber?: string;
    ntn?: string;
    registeredAddress?: string;
  };
  payments: InvoicePaymentRecord[];
  approvedByMemberId?: string;
  approvedAt?: Date;
  issuedAt?: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ExpenseDoc {
  _id: string;
  orgId: string;
  dealId?: string;
  category: string;
  description: string;
  amount: Money;
  incurredAt: string; // YYYY-MM-DD
  receiptRef?: string;
  createdByMemberId: string;
  createdAt: Date;
}

export interface EmailDeliveryDoc {
  _id: string;
  orgId?: string;
  kind: string;
  to: string;
  subject?: string;
  provider: string;
  status: 'sent' | 'failed' | 'unconfigured';
  providerMessageId?: string;
  error?: string;
  attemptCount?: number;
  lastRetryAt?: Date;
  retriedFromId?: string;
  at: Date;
}

export interface OrganizationDoc {
  _id: string;
  slug: string;
  name: string;
  domain?: string;
  domainVerified: boolean;
  domainChallenge?: string;
  website?: string;
  positioning?: string;
  services?: ServiceOfferDoc[];
  icps?: string[];
  pricingNotes?: string;
  onboardingCompletedAt?: Date;
  businessContextVersion?: number;
  businessContextStatus?: 'unconfigured' | 'draft' | 'pending_review' | 'approved';
  businessContextApprovedAt?: Date;
  businessContextApprovedByMemberId?: string;
  businessContextMigrationNote?: string;
  businessContextUpdatedAt?: Date;
  businessContext?: BusinessContextDetails;
  legalIdentity?: LegalIdentityDoc;
  timezone: string;
  policyVersion: string;
  rules: string[];
  allowedSectors: string[];
  prohibitedIndustries: string[];
  allowedTerritories: string[];
  maxProjectHours: number;
  dailyCapacityMinutes: number;
  maxActiveDeals: number;
  maxNewDecisions: number;
  maxOutboundReviews: number;
  holidays: string[];
  simulationMode: boolean;
  permittedChannels: string[];
  profile: string;
  proofLibrary: string[];
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface LeaveWindow {
  id: string;
  start: Date;
  end: Date;
  mode: 'away' | 'return';
  coverMemberId?: string;
  status: 'active' | 'returned';
}

export interface CapabilityProfile {
  preferredRole?: string;
  strengths?: string[];
  supervision?: 'independent' | 'supervised';
  reviewerEligible?: boolean;
  languages?: string[];
  meetingHours?: string;
  weeklyDeliveryMinutes?: number;
  availabilityDates?: string;
  confirmedAt?: Date;
  notes?: string;
}

export interface MembershipDoc {
  _id: string;
  orgId: string;
  personId: string;
  email: string;
  name: string;
  role: Role;
  status: 'active' | 'suspended' | 'removed';
  managerMemberId?: string;
  zone: string;
  dailyMinutes: number;
  maxActiveDeals: number;
  maxNewDecisions: number;
  maxOutboundReviews: number;
  leaveWindows: LeaveWindow[];
  delegatedScope: string[];
  senderBindings: SenderBindingDoc[];
  capabilityProfile?: CapabilityProfile;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface InvitationDoc {
  _id: string;
  orgId: string;
  tokenDigest: string;
  email: string;
  role: Role;
  expiresAt: Date;
  revokedAt?: Date;
  acceptedAt?: Date;
  acceptedByPersonId?: string;
  plannedContributorId?: string;
  createdByMemberId: string;
  createdAt: Date;
}

export interface SessionDoc {
  _id: string;
  tokenDigest: string;
  csrfToken: string;
  personId: string;
  activeOrgId?: string;
  expiresAt: Date;
  revokedAt?: Date;
  createdAt: Date;
}

export interface OAuthClientDoc {
  _id: string;
  clientName: string;
  redirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: string;
  createdAt: Date;
}

export interface OAuthCodeDoc {
  _id: string;
  codeDigest: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  resource: string;
  scopes: string[];
  personId: string;
  orgId: string;
  memberId: string;
  expiresAt: Date;
  usedAt?: Date;
  createdAt: Date;
}

export interface OAuthTokenDoc {
  _id: string;
  familyId: string;
  accessTokenDigest: string;
  refreshTokenDigest: string;
  clientId: string;
  resource: string;
  scopes: string[];
  personId: string;
  orgId: string;
  memberId: string;
  dispatchEnabled: boolean;
  lastMcpActivityAt?: Date;
  lastClientVersion?: string;
  lastMcpError?: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  rotatedAt?: Date;
  revokedAt?: Date;
  createdAt: Date;
}

export interface HostCapabilityDoc {
  _id: string;
  orgId: string;
  memberId: string;
  clientId: string;
  hostLabel: string;
  status: 'confirmed' | 'unavailable' | 'needs_manual';
  capabilities: Record<string, string>;
  testedAt: Date;
  proof?: string;
  nextAction?: string;
}

export interface CampaignVersionEntry {
  version: number;
  status: string;
  summary: string;
  changedByMemberId: string;
  at: Date;
  snapshot: Record<string, unknown>;
}

export interface CampaignDoc {
  _id: string;
  orgId: string;
  name: string;
  market: string;
  segment: string;
  route: string;
  buyerRole: string;
  offer: string;
  objective?: string;
  targetBuyers?: string;
  sourceStrategy?: string;
  qualificationReasoning?: string;
  experiments?: string;
  sourcePermissions: string[];
  active: boolean;
  status?: 'draft' | 'pending_review' | 'active' | 'paused' | 'ended' | 'archived';
  hypothesis?: string;
  buyingEvent?: string;
  contraryEvidence?: string;
  constraints?: string;
  ownerMemberId?: string;
  contributors?: string[];
  sampleMetric?: string;
  outcomeMetric?: string;
  reviewDate?: string;
  assumptions?: string;
  replacementReason?: string;
  clonedFromId?: string;
  history?: CampaignVersionEntry[];
  approvedAt?: Date;
  budgetMinutes: number;
  stopRule: string;
  studyId?: string;
  approvedByMemberId?: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface InitiativeDoc {
  _id: string;
  orgId: string;
  title: string;
  description: string;
  ownerMemberId: string;
  contributors?: string[];
  status: 'active' | 'paused' | 'completed' | 'archived';
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export type WorkItemStatus =
  | 'planned'
  | 'ready'
  | 'in_progress'
  | 'waiting'
  | 'in_review'
  | 'completed'
  | 'cancelled';

export interface WorkArtifactDoc {
  version: number;
  label: string;
  locator: string;
  kind: 'link' | 'note' | 'upload';
  uploadedByMemberId: string;
  visibility: 'internal' | 'approved_share';
  createdAt: Date;
}

export interface WorkReviewDoc {
  id: string;
  artifactVersion?: number;
  decision: 'approved' | 'revision_requested' | 'rejected';
  note: string;
  reviewerMemberId: string;
  at: Date;
}

export interface WorkCommentDoc {
  id: string;
  authorMemberId: string;
  text: string;
  at: Date;
}

export interface WorkItemDoc {
  _id: string;
  orgId: string;
  parentType: 'initiative' | 'deal';
  parentId: string;
  title: string;
  deliverable: string;
  whyMatters?: string;
  acceptanceCriteria?: string;
  ownerMemberId?: string;
  proposedOwnerMemberId?: string;
  plannedContributorId?: string;
  contributors: string[];
  reviewerMemberId?: string;
  requesterMemberId: string;
  source: 'web' | 'mcp' | 'system';
  priority: 'urgent' | 'high' | 'normal' | 'low';
  dueAt?: Date;
  recurrence?: 'none' | 'daily' | 'weekly' | 'monthly';
  zone: string;
  estimatedMinutes?: number;
  actualMinutes?: number;
  dependencies: string[];
  blockerReason?: string;
  status: WorkItemStatus;
  reviewRequired: boolean;
  requiresArtifact: boolean;
  artifacts: WorkArtifactDoc[];
  reviews: WorkReviewDoc[];
  comments: WorkCommentDoc[];
  dedupeKey?: string;
  orderIndex: number;
  cancelReason?: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AttributionDoc {
  _id: string;
  orgId: string;
  dealId: string;
  memberId: string;
  role: 'originator' | 'qualifier' | 'booker' | 'holder' | 'proposer' | 'closer' | 'contributor';
  sourcedBy: 'company' | 'member';
  optInAgreement: boolean;
  entitlementNote?: string;
  evidenceRef?: string;
  createdByMemberId: string;
  createdAt: Date;
}

export interface StudyDoc {
  _id: string;
  orgId: string;
  campaignId: string;
  question: string;
  date: string;
  queries: string[];
  sampling: string;
  results: Array<Record<string, unknown>>;
  sources: Array<Record<string, unknown>>;
  contrary: string;
  decision: string;
  revisit: string;
  review: 'pending' | 'recorded';
  recordedByMemberId: string;
  version: number;
  createdAt: Date;
}

export interface CampaignPlanReasoning {
  whyMarket?: string;
  whySegment?: string;
  buyingSignals?: string;
  commercialOpportunity?: string;
  competitiveEnvironment?: string;
  recommendedOffer?: string;
  acquisitionChannels?: string[];
  risksAndAssumptions?: string;
  sources?: string[];
  evaluationCriteria?: string;
}

export interface CampaignPlanDoc {
  _id: string;
  orgId: string;
  market: string;
  segment: string;
  offer: string;
  route: string;
  budgetMinutes: number;
  stopRule: string;
  studyId: string;
  reasoning?: CampaignPlanReasoning;
  status: 'pending_owner_review' | 'activated' | 'rejected';
  proposedByMemberId: string;
  reviewedByMemberId?: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConfigProposalDoc {
  _id: string;
  orgId: string;
  status: 'pending_owner_review' | 'approved' | 'partially_approved' | 'rejected';
  summary: string;
  rationale: string;
  questions: string[];
  sources: Array<{ url: string; title: string; accessed: string; limitation?: string }>;
  changes: Record<string, unknown>;
  appliedKeys?: string[];
  rejectedKeys?: string[];
  reviewNote?: string;
  playbookVersion?: string;
  proposedByMemberId: string;
  reviewedByMemberId?: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CompanyDoc {
  _id: string;
  orgId: string;
  name: string;
  normalizedName: string;
  canonicalDomain?: string;
  aliases: string[];
  ownerMemberId: string;
  suppressed: boolean;
  suppressionReason?: string;
  suppressionAt?: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ContactDoc {
  _id: string;
  orgId: string;
  companyId: string;
  name: string;
  email?: string;
  role?: string;
  source: string;
  preferredChannel?: string;
  consentScope?: string;
  suppressed: boolean;
  suppressionAt?: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface EvidenceDoc {
  _id: string;
  orgId: string;
  dealId?: string;
  kind: string;
  source: string;
  accessed: Date;
  claim: string;
  limitation: string;
  provenance: 'model_reported' | 'human_uploaded' | 'independently_verified';
  objectRef?: string;
  channel?: string;
  providerEvent?: string;
  status?: string;
  playbookVersion?: string;
  actorMemberId: string;
  createdAt: Date;
}

export interface DealDoc {
  _id: string;
  orgId: string;
  companyId: string;
  campaignId: string;
  ownerMemberId: string;
  title: string;
  buyerType: 'buyer' | 'seller' | 'employer' | 'unclear';
  stage: Stage;
  source: string;
  sourceKey: string;
  observedAt: Date;
  dueAt?: Date;
  nextActionText?: string;
  estimatedAmount?: Money;
  hypothesis?: string;
  counterevidence?: string;
  validationQuestion?: string;
  evidenceIds: string[];
  qualification?: {
    engagement: string;
    eligibility: string;
    geography: string;
    intent: string;
    ethics: string;
    hours?: number;
    route: string;
    transaction: string;
    alternative: string;
    reversal: string;
    evidenceIds: string[];
    decision: string;
    result: 'qualified' | 'hold' | 'disqualified';
    reason: string;
    playbookVersion?: string;
    recordedAt: Date;
    actorMemberId: string;
  };
  strategy?: {
    approach: string;
    pain: string;
    offer: string;
    proof: string;
    objection: string;
    next: string;
    targetDate: Date;
    estimate?: Money;
  };
  activeDraftId?: string;
  threadWatermark: number;
  lastInboundAt?: Date;
  lastConfirmedSendAt?: Date;
  dispositionReason?: string;
  revisitAt?: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface TaskDoc {
  _id: string;
  orgId: string;
  dealId: string;
  ownerMemberId: string;
  kind: string;
  dueAt: Date;
  reason: string;
  status: 'open' | 'completed' | 'deferred' | 'cancelled';
  priority: 'high' | 'normal' | 'low';
  estimateMinutes: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AssetDoc {
  _id: string;
  orgId: string;
  dealId: string;
  kind: 'prototype' | 'video' | 'proposal' | 'brief';
  state: 'planned' | 'building' | 'ready' | 'failed';
  title: string;
  locator?: string;
  evidence: string[];
  synthetic: boolean;
  visibility: 'private' | 'approved-share';
  createdByMemberId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface DraftDoc {
  _id: string;
  orgId: string;
  dealId: string;
  purpose: 'first' | 'followup' | 'reply' | 'proposal' | 'calendar' | 'share' | 'handoff' | 'reminder';
  sender: string;
  channel: string;
  destination: string;
  subject?: string;
  body: string;
  assets: Array<{ id: string; version: number }>;
  previousId?: string;
  termsId?: string;
  playbookVersion?: string;
  digest: string;
  threadWatermark: number;
  gate: {
    mode: 'host' | 'manual' | 'blocked';
    reason: string;
    checked: Date;
  };
  reviewState: 'pending' | 'approved' | 'rejected' | 'expired' | 'invalidated' | 'used';
  grantExpiresAt?: Date;
  reviewedByMemberId?: string;
  reviewedAt?: Date;
  createdByMemberId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AttemptDoc {
  _id: string;
  orgId: string;
  dealId: string;
  draftId: string;
  draftVersion: number;
  draftDigest: string;
  sender: string;
  channel: string;
  destination: string;
  purpose: string;
  mode: 'host' | 'manual';
  state: 'reserved' | 'executing' | 'reported' | 'confirmed' | 'failed' | 'unknown';
  validUntil: Date;
  leaseOwner?: string;
  consumeNonceHash?: string;
  consumedAt?: Date;
  providerRef?: string;
  providerEvent?: string;
  evidenceId?: string;
  detail?: string;
  createdByMemberId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface InboundMessageDoc {
  _id: string;
  orgId: string;
  dealId: string;
  channel: string;
  externalId: string;
  at: Date;
  from: string;
  body: string;
  category: 'interest' | 'question' | 'decline' | 'stop' | 'bounce' | 'away' | 'other';
  returnAt?: Date;
  actorMemberId: string;
  createdAt: Date;
}

export interface MeetingDoc {
  _id: string;
  orgId: string;
  dealId: string;
  ownerMemberId: string;
  start: Date;
  end: Date;
  zone: string;
  status: 'proposed' | 'confirmed' | 'cancelled' | 'moved' | 'held' | 'missed';
  providerEventId?: string;
  evidenceId?: string;
  notes: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface TermsDoc {
  _id: string;
  orgId: string;
  dealId: string;
  previousId?: string;
  mode: 'pilot' | 'milestone' | 'retainer';
  scope: string;
  exclusions: string;
  steps: Array<{ title: string; acceptance: string; cost: Money; hours: number }>;
  total: Money;
  firstDue: Money;
  expiry: string;
  state: 'draft' | 'accepted' | 'declined' | 'superseded';
  evidenceId?: string;
  playbookVersion?: string;
  acceptedAt?: Date;
  createdByMemberId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentDoc {
  _id: string;
  orgId: string;
  dealId: string;
  termsId: string;
  amount: Money;
  provider: string;
  reference: string;
  paidAt: Date;
  proofRef: string;
  status: 'pending' | 'verified' | 'reversed';
  receiptRef?: string;
  verifiedAt?: Date;
  verifiedByMemberId?: string;
  reversalReason?: string;
  reversedAt?: Date;
  reportedByMemberId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface HandoffDoc {
  _id: string;
  orgId: string;
  dealId: string;
  termsId: string;
  deliveryOwner: string;
  slackRef?: string;
  clickupRef?: string;
  evidenceIds: string[];
  risks: string[];
  state: 'prepare' | 'partial' | 'request_completion' | 'complete';
  missing: string[];
  acknowledgedAt?: Date;
  acknowledgedByMemberId?: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface RunDoc {
  _id: string;
  orgId: string;
  memberId: string;
  day: string;
  status: 'running' | 'partial' | 'complete';
  step: string;
  refs: Array<{ id: string; version: number }>;
  notes: string;
  blockers: string[];
  leaseToken?: string;
  leaseUntil?: Date;
  fencingToken: number;
  lastHeartbeatAt: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CoverageDoc {
  _id: string;
  orgId: string;
  fromMemberId: string;
  toMemberId: string;
  start: Date;
  end: Date;
  dealIds: string[];
  status: 'pending' | 'accepted' | 'declined' | 'revoked';
  acceptedAt?: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface TransferDoc {
  _id: string;
  orgId: string;
  dealId: string;
  fromMemberId: string;
  toMemberId: string;
  reason: string;
  expiry?: Date;
  status: 'pending' | 'accepted' | 'rejected' | 'expired';
  approvedByMemberId?: string;
  recipientAcceptedAt?: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SuppressionDoc {
  _id: string;
  orgId: string;
  scope: 'org' | 'company' | 'contact' | 'destination';
  targetKey: string;
  channel?: string;
  reason: string;
  actorMemberId: string;
  createdAt: Date;
}

export interface EventDoc {
  _id: string;
  eventId: string;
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
}

export interface OutboxDoc {
  _id: string;
  eventId: string;
  orgId: string;
  type: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'dispatched' | 'failed';
  attempts: number;
  nextAttemptAt: Date;
  createdAt: Date;
  dispatchedAt?: Date;
}

export interface IdempotencyDoc {
  _id: string;
  orgId: string;
  memberId: string;
  tool: string;
  requestKey: string;
  fingerprint: string;
  result: Record<string, unknown>;
  createdAt: Date;
}

export interface ProviderFreshnessDoc {
  _id: string;
  orgId: string;
  source: string;
  status: 'ok' | 'stale' | 'disconnected';
  lastSuccessAt?: Date;
  lastErrorAt?: Date;
  detail?: string;
  uncoveredFrom?: Date;
  uncoveredTo?: Date;
}

export class Storage {
  readonly client: MongoClient;
  readonly db: Db;

  constructor(client: MongoClient, db: Db) {
    this.client = client;
    this.db = db;
  }

  static async connect(uri: string, dbName?: string): Promise<Storage> {
    const client = new MongoClient(uri, {
      maxPoolSize: 20,
      retryWrites: true
    });
    await client.connect();
    const db = dbName ? client.db(dbName) : client.db();
    const storage = new Storage(client, db);
    return storage;
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  get persons(): Collection<PersonDoc> { return this.db.collection('persons'); }
  get organizations(): Collection<OrganizationDoc> { return this.db.collection('organizations'); }
  get memberships(): Collection<MembershipDoc> { return this.db.collection('memberships'); }
  get invitations(): Collection<InvitationDoc> { return this.db.collection('invitations'); }
  get sessions(): Collection<SessionDoc> { return this.db.collection('sessions'); }
  get oauthClients(): Collection<OAuthClientDoc> { return this.db.collection('oauth_clients'); }
  get oauthCodes(): Collection<OAuthCodeDoc> { return this.db.collection('oauth_codes'); }
  get oauthTokens(): Collection<OAuthTokenDoc> { return this.db.collection('oauth_tokens'); }
  get hostCapabilities(): Collection<HostCapabilityDoc> { return this.db.collection('host_capabilities'); }
  get campaigns(): Collection<CampaignDoc> { return this.db.collection('campaigns'); }
  get studies(): Collection<StudyDoc> { return this.db.collection('studies'); }
  get campaignPlans(): Collection<CampaignPlanDoc> { return this.db.collection('campaign_plans'); }
  get configProposals(): Collection<ConfigProposalDoc> { return this.db.collection('config_proposals'); }
  get businessContextVersions(): Collection<BusinessContextVersionDoc> { return this.db.collection('business_context_versions'); }
  get businessContextComments(): Collection<BusinessContextCommentDoc> { return this.db.collection('business_context_comments'); }
  get plannedContributors(): Collection<PlannedContributorDoc> { return this.db.collection('planned_contributors'); }
  get commercialLearnings(): Collection<CommercialLearningDoc> { return this.db.collection('commercial_learnings'); }
  get initiatives(): Collection<InitiativeDoc> { return this.db.collection('initiatives'); }
  get workItems(): Collection<WorkItemDoc> { return this.db.collection('work_items'); }
  get attributions(): Collection<AttributionDoc> { return this.db.collection('attributions'); }
  get taxRates(): Collection<TaxRateDoc> { return this.db.collection('tax_rates'); }
  get invoices(): Collection<InvoiceDoc> { return this.db.collection('invoices'); }
  get expenses(): Collection<ExpenseDoc> { return this.db.collection('expenses'); }
  get emailDeliveries(): Collection<EmailDeliveryDoc> { return this.db.collection('email_deliveries'); }
  get companies(): Collection<CompanyDoc> { return this.db.collection('companies'); }
  get contacts(): Collection<ContactDoc> { return this.db.collection('contacts'); }
  get evidence(): Collection<EvidenceDoc> { return this.db.collection('evidence'); }
  get deals(): Collection<DealDoc> { return this.db.collection('deals'); }
  get tasks(): Collection<TaskDoc> { return this.db.collection('tasks'); }
  get assets(): Collection<AssetDoc> { return this.db.collection('assets'); }
  get drafts(): Collection<DraftDoc> { return this.db.collection('drafts'); }
  get attempts(): Collection<AttemptDoc> { return this.db.collection('attempts'); }
  get inbound(): Collection<InboundMessageDoc> { return this.db.collection('inbound_messages'); }
  get meetings(): Collection<MeetingDoc> { return this.db.collection('meetings'); }
  get terms(): Collection<TermsDoc> { return this.db.collection('terms'); }
  get payments(): Collection<PaymentDoc> { return this.db.collection('payments'); }
  get handoffs(): Collection<HandoffDoc> { return this.db.collection('handoffs'); }
  get runs(): Collection<RunDoc> { return this.db.collection('runs'); }
  get coverages(): Collection<CoverageDoc> { return this.db.collection('coverages'); }
  get transfers(): Collection<TransferDoc> { return this.db.collection('transfers'); }
  get suppressions(): Collection<SuppressionDoc> { return this.db.collection('suppressions'); }
  get events(): Collection<EventDoc> { return this.db.collection('events'); }
  get outbox(): Collection<OutboxDoc> { return this.db.collection('outbox'); }
  get idempotency(): Collection<IdempotencyDoc> { return this.db.collection('idempotency_keys'); }
  get freshness(): Collection<ProviderFreshnessDoc> { return this.db.collection('provider_freshness'); }

  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.persons.createIndex({ email: 1 }, { unique: true }),
      this.organizations.createIndex({ slug: 1 }, { unique: true }),
      this.memberships.createIndex({ orgId: 1, personId: 1 }, { unique: true }),
      this.memberships.createIndex({ orgId: 1, email: 1 }),
      this.invitations.createIndex({ tokenDigest: 1 }, { unique: true }),
      this.invitations.createIndex({ orgId: 1, email: 1 }),
      this.sessions.createIndex({ tokenDigest: 1 }, { unique: true }),
      this.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      this.oauthCodes.createIndex({ codeDigest: 1 }, { unique: true }),
      this.oauthCodes.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      this.oauthTokens.createIndex({ accessTokenDigest: 1 }, { unique: true }),
      this.oauthTokens.createIndex({ refreshTokenDigest: 1 }, { unique: true }),
      this.oauthTokens.createIndex({ orgId: 1, memberId: 1, clientId: 1 }),
      this.companies.createIndex({ orgId: 1, normalizedName: 1 }),
      this.companies.createIndex(
        { orgId: 1, canonicalDomain: 1 },
        { unique: true, partialFilterExpression: { canonicalDomain: { $type: 'string', $gt: '' } } }
      ),
      this.deals.createIndex({ orgId: 1, source: 1, sourceKey: 1 }, { unique: true }),
      this.deals.createIndex({ orgId: 1, ownerMemberId: 1, stage: 1, dueAt: 1 }),
      this.deals.createIndex({ orgId: 1, campaignId: 1, createdAt: 1 }),
      this.deals.createIndex({ orgId: 1, companyId: 1, stage: 1 }),
      this.tasks.createIndex({ orgId: 1, ownerMemberId: 1, status: 1, dueAt: 1 }),
      this.drafts.createIndex({ orgId: 1, dealId: 1, createdAt: -1 }),
      this.attempts.createIndex({ orgId: 1, draftId: 1, draftDigest: 1 }),
      this.attempts.createIndex(
        { orgId: 1, destination: 1, purpose: 1, state: 1 }
      ),
      this.inbound.createIndex({ orgId: 1, channel: 1, externalId: 1 }, { unique: true }),
      this.meetings.createIndex({ orgId: 1, ownerMemberId: 1, start: 1 }),
      this.meetings.createIndex(
        { orgId: 1, providerEventId: 1 },
        { unique: true, partialFilterExpression: { providerEventId: { $type: 'string', $gt: '' } } }
      ),
      this.payments.createIndex({ orgId: 1, provider: 1, reference: 1 }, { unique: true }),
      this.handoffs.createIndex({ orgId: 1, dealId: 1 }, { unique: true }),
      this.runs.createIndex({ orgId: 1, memberId: 1, day: 1 }, { unique: true }),
      this.suppressions.createIndex({ orgId: 1, scope: 1, targetKey: 1 }),
      this.events.createIndex({ orgId: 1, eventId: 1 }, { unique: true }),
      this.events.createIndex({ orgId: 1, dealId: 1, at: -1 }),
      this.events.createIndex({ orgId: 1, at: -1 }),
      this.outbox.createIndex({ eventId: 1 }, { unique: true }),
      this.outbox.createIndex({ status: 1, nextAttemptAt: 1 }),
      this.idempotency.createIndex(
        { orgId: 1, memberId: 1, tool: 1, requestKey: 1 },
        { unique: true }
      ),
      this.freshness.createIndex({ orgId: 1, source: 1 }, { unique: true }),
      this.configProposals.createIndex({ orgId: 1, status: 1, createdAt: -1 }),
      this.businessContextVersions.createIndex({ orgId: 1, version: -1 }, { unique: true }),
      this.businessContextComments.createIndex({ orgId: 1, createdAt: -1 }),
      this.plannedContributors.createIndex({ orgId: 1, mappedMemberId: 1 }),
      this.commercialLearnings.createIndex({ orgId: 1, createdAt: -1 }),
      this.initiatives.createIndex({ orgId: 1, status: 1, createdAt: -1 }),
      this.workItems.createIndex({ orgId: 1, parentType: 1, parentId: 1 }),
      this.workItems.createIndex({ orgId: 1, status: 1, ownerMemberId: 1 }),
      this.workItems.createIndex(
        { orgId: 1, dedupeKey: 1 },
        { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string', $gt: '' } } }
      ),
      this.attributions.createIndex({ orgId: 1, dealId: 1, memberId: 1 }),
      this.taxRates.createIndex({ orgId: 1, active: 1, effectiveFrom: -1 }),
      this.invoices.createIndex({ orgId: 1, invoiceNumber: 1 }, { unique: true }),
      this.invoices.createIndex({ orgId: 1, dealId: 1, status: 1 }),
      this.expenses.createIndex({ orgId: 1, dealId: 1, incurredAt: -1 }),
      this.emailDeliveries.createIndex({ at: -1 })
    ]);
  }

  /**
   * Unit of Work executing fn inside a MongoDB ACID transaction on a replica set.
   */
  async withTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = this.client.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await fn(session);
      }, {
        readConcern: { level: 'majority' },
        writeConcern: { w: 'majority' }
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  /**
   * Atomic idempotency check + execution inside a transaction.
   * Replaying the same (orgId, memberId, tool, requestKey) with the identical payload fingerprint
   * returns the original result even if expectedVersion is now stale.
   * Reusing the key with a different payload throws KEY_REUSE.
   */
  async runIdempotent<T extends Record<string, unknown>>(params: {
    orgId: string;
    memberId: string;
    tool: string;
    requestKey: string;
    payload: unknown;
    fn: (session: ClientSession) => Promise<T>;
  }): Promise<{ result: T; replayed: boolean }> {
    const fingerprint = computePayloadFingerprint(params.payload);
    return this.withTransaction(async (session) => {
      const existing = await this.idempotency.findOne(
        {
          orgId: params.orgId,
          memberId: params.memberId,
          tool: params.tool,
          requestKey: params.requestKey
        },
        { session }
      );
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new DomainError(
            'KEY_REUSE',
            `requestKey ${params.requestKey} was already used with a different payload`,
            { remedy: 'Generate a new UUID requestKey for a new operation' }
          );
        }
        return { result: existing.result as T, replayed: true };
      }

      const result = await params.fn(session);
      await this.idempotency.insertOne(
        {
          _id: `${params.orgId}:${params.memberId}:${params.tool}:${params.requestKey}`,
          orgId: params.orgId,
          memberId: params.memberId,
          tool: params.tool,
          requestKey: params.requestKey,
          fingerprint,
          result,
          createdAt: new Date()
        },
        { session }
      );
      return { result, replayed: false };
    });
  }
}

export function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && (err as { code?: number }).code === 11000);
}
