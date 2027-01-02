import { DomainError, generateInvoicePdf, sumMoneyByCurrency } from '@ssoc/domain';
import type {
  ExpenseDoc,
  InvoiceDoc,
  LegalFinancialStatus,
  LegalIdentityDoc,
  OrganizationDoc,
  Storage,
  TaxRateDoc
} from '@ssoc/storage';
import { appendEventAndOutbox, newId, requireOrg } from './audit.js';
import type { Role } from '@ssoc/contracts';

export interface CommercialActor {
  orgId: string;
  memberId: string;
  role: Role;
  source: 'web' | 'mcp';
}

export type PaymentProviderId = 'payoneer_manual' | 'bank_swift' | 'upwork_manual' | 'stripe' | 'safepay';

/**
 * Pluggable payment provider adapter registry.
 * Manual providers never fabricate API transactions or checkout sessions.
 */
export interface PaymentProviderAdapter {
  id: PaymentProviderId;
  label: string;
  automatedCheckout: boolean;
  supportsWebhookReconciliation: boolean;
  validatePaymentUrl(url?: string): void;
}

export const PAYMENT_PROVIDERS: Record<PaymentProviderId, PaymentProviderAdapter> = {
  payoneer_manual: {
    id: 'payoneer_manual',
    label: 'Payoneer Business (manual payment link)',
    automatedCheckout: false,
    supportsWebhookReconciliation: false,
    validatePaymentUrl(url) {
      if (url && !url.startsWith('https://')) throw new DomainError('INVALID_INPUT', 'Payment link must use HTTPS');
    }
  },
  bank_swift: {
    id: 'bank_swift',
    label: 'Corporate Bank Transfer / SWIFT',
    automatedCheckout: false,
    supportsWebhookReconciliation: false,
    validatePaymentUrl(url) {
      if (url && !url.startsWith('https://')) throw new DomainError('INVALID_INPUT', 'Reference link must use HTTPS');
    }
  },
  upwork_manual: {
    id: 'upwork_manual',
    label: 'Upwork Agency Contract',
    automatedCheckout: false,
    supportsWebhookReconciliation: false,
    validatePaymentUrl(url) {
      if (url && !url.startsWith('https://')) throw new DomainError('INVALID_INPUT', 'Contract URL must use HTTPS');
    }
  },
  stripe: {
    id: 'stripe',
    label: 'Stripe (future adapter)',
    automatedCheckout: false,
    supportsWebhookReconciliation: false,
    validatePaymentUrl(url) {
      if (url && !url.startsWith('https://')) throw new DomainError('INVALID_INPUT', 'Checkout URL must use HTTPS');
    }
  },
  safepay: {
    id: 'safepay',
    label: 'Safepay (future adapter)',
    automatedCheckout: false,
    supportsWebhookReconciliation: false,
    validatePaymentUrl(url) {
      if (url && !url.startsWith('https://')) throw new DomainError('INVALID_INPUT', 'Checkout URL must use HTTPS');
    }
  }
};

const LEGAL_SUFFIX_RE = /\b(llc|inc\.?|incorporated|pvt\.?\s*ltd\.?|private\s+limited|corp\.?|corporation|ltd\.?)\b/i;

export function formatInvoiceLegalDisplay(org: OrganizationDoc): {
  displayName: string;
  legalNote: string;
  regDetails?: string;
  legalStatus: LegalFinancialStatus;
} {
  const legal = org.legalIdentity;
  const brand = legal?.commercialBrand || org.name;
  const status: LegalFinancialStatus = legal?.legalStatus ?? 'planned';
  const verified = status === 'verified' || status === 'operational';
  const rawLegalName = legal?.registeredLegalName?.trim() ?? '';

  // Never display LLC, Inc., or Private Limited as verified legal identity unless status is verified/operational
  if (verified && rawLegalName) {
    const regParts = [
      legal?.incorporationJurisdiction,
      legal?.companyRegNumber ? `Reg: ${legal.companyRegNumber}` : '',
      legal?.ntn ? `NTN: ${legal.ntn}` : '',
      legal?.registeredAddress
    ].filter(Boolean);
    return {
      displayName: rawLegalName,
      legalNote: `${brand} · Verified legal entity`,
      regDetails: regParts.length ? regParts.join(' | ') : undefined,
      legalStatus: status
    };
  }
  const safeName = LEGAL_SUFFIX_RE.test(brand) ? brand.replace(LEGAL_SUFFIX_RE, '').trim() || org.name : brand;
  return {
    displayName: safeName,
    legalNote: `Commercial brand (legal incorporation status: ${status}; not yet a verified registered entity)`,
    legalStatus: status
  };
}

export class CommercialService {
  constructor(
    private readonly storage: Storage,
    private readonly clock?: () => Date
  ) {}

  private now(): Date {
    return this.clock ? this.clock() : new Date();
  }

  private assertOwner(actor: CommercialActor) {
    if (actor.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Owner permission required for legal/financial mutations');
    }
  }

  async updateLegalIdentity(actor: CommercialActor, input: Partial<LegalIdentityDoc>) {
    this.assertOwner(actor);
    const org = await requireOrg(this.storage, actor.orgId);
    const now = this.now();
    const existing: LegalIdentityDoc = org.legalIdentity ?? {
      commercialBrand: org.name,
      defaultCurrency: 'USD',
      supportedCurrencies: ['USD'],
      paymentProviders: [],
      legalStatus: 'planned',
      financialStatus: 'planned'
    };
    const nextLegalStatus: LegalFinancialStatus = input.legalStatus ?? existing.legalStatus;
    if ((nextLegalStatus === 'verified' || nextLegalStatus === 'operational') && !input.registeredLegalName?.trim() && !existing.registeredLegalName?.trim()) {
      throw new DomainError('INVALID_INPUT', 'Registered legal name is required before marking legal identity verified');
    }
    const updated: LegalIdentityDoc = {
      ...existing,
      ...input,
      commercialBrand: (input.commercialBrand ?? existing.commercialBrand).trim(),
      legalStatus: nextLegalStatus,
      financialStatus: input.financialStatus ?? existing.financialStatus,
      verifiedAt: nextLegalStatus === 'verified' || nextLegalStatus === 'operational' ? (existing.verifiedAt ?? now) : existing.verifiedAt,
      verifiedByMemberId: nextLegalStatus === 'verified' || nextLegalStatus === 'operational' ? actor.memberId : existing.verifiedByMemberId
    };
    await this.storage.organizations.updateOne(
      { _id: org._id },
      { $set: { legalIdentity: updated, updatedAt: now }, $inc: { version: 1 } }
    );
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: org._id,
      entityType: 'organization',
      entityId: org._id,
      type: 'organization.legal_identity_updated',
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source,
      summary: `Updated legal identity (legal=${updated.legalStatus}, financial=${updated.financialStatus})`,
      at: now
    });
    return updated;
  }

  async createTaxRate(
    actor: CommercialActor,
    input: { name: string; basisPoints: number; jurisdiction: string; effectiveFrom: string; effectiveTo?: string }
  ): Promise<TaxRateDoc> {
    this.assertOwner(actor);
    if (!Number.isInteger(input.basisPoints) || input.basisPoints < 0 || input.basisPoints > 10000) {
      throw new DomainError('INVALID_INPUT', 'basisPoints must be an integer between 0 and 10000');
    }
    const doc: TaxRateDoc = {
      _id: newId('tax'),
      orgId: actor.orgId,
      name: input.name.trim(),
      basisPoints: input.basisPoints,
      jurisdiction: input.jurisdiction.trim(),
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo,
      reviewedByMemberId: actor.memberId,
      active: true,
      createdAt: this.now()
    };
    await this.storage.taxRates.insertOne(doc);
    return doc;
  }

  async createInvoice(
    actor: CommercialActor,
    input: {
      dealId?: string;
      customerName: string;
      customerBillingAddress?: string;
      customerEmail?: string;
      contractRef?: string;
      milestoneRef?: string;
      currency: string;
      lineItems: Array<{ description: string; quantity: number; unitAmountMinor: number }>;
      taxRateId?: string;
      dueDate: string;
      paymentProvider: PaymentProviderId;
      paymentInstructions: string;
      paymentUrl?: string;
      terms?: string;
    }
  ): Promise<InvoiceDoc> {
    this.assertOwner(actor);
    if (!input.lineItems || input.lineItems.length === 0) {
      throw new DomainError('INVALID_INPUT', 'At least one invoice line item is required');
    }
    const adapter = PAYMENT_PROVIDERS[input.paymentProvider];
    if (!adapter) throw new DomainError('INVALID_INPUT', `Unsupported payment provider: ${input.paymentProvider}`);
    adapter.validatePaymentUrl(input.paymentUrl);

    const org = await requireOrg(this.storage, actor.orgId);
    const legalSnap = formatInvoiceLegalDisplay(org);
    const lineItems = input.lineItems.map((l) => {
      if (!Number.isInteger(l.unitAmountMinor) || l.unitAmountMinor < 0 || l.quantity <= 0) {
        throw new DomainError('INVALID_INPUT', 'Line item quantities must be positive and amounts integer minor units');
      }
      return {
        description: l.description.trim(),
        quantity: l.quantity,
        unitAmountMinor: l.unitAmountMinor,
        totalMinor: Math.round(l.quantity * l.unitAmountMinor)
      };
    });
    const subtotalMinor = lineItems.reduce((s, l) => s + l.totalMinor, 0);

    const now = this.now();
    const today = now.toISOString().slice(0, 10);
    let taxBasisPoints = 0;
    if (input.taxRateId) {
      const rate = await this.storage.taxRates.findOne({ _id: input.taxRateId, orgId: actor.orgId, active: true });
      if (!rate) throw new DomainError('NOT_FOUND', 'Tax rate not found or inactive');
      if (rate.effectiveFrom > today || (rate.effectiveTo && rate.effectiveTo < today)) {
        throw new DomainError('INVALID_INPUT', `Tax rate "${rate.name}" is not effective on ${today}`);
      }
      taxBasisPoints = rate.basisPoints;
    }
    const taxMinor = Math.round((subtotalMinor * taxBasisPoints) / 10000);
    const totalMinor = subtotalMinor + taxMinor;

    const year = now.getUTCFullYear();
    const count = await this.storage.invoices.countDocuments({ orgId: actor.orgId });
    const invoiceNumber = `INV-${year}-${String(count + 1).padStart(4, '0')}`;

    const doc: InvoiceDoc = {
      _id: newId('inv'),
      orgId: actor.orgId,
      invoiceNumber,
      dealId: input.dealId,
      customerName: input.customerName.trim(),
      customerBillingAddress: input.customerBillingAddress?.trim(),
      customerEmail: input.customerEmail?.trim(),
      contractRef: input.contractRef?.trim(),
      milestoneRef: input.milestoneRef?.trim(),
      currency: input.currency.toUpperCase(),
      lineItems,
      subtotalMinor,
      taxRateId: input.taxRateId,
      taxBasisPoints,
      taxMinor,
      totalMinor,
      paidMinor: 0,
      processingFeeMinor: 0,
      withholdingMinor: 0,
      netReceivedMinor: 0,
      balanceMinor: totalMinor,
      dueDate: input.dueDate,
      status: 'draft',
      paymentProvider: input.paymentProvider,
      paymentInstructions: input.paymentInstructions.trim(),
      paymentUrl: input.paymentUrl?.trim(),
      terms: input.terms?.trim(),
      legalSnapshot: {
        displayName: legalSnap.displayName,
        legalStatus: legalSnap.legalStatus,
        jurisdiction: org.legalIdentity?.incorporationJurisdiction,
        companyRegNumber: org.legalIdentity?.companyRegNumber,
        ntn: org.legalIdentity?.ntn,
        registeredAddress: org.legalIdentity?.registeredAddress
      },
      payments: [],
      version: 1,
      createdAt: now,
      updatedAt: now
    };
    await this.storage.invoices.insertOne(doc);
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      dealId: input.dealId,
      entityType: 'invoice',
      entityId: doc._id,
      type: 'invoice.draft_created',
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source,
      summary: `Draft invoice ${invoiceNumber} (${doc.currency} ${(totalMinor / 100).toFixed(2)})`,
      revision: 1,
      at: now
    });
    return doc;
  }

  async approveInvoice(actor: CommercialActor, invoiceId: string) {
    this.assertOwner(actor);
    if (actor.source !== 'web') {
      throw new DomainError('FORBIDDEN', 'Invoice approval requires an authorized human in SSOC UI');
    }
    const now = this.now();
    const inv = await this.storage.invoices.findOneAndUpdate(
      { _id: invoiceId, orgId: actor.orgId, status: 'draft' },
      { $set: { status: 'approved', approvedByMemberId: actor.memberId, approvedAt: now, updatedAt: now }, $inc: { version: 1 } },
      { returnDocument: 'after' }
    );
    if (!inv) throw new DomainError('CONFLICT', 'Invoice not found or not in draft status');
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      dealId: inv.dealId,
      entityType: 'invoice',
      entityId: inv._id,
      type: 'invoice.approved',
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source,
      summary: `Approved invoice ${inv.invoiceNumber}`,
      revision: inv.version,
      at: now
    });
    return inv;
  }

  async issueInvoice(actor: CommercialActor, invoiceId: string) {
    this.assertOwner(actor);
    if (actor.source !== 'web') {
      throw new DomainError('FORBIDDEN', 'Invoice issuance requires an authorized human in SSOC UI');
    }
    const now = this.now();
    const inv = await this.storage.invoices.findOneAndUpdate(
      { _id: invoiceId, orgId: actor.orgId, status: 'approved' },
      { $set: { status: 'issued', issuedAt: now, updatedAt: now }, $inc: { version: 1 } },
      { returnDocument: 'after' }
    );
    if (!inv) throw new DomainError('CONFLICT', 'Invoice must be approved before issuance');
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      dealId: inv.dealId,
      entityType: 'invoice',
      entityId: inv._id,
      type: 'invoice.issued',
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source,
      summary: `Issued invoice ${inv.invoiceNumber}`,
      revision: inv.version,
      at: now
    });
    return inv;
  }

  async recordInvoicePayment(
    actor: CommercialActor,
    invoiceId: string,
    input: {
      provider: PaymentProviderId;
      reference: string;
      grossMinor: number;
      processingFeeMinor?: number;
      withholdingMinor?: number;
      fxNote?: string;
      kind?: 'payment' | 'refund';
      evidenceRef?: string;
    }
  ): Promise<InvoiceDoc> {
    this.assertOwner(actor);
    if (actor.source !== 'web') {
      throw new DomainError('FORBIDDEN', 'Human verification is required to record invoice payments');
    }
    const inv = await this.storage.invoices.findOne({ _id: invoiceId, orgId: actor.orgId });
    if (!inv) throw new DomainError('NOT_FOUND', 'Invoice not found');
    if (['draft', 'approved', 'void'].includes(inv.status)) {
      throw new DomainError('CONFLICT', `Cannot record payment against invoice in status ${inv.status}`);
    }
    const kind = input.kind ?? 'payment';
    if (!Number.isInteger(input.grossMinor) || input.grossMinor <= 0) {
      throw new DomainError('INVALID_INPUT', 'grossMinor must be a positive integer');
    }
    const fee = input.processingFeeMinor ?? 0;
    const wh = input.withholdingMinor ?? 0;
    if (!Number.isInteger(fee) || fee < 0 || !Number.isInteger(wh) || wh < 0) {
      throw new DomainError('INVALID_INPUT', 'processingFeeMinor and withholdingMinor must be non-negative integers');
    }
    const net = Math.max(0, input.grossMinor - fee - wh);
    const delta = kind === 'refund' ? -input.grossMinor : input.grossMinor;
    const newPaid = inv.paidMinor + delta;
    if (newPaid < 0) throw new DomainError('INVALID_INPUT', 'Refund exceeds paid amount');
    if (newPaid > inv.totalMinor) {
      throw new DomainError('MONEY_MISMATCH', `Overpayment rejected: ${newPaid} > invoice total ${inv.totalMinor}`);
    }
    const newFee = inv.processingFeeMinor + (kind === 'refund' ? 0 : fee);
    const newWh = inv.withholdingMinor + (kind === 'refund' ? 0 : wh);
    const newNet = inv.netReceivedMinor + (kind === 'refund' ? -input.grossMinor : net);
    const balanceMinor = Math.max(0, inv.totalMinor - newPaid);

    const status: InvoiceDoc['status'] =
      kind === 'refund' && newPaid === 0
        ? 'refunded'
        : balanceMinor === 0
          ? 'paid'
          : newPaid > 0
            ? 'partially_paid'
            : 'issued';

    const now = this.now();
    const record = {
      id: newId('ipay'),
      provider: input.provider,
      reference: input.reference.trim(),
      grossMinor: input.grossMinor,
      processingFeeMinor: fee,
      withholdingMinor: wh,
      netReceivedMinor: net,
      fxNote: input.fxNote?.trim(),
      kind,
      evidenceRef: input.evidenceRef?.trim(),
      verifiedByMemberId: actor.memberId,
      at: now
    };
    const updated = await this.storage.invoices.findOneAndUpdate(
      { _id: invoiceId, orgId: actor.orgId, version: inv.version },
      {
        $push: { payments: record },
        $set: {
          paidMinor: newPaid,
          processingFeeMinor: newFee,
          withholdingMinor: newWh,
          netReceivedMinor: newNet,
          balanceMinor,
          status,
          updatedAt: now
        },
        $inc: { version: 1 }
      },
      { returnDocument: 'after' }
    );
    if (!updated) throw new DomainError('STALE', 'Concurrent invoice update');
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: actor.orgId,
      dealId: inv.dealId,
      entityType: 'invoice',
      entityId: inv._id,
      type: `invoice.${kind}`,
      actorMemberId: actor.memberId,
      actorRole: actor.role,
      source: actor.source,
      summary: `${kind === 'refund' ? 'Refund' : 'Payment'} ${inv.currency} ${(input.grossMinor / 100).toFixed(2)} on ${inv.invoiceNumber} -> ${status}`,
      revision: updated.version,
      at: now
    });
    return updated;
  }

  async renderInvoicePdf(actor: CommercialActor, invoiceId: string): Promise<{ filename: string; buffer: Buffer }> {
    this.assertOwner(actor);
    const inv = await this.storage.invoices.findOne({ _id: invoiceId, orgId: actor.orgId });
    if (!inv) throw new DomainError('NOT_FOUND', 'Invoice not found');
    const org = await requireOrg(this.storage, actor.orgId);
    const legal = formatInvoiceLegalDisplay(org);
    const buffer = generateInvoicePdf({
      invoiceNumber: inv.invoiceNumber,
      status: inv.status,
      issuedDate: (inv.issuedAt ?? inv.createdAt).toISOString().slice(0, 10),
      dueDate: inv.dueDate,
      displayName: legal.displayName,
      legalNote: legal.legalNote,
      regDetails: legal.regDetails,
      customerName: inv.customerName,
      customerBillingAddress: inv.customerBillingAddress,
      customerEmail: inv.customerEmail,
      contractRef: inv.contractRef,
      milestoneRef: inv.milestoneRef,
      currency: inv.currency,
      lineItems: inv.lineItems,
      subtotalMinor: inv.subtotalMinor,
      taxMinor: inv.taxMinor,
      taxBasisPoints: inv.taxBasisPoints,
      totalMinor: inv.totalMinor,
      paidMinor: inv.paidMinor,
      balanceMinor: inv.balanceMinor,
      paymentProvider: PAYMENT_PROVIDERS[inv.paymentProvider]?.label ?? inv.paymentProvider,
      paymentInstructions: inv.paymentInstructions,
      paymentUrl: inv.paymentUrl,
      terms: inv.terms
    });
    return { filename: `${inv.invoiceNumber}.pdf`, buffer };
  }

  async createExpense(
    actor: CommercialActor,
    input: { dealId?: string; category: string; description: string; amount: { minor: number; currency: string }; incurredAt: string; receiptRef?: string }
  ): Promise<ExpenseDoc> {
    this.assertOwner(actor);
    if (!Number.isInteger(input.amount.minor) || input.amount.minor <= 0) {
      throw new DomainError('INVALID_INPUT', 'Expense amount minor must be a positive integer');
    }
    const doc: ExpenseDoc = {
      _id: newId('exp'),
      orgId: actor.orgId,
      dealId: input.dealId,
      category: input.category.trim(),
      description: input.description.trim(),
      amount: { minor: input.amount.minor, currency: input.amount.currency.toUpperCase() },
      incurredAt: input.incurredAt,
      receiptRef: input.receiptRef?.trim(),
      createdByMemberId: actor.memberId,
      createdAt: this.now()
    };
    await this.storage.expenses.insertOne(doc);
    return doc;
  }

  async listCommercialFinance(actor: CommercialActor) {
    this.assertOwner(actor);
    const today = this.now().toISOString().slice(0, 10);
    const [invoices, expenses, taxRates] = await Promise.all([
      this.storage.invoices.find({ orgId: actor.orgId }).sort({ createdAt: -1 }).toArray(),
      this.storage.expenses.find({ orgId: actor.orgId }).sort({ incurredAt: -1 }).toArray(),
      this.storage.taxRates.find({ orgId: actor.orgId }).sort({ effectiveFrom: -1 }).toArray()
    ]);
    const enrichedInvoices = invoices.map((inv) => ({
      ...inv,
      overdue: Boolean(inv.balanceMinor > 0 && inv.dueDate < today && ['issued', 'partially_paid'].includes(inv.status))
    }));
    const netByCurrency = sumMoneyByCurrency(
      enrichedInvoices.filter((i) => i.netReceivedMinor > 0).map((i) => ({ minor: i.netReceivedMinor, currency: i.currency }))
    );
    const outstandingByCurrency = sumMoneyByCurrency(
      enrichedInvoices.filter((i) => i.balanceMinor > 0 && !['draft', 'void', 'refunded'].includes(i.status)).map((i) => ({ minor: i.balanceMinor, currency: i.currency }))
    );
    const expensesByCurrency = sumMoneyByCurrency(expenses.map((e) => e.amount));
    return {
      invoices: enrichedInvoices,
      expenses,
      taxRates,
      providers: Object.values(PAYMENT_PROVIDERS).map(({ id, label, automatedCheckout, supportsWebhookReconciliation }) => ({
        id, label, automatedCheckout, supportsWebhookReconciliation
      })),
      totals: { netByCurrency, outstandingByCurrency, expensesByCurrency }
    };
  }
}
