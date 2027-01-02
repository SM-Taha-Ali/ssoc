import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Plus, Trash2 } from 'lucide-react';
import { apiFetch, formatMoney } from './api';
import { TablePageSkeleton } from './Skeletons';

type ProviderId = 'payoneer_manual' | 'bank_swift' | 'upwork_manual' | 'stripe' | 'safepay';

interface RevenueData {
  scope: 'organization' | 'personal';
  collectedByCurrency: Array<{ minor: number; currency: string }>;
  pendingByCurrency: Array<{ minor: number; currency: string }>;
  reversedByCurrency: Array<{ minor: number; currency: string }>;
  payments: Array<{ _id: string; dealId: string; dealTitle: string; amount: { minor: number; currency: string }; status: string; provider: string; reference: string }>;
  handoffs: Array<{ _id: string; dealId: string; dealTitle: string; state: string; missing: string[] }>;
  attributions: Array<{ _id: string; dealId: string; dealTitle: string; memberName: string; role: string; sourcedBy: string; optInAgreement: boolean; entitlementNote?: string; evidenceRef?: string }>;
  deals: Array<{ _id: string; title: string }>;
  members: Array<{ _id: string; name: string }>;
}

interface InvoiceRecord {
  _id: string;
  invoiceNumber: string;
  dealId?: string;
  customerName: string;
  currency: string;
  totalMinor: number;
  paidMinor: number;
  processingFeeMinor: number;
  withholdingMinor: number;
  netReceivedMinor: number;
  balanceMinor: number;
  dueDate: string;
  status: string;
  overdue?: boolean;
  paymentProvider: ProviderId;
}

interface FinanceData {
  invoices: InvoiceRecord[];
  expenses: Array<{ _id: string; dealId?: string; category: string; description: string; amount: { minor: number; currency: string }; incurredAt: string; receiptRef?: string }>;
  taxRates: Array<{ _id: string; name: string; basisPoints: number; jurisdiction: string; effectiveFrom: string; effectiveTo?: string; active: boolean }>;
  providers: Array<{ id: ProviderId; label: string; automatedCheckout: boolean; supportsWebhookReconciliation: boolean }>;
  totals: {
    netByCurrency: Array<{ minor: number; currency: string }>;
    outstandingByCurrency: Array<{ minor: number; currency: string }>;
    expensesByCurrency: Array<{ minor: number; currency: string }>;
  };
}

function fmtExact(minor: number, currency: string) {
  const val = minor / 100;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(val);
  } catch {
    return `${currency} ${val.toFixed(2)}`;
  }
}

function toMinor(str: string): number {
  const n = Number(str);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

export function RevenuePage() {
  const qc = useQueryClient();
  const [dealId, setDealId] = useState('');
  const [memberId, setMemberId] = useState('');
  const [role, setRole] = useState<'originator' | 'qualifier' | 'booker' | 'holder' | 'proposer' | 'closer' | 'contributor'>('contributor');
  const [sourcedBy, setSourcedBy] = useState<'company' | 'member'>('company');
  const [optIn, setOptIn] = useState(false);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['revenue'],
    queryFn: () => apiFetch<RevenueData>('/v2/revenue')
  });

  const isOwner = data?.scope === 'organization';
  const { data: finance } = useQuery({
    queryKey: ['commercial-finance'],
    queryFn: () => apiFetch<FinanceData>('/v2/commercial/finance'),
    enabled: Boolean(isOwner)
  });

  const refreshAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['revenue'] }),
      qc.invalidateQueries({ queryKey: ['commercial-finance'] })
    ]);
  };

  async function addAttr(e: React.FormEvent) {
    e.preventDefault();
    setErrMsg(''); setMsg('');
    try {
      await apiFetch('/v2/revenue/attributions', {
        method: 'POST',
        json: { dealId, memberId, role, sourcedBy, optInAgreement: optIn, entitlementNote: note.trim() || undefined }
      });
      setNote(''); setOptIn(false); setMsg('Attribution recorded.');
      await refreshAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to record attribution');
    }
  }

  if (isLoading) return <TablePageSkeleton rows={4} cards={3} />;
  if (error || !data) {
    return (
      <main className="page">
        <div className="alert bad" role="alert">
          {error instanceof Error ? error.message : 'Failed to load revenue'}
          <button type="button" className="btn" style={{ marginLeft: 12 }} onClick={() => void refetch()}>Retry</button>
        </div>
      </main>
    );
  }
  const fmtList = (arr: Array<{ minor: number; currency: string }>) =>
    arr.length === 0 ? '—' : arr.map((m) => formatMoney(m)).join(' · ');

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Revenue &amp; Commercial Finance</h1>
          <div className="row-sub">
            {isOwner
              ? 'Currencies are reported separately. Only human-verified cleared payments count as collected revenue.'
              : 'Showing your own authorized attribution records only.'}
          </div>
        </div>
      </div>

      {msg && <div className="alert ok" role="status">{msg}</div>}
      {errMsg && <div className="alert bad" role="alert">{errMsg}</div>}

      {isOwner && (
        <div className="stats-row" style={{ marginBottom: 22 }}>
          <div className="stat-card"><div className="label">Verified collected</div><div className="value tabular">{fmtList(data.collectedByCurrency)}</div></div>
          <div className="stat-card"><div className="label">Invoice net received</div><div className="value tabular">{fmtList(finance?.totals.netByCurrency ?? [])}</div></div>
          <div className="stat-card"><div className="label">Outstanding invoices</div><div className="value tabular">{fmtList(finance?.totals.outstandingByCurrency ?? [])}</div></div>
          <div className="stat-card"><div className="label">Recorded expenses</div><div className="value tabular">{fmtList(finance?.totals.expensesByCurrency ?? [])}</div></div>
        </div>
      )}

      {isOwner && finance && (
        <CommercialFinanceSection
          finance={finance}
          deals={data.deals}
          onRefresh={refreshAll}
          onNotice={(text, isError) => {
            if (isError) { setErrMsg(text); setMsg(''); }
            else { setMsg(text); setErrMsg(''); }
          }}
        />
      )}

      <h2>Contributor attribution ({data.attributions.length})</h2>
      <div className="panel table-wrap" style={{ marginBottom: 20 }}>
        <table className="data-table">
          <thead><tr><th>Opportunity</th><th>Member</th><th>Role</th><th>Source</th><th>Agreement</th><th>Entitlement note</th></tr></thead>
          <tbody>
            {data.attributions.length === 0 ? (
              <tr><td colSpan={6} className="row-sub">No attribution entries recorded yet.</td></tr>
            ) : data.attributions.map((a) => (
              <tr key={a._id}>
                <td><Link to={`/deals/${a.dealId}`}>{a.dealTitle}</Link></td>
                <td>{a.memberName}</td>
                <td style={{ textTransform: 'capitalize' }}>{a.role}</td>
                <td>{a.sourcedBy}</td>
                <td><span className={`pill ${a.optInAgreement ? 'ok' : ''}`}>{a.optInAgreement ? 'Opt-in' : 'None'}</span></td>
                <td className="row-sub">{a.entitlementNote ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isOwner && (
        <form onSubmit={addAttr} className="panel panel-pad" style={{ marginBottom: 20 }}>
          <h2>Record attribution</h2>
          <div className="form-grid-2">
            <div className="field">
              <label>Opportunity</label>
              <select required value={dealId} onChange={(e) => setDealId(e.target.value)}>
                <option value="">Select…</option>
                {data.deals.map((d) => <option key={d._id} value={d._id}>{d.title}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Member</label>
              <select required value={memberId} onChange={(e) => setMemberId(e.target.value)}>
                <option value="">Select…</option>
                {data.members.map((m) => <option key={m._id} value={m._id}>{m.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Role</label>
              <select value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
                {['originator', 'qualifier', 'booker', 'holder', 'proposer', 'closer', 'contributor'].map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Sourced by</label>
              <select value={sourcedBy} onChange={(e) => setSourcedBy(e.target.value as 'company' | 'member')}>
                <option value="company">Company</option><option value="member">Member</option>
              </select>
            </div>
          </div>
          <div className="field"><label>Private entitlement note (never assumed fixed %)</label><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional agreed note" /></div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, fontSize: 13 }}>
            <input type="checkbox" checked={optIn} onChange={(e) => setOptIn(e.target.checked)} />
            Opt-in per-deal agreement documented
          </label>
          <button type="submit" className="btn btn-primary" disabled={!dealId || !memberId}>Record attribution</button>
        </form>
      )}
    </main>
  );
}

function CommercialFinanceSection({
  finance,
  deals,
  onRefresh,
  onNotice
}: {
  finance: FinanceData;
  deals: Array<{ _id: string; title: string }>;
  onRefresh: () => Promise<void>;
  onNotice: (msg: string, isError?: boolean) => void;
}) {
  const [showNewInv, setShowNewInv] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [invDealId, setInvDealId] = useState('');
  const [contractRef, setContractRef] = useState('');
  const [milestoneRef, setMilestoneRef] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [taxRateId, setTaxRateId] = useState('');
  const [dueDate, setDueDate] = useState(() => new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10));
  const [provider, setProvider] = useState<ProviderId>('payoneer_manual');
  const [instructions, setInstructions] = useState('');
  const [paymentUrl, setPaymentUrl] = useState('');
  const [terms, setTerms] = useState('');
  const [lines, setLines] = useState<Array<{ description: string; quantity: string; unitAmount: string }>>([
    { description: '', quantity: '1', unitAmount: '' }
  ]);

  const [payInv, setPayInv] = useState<InvoiceRecord | null>(null);
  const [payKind, setPayKind] = useState<'payment' | 'refund'>('payment');
  const [payProvider, setPayProvider] = useState<ProviderId>('payoneer_manual');
  const [payRef, setPayRef] = useState('');
  const [payGross, setPayGross] = useState('');
  const [payFee, setPayFee] = useState('0');
  const [payWithhold, setPayWithhold] = useState('0');
  const [payEvidence, setPayEvidence] = useState('');

  const [expCat, setExpCat] = useState('software');
  const [expDesc, setExpDesc] = useState('');
  const [expAmt, setExpAmt] = useState('');
  const [expCur, setExpCur] = useState('USD');
  const [expDate, setExpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expDealId, setExpDealId] = useState('');

  const [taxName, setTaxName] = useState('');
  const [taxPct, setTaxPct] = useState('');
  const [taxJur, setTaxJur] = useState('');
  const [taxFrom, setTaxFrom] = useState(() => new Date().toISOString().slice(0, 10));

  async function createInvoice(e: React.FormEvent) {
    e.preventDefault();
    try {
      const lineItems = lines.map((l) => ({
        description: l.description.trim(),
        quantity: Number(l.quantity),
        unitAmountMinor: toMinor(l.unitAmount)
      }));
      await apiFetch('/v2/commercial/invoices', {
        method: 'POST',
        json: {
          dealId: invDealId || undefined,
          customerName: customerName.trim(),
          customerEmail: customerEmail.trim() || undefined,
          contractRef: contractRef.trim() || undefined,
          milestoneRef: milestoneRef.trim() || undefined,
          currency: currency.trim().toUpperCase(),
          lineItems,
          taxRateId: taxRateId || undefined,
          dueDate,
          paymentProvider: provider,
          paymentInstructions: instructions.trim(),
          paymentUrl: paymentUrl.trim() || undefined,
          terms: terms.trim() || undefined
        }
      });
      setCustomerName(''); setCustomerEmail(''); setContractRef(''); setMilestoneRef('');
      setInstructions(''); setPaymentUrl(''); setTerms(''); setTaxRateId('');
      setLines([{ description: '', quantity: '1', unitAmount: '' }]);
      setShowNewInv(false);
      await onRefresh();
      onNotice('Draft invoice created. Approve before issuing.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to create invoice', true);
    }
  }

  async function actInvoice(id: string, action: 'approve' | 'issue') {
    try {
      await apiFetch(`/v2/commercial/invoices/${id}/${action}`, { method: 'POST' });
      await onRefresh();
      onNotice(action === 'approve' ? 'Invoice approved.' : 'Invoice issued.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : `Failed to ${action} invoice`, true);
    }
  }

  async function recordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payInv) return;
    try {
      await apiFetch(`/v2/commercial/invoices/${payInv._id}/payments`, {
        method: 'POST',
        json: {
          provider: payProvider,
          reference: payRef.trim(),
          grossMinor: toMinor(payGross),
          processingFeeMinor: toMinor(payFee || '0'),
          withholdingMinor: toMinor(payWithhold || '0'),
          kind: payKind,
          evidenceRef: payEvidence.trim() || undefined
        }
      });
      setPayInv(null); setPayRef(''); setPayGross(''); setPayFee('0'); setPayWithhold('0'); setPayEvidence('');
      await onRefresh();
      onNotice(`${payKind === 'refund' ? 'Refund' : 'Payment'} recorded.`);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to record payment', true);
    }
  }

  async function addExpense(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/v2/commercial/expenses', {
        method: 'POST',
        json: {
          dealId: expDealId || undefined,
          category: expCat.trim(),
          description: expDesc.trim(),
          amount: { minor: toMinor(expAmt), currency: expCur.trim().toUpperCase() },
          incurredAt: expDate
        }
      });
      setExpDesc(''); setExpAmt(''); setExpDealId('');
      await onRefresh();
      onNotice('Expense recorded.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to record expense', true);
    }
  }

  async function addTaxRate(e: React.FormEvent) {
    e.preventDefault();
    try {
      const bps = Math.round(Number(taxPct) * 100);
      await apiFetch('/v2/commercial/tax-rates', {
        method: 'POST',
        json: { name: taxName.trim(), basisPoints: bps, jurisdiction: taxJur.trim(), effectiveFrom: taxFrom }
      });
      setTaxName(''); setTaxPct(''); setTaxJur('');
      await onRefresh();
      onNotice('Effective-dated tax rate saved.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to save tax rate', true);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 22, marginBottom: 26 }}>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0 }}>Invoices ({finance.invoices.length})</h2>
          <button type="button" className="btn btn-primary" onClick={() => setShowNewInv((v) => !v)}>
            {showNewInv ? 'Close' : <><Plus size={14} /> New draft invoice</>}
          </button>
        </div>

        {showNewInv && (
          <form onSubmit={createInvoice} className="panel panel-pad" style={{ marginBottom: 16 }}>
            <h2 style={{ fontSize: 16 }}>Create draft invoice</h2>
            <div className="row-sub" style={{ marginBottom: 12 }}>
              Uses your verified legal identity status. Unverified entity suffixes (LLC, Inc., Private Limited) are withheld automatically.
            </div>
            <div className="form-grid-2">
              <div className="field"><label>Customer name</label><input required value={customerName} onChange={(e) => setCustomerName(e.target.value)} /></div>
              <div className="field"><label>Customer email</label><input type="email" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} /></div>
              <div className="field">
                <label>Linked opportunity (optional)</label>
                <select value={invDealId} onChange={(e) => setInvDealId(e.target.value)}>
                  <option value="">None</option>
                  {deals.map((d) => <option key={d._id} value={d._id}>{d.title}</option>)}
                </select>
              </div>
              <div className="field"><label>Currency</label><input maxLength={3} required value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} /></div>
              <div className="field"><label>Contract reference</label><input value={contractRef} onChange={(e) => setContractRef(e.target.value)} /></div>
              <div className="field"><label>Milestone reference</label><input value={milestoneRef} onChange={(e) => setMilestoneRef(e.target.value)} /></div>
              <div className="field"><label>Due date</label><input type="date" required value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></div>
              <div className="field">
                <label>Effective-dated tax rate</label>
                <select value={taxRateId} onChange={(e) => setTaxRateId(e.target.value)}>
                  <option value="">None (0%)</option>
                  {finance.taxRates.filter((t) => t.active).map((t) => (
                    <option key={t._id} value={t._id}>{t.name} ({(t.basisPoints / 100).toFixed(2)}% · {t.jurisdiction})</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Payment provider</label>
                <select value={provider} onChange={(e) => setProvider(e.target.value as ProviderId)}>
                  {finance.providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </div>
              <div className="field"><label>Authorized HTTPS payment link (optional)</label><input type="url" value={paymentUrl} onChange={(e) => setPaymentUrl(e.target.value)} placeholder="https://..." /></div>
            </div>

            <div style={{ display: 'grid', gap: 8, marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <b style={{ fontSize: 13 }}>Line items</b>
                <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 10px' }} onClick={() => setLines((prev) => [...prev, { description: '', quantity: '1', unitAmount: '' }])}>
                  <Plus size={12} /> Add line
                </button>
              </div>
              {lines.map((l, idx) => (
                <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 90px 120px auto', gap: 8, alignItems: 'center' }}>
                  <input required placeholder="Service description" value={l.description} onChange={(e) => setLines((prev) => prev.map((x, i) => i === idx ? { ...x, description: e.target.value } : x))} />
                  <input required type="number" min="0.01" step="0.01" placeholder="Qty" value={l.quantity} onChange={(e) => setLines((prev) => prev.map((x, i) => i === idx ? { ...x, quantity: e.target.value } : x))} />
                  <input required type="number" min="0" step="0.01" placeholder="Unit price" value={l.unitAmount} onChange={(e) => setLines((prev) => prev.map((x, i) => i === idx ? { ...x, unitAmount: e.target.value } : x))} />
                  {lines.length > 1 && (
                    <button type="button" className="btn btn-danger" style={{ minHeight: 32, padding: '4px 8px' }} onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}>
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="field"><label>Payment instructions</label><textarea required rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Bank/SWIFT, Payoneer receiving instructions, or Upwork milestone reference." /></div>
            <div className="field"><label>Terms (optional)</label><input value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="e.g. Net 14 days from invoice date" /></div>
            <button type="submit" className="btn btn-primary">Create draft invoice</button>
          </form>
        )}

        <div className="panel table-wrap">
          <table className="data-table">
            <thead><tr><th>Invoice</th><th>Customer</th><th>Total</th><th>Paid / Net</th><th>Balance</th><th>Due</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {finance.invoices.length === 0 ? (
                <tr><td colSpan={8} className="row-sub">No invoices yet.</td></tr>
              ) : finance.invoices.map((inv) => (
                <tr key={inv._id}>
                  <td><b>{inv.invoiceNumber}</b></td>
                  <td>{inv.customerName}</td>
                  <td className="tabular">{fmtExact(inv.totalMinor, inv.currency)}</td>
                  <td className="tabular">
                    {fmtExact(inv.paidMinor, inv.currency)}
                    <div className="row-sub">Net {fmtExact(inv.netReceivedMinor, inv.currency)} · Fee {fmtExact(inv.processingFeeMinor, inv.currency)} · Tax WH {fmtExact(inv.withholdingMinor, inv.currency)}</div>
                  </td>
                  <td className="tabular">{fmtExact(inv.balanceMinor, inv.currency)}</td>
                  <td className="tabular">{inv.dueDate}</td>
                  <td>
                    <span className={`pill ${inv.status === 'paid' ? 'ok' : inv.overdue || inv.status === 'refunded' ? 'bad' : 'warn'}`}>
                      {inv.overdue ? 'overdue' : inv.status.replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <a className="btn" style={{ minHeight: 28, padding: '2px 8px' }} href={`/v2/commercial/invoices/${inv._id}/pdf`} target="_blank" rel="noreferrer">
                      <Download size={12} /> PDF
                    </a>
                    {inv.status === 'draft' && (
                      <button type="button" className="btn btn-primary" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => void actInvoice(inv._id, 'approve')}>Approve</button>
                    )}
                    {inv.status === 'approved' && (
                      <button type="button" className="btn btn-primary" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => void actInvoice(inv._id, 'issue')}>Issue</button>
                    )}
                    {['issued', 'partially_paid', 'paid'].includes(inv.status) && (
                      <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => { setPayInv(inv); setPayProvider(inv.paymentProvider); setPayKind(inv.balanceMinor === 0 ? 'refund' : 'payment'); setPayGross((inv.balanceMinor / 100).toFixed(2)); }}>
                        {inv.balanceMinor === 0 ? 'Refund' : 'Record payment'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {payInv && (
          <form onSubmit={recordPayment} className="panel panel-pad" style={{ marginTop: 14, borderColor: '#c9c2fa' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Record {payKind} — {payInv.invoiceNumber} ({payInv.currency})</h2>
              <button type="button" className="btn" onClick={() => setPayInv(null)}>Cancel</button>
            </div>
            <div className="form-grid-2">
              <div className="field">
                <label>Type</label>
                <select value={payKind} onChange={(e) => setPayKind(e.target.value as 'payment' | 'refund')}>
                  <option value="payment">Payment received</option>
                  <option value="refund">Refund / reversal</option>
                </select>
              </div>
              <div className="field">
                <label>Provider</label>
                <select value={payProvider} onChange={(e) => setPayProvider(e.target.value as ProviderId)}>
                  {finance.providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </div>
              <div className="field"><label>Gross amount ({payInv.currency})</label><input required type="number" min="0.01" step="0.01" value={payGross} onChange={(e) => setPayGross(e.target.value)} /></div>
              <div className="field"><label>Processing fee ({payInv.currency})</label><input type="number" min="0" step="0.01" value={payFee} onChange={(e) => setPayFee(e.target.value)} /></div>
              <div className="field"><label>Tax withholding ({payInv.currency})</label><input type="number" min="0" step="0.01" value={payWithhold} onChange={(e) => setPayWithhold(e.target.value)} /></div>
              <div className="field"><label>Reference / transaction ID</label><input required value={payRef} onChange={(e) => setPayRef(e.target.value)} /></div>
            </div>
            <div className="field"><label>Evidence reference (bank slip / statement ref)</label><input value={payEvidence} onChange={(e) => setPayEvidence(e.target.value)} /></div>
            <button type="submit" className="btn btn-primary">Verify &amp; record {payKind}</button>
          </form>
        )}
      </div>

      <div className="today-grid">
        <div className="panel panel-pad">
          <h2>Expenses ({finance.expenses.length})</h2>
          <table className="data-table" style={{ marginBottom: 14 }}>
            <thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Amount</th></tr></thead>
            <tbody>
              {finance.expenses.length === 0 ? (
                <tr><td colSpan={4} className="row-sub">No expenses recorded yet.</td></tr>
              ) : finance.expenses.map((ex) => (
                <tr key={ex._id}>
                  <td className="tabular">{ex.incurredAt}</td>
                  <td>{ex.category}</td>
                  <td>{ex.description}</td>
                  <td className="tabular">{fmtExact(ex.amount.minor, ex.amount.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <form onSubmit={addExpense} style={{ display: 'grid', gap: 10 }}>
            <div className="form-grid-2">
              <div className="field" style={{ marginBottom: 0 }}><label>Category</label><input required value={expCat} onChange={(e) => setExpCat(e.target.value)} /></div>
              <div className="field" style={{ marginBottom: 0 }}><label>Date</label><input required type="date" value={expDate} onChange={(e) => setExpDate(e.target.value)} /></div>
              <div className="field" style={{ marginBottom: 0 }}><label>Amount</label><input required type="number" min="0.01" step="0.01" value={expAmt} onChange={(e) => setExpAmt(e.target.value)} /></div>
              <div className="field" style={{ marginBottom: 0 }}><label>Currency</label><input required maxLength={3} value={expCur} onChange={(e) => setExpCur(e.target.value.toUpperCase())} /></div>
            </div>
            <div className="field" style={{ marginBottom: 0 }}><label>Description</label><input required value={expDesc} onChange={(e) => setExpDesc(e.target.value)} /></div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label>Linked opportunity (optional)</label>
              <select value={expDealId} onChange={(e) => setExpDealId(e.target.value)}>
                <option value="">Overhead / General</option>
                {deals.map((d) => <option key={d._id} value={d._id}>{d.title}</option>)}
              </select>
            </div>
            <button type="submit" className="btn btn-primary" style={{ justifySelf: 'start' }}>Add expense</button>
          </form>
        </div>

        <div className="panel panel-pad">
          <h2>Effective-dated tax rates ({finance.taxRates.length})</h2>
          <div className="row-sub" style={{ marginBottom: 10 }}>No tax rate is hardcoded. Configure and review jurisdiction rates with explicit effective dates.</div>
          <table className="data-table" style={{ marginBottom: 14 }}>
            <thead><tr><th>Name</th><th>Rate</th><th>Jurisdiction</th><th>Effective</th></tr></thead>
            <tbody>
              {finance.taxRates.length === 0 ? (
                <tr><td colSpan={4} className="row-sub">No tax rates configured.</td></tr>
              ) : finance.taxRates.map((t) => (
                <tr key={t._id}>
                  <td>{t.name}</td>
                  <td className="tabular">{(t.basisPoints / 100).toFixed(2)}%</td>
                  <td>{t.jurisdiction}</td>
                  <td className="tabular">{t.effectiveFrom}{t.effectiveTo ? ` → ${t.effectiveTo}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <form onSubmit={addTaxRate} style={{ display: 'grid', gap: 10 }}>
            <div className="form-grid-2">
              <div className="field" style={{ marginBottom: 0 }}><label>Rate name</label><input required value={taxName} onChange={(e) => setTaxName(e.target.value)} placeholder="e.g. Export withholding" /></div>
              <div className="field" style={{ marginBottom: 0 }}><label>Rate (%)</label><input required type="number" min="0" max="100" step="0.01" value={taxPct} onChange={(e) => setTaxPct(e.target.value)} placeholder="e.g. 0 or 5" /></div>
              <div className="field" style={{ marginBottom: 0 }}><label>Jurisdiction</label><input required value={taxJur} onChange={(e) => setTaxJur(e.target.value)} placeholder="e.g. PK / US / UK" /></div>
              <div className="field" style={{ marginBottom: 0 }}><label>Effective from</label><input required type="date" value={taxFrom} onChange={(e) => setTaxFrom(e.target.value)} /></div>
            </div>
            <button type="submit" className="btn btn-primary" style={{ justifySelf: 'start' }}>Add tax rate</button>
          </form>
        </div>
      </div>
    </div>
  );
}
