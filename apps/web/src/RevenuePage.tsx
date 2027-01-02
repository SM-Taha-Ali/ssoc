import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, formatMoney } from './api';
import { TablePageSkeleton } from './Skeletons';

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

  const { data, isLoading } = useQuery({
    queryKey: ['revenue'],
    queryFn: () => apiFetch<RevenueData>('/v2/revenue')
  });

  async function addAttr(e: React.FormEvent) {
    e.preventDefault();
    setErrMsg(''); setMsg('');
    try {
      await apiFetch('/v2/revenue/attributions', {
        method: 'POST',
        json: { dealId, memberId, role, sourcedBy, optInAgreement: optIn, entitlementNote: note.trim() || undefined }
      });
      setNote(''); setOptIn(false); setMsg('Attribution recorded.');
      await qc.invalidateQueries({ queryKey: ['revenue'] });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to record attribution');
    }
  }

  if (isLoading || !data) return <TablePageSkeleton rows={4} cards={3} />;
  const fmtList = (arr: Array<{ minor: number; currency: string }>) =>
    arr.length === 0 ? '—' : arr.map((m) => formatMoney(m)).join(' · ');

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Revenue &amp; Attribution</h1>
          <div className="row-sub">
            {data.scope === 'organization'
              ? 'Currencies are reported separately. Only human-verified cleared payments count as collected revenue.'
              : 'Showing your own authorized attribution records only.'}
          </div>
        </div>
      </div>

      {msg && <div className="alert ok" role="status">{msg}</div>}
      {errMsg && <div className="alert bad" role="alert">{errMsg}</div>}

      {data.scope === 'organization' && (
        <div className="stats-row" style={{ marginBottom: 22 }}>
          <div className="stat-card"><div className="label">Verified collected</div><div className="value tabular">{fmtList(data.collectedByCurrency)}</div></div>
          <div className="stat-card"><div className="label">Pending verification</div><div className="value tabular">{fmtList(data.pendingByCurrency)}</div></div>
          <div className="stat-card"><div className="label">Reversed / refunded</div><div className="value tabular">{fmtList(data.reversedByCurrency)}</div></div>
          <div className="stat-card"><div className="label">Handoffs tracked</div><div className="value tabular">{data.handoffs.length}</div></div>
        </div>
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

      {data.scope === 'organization' && (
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
