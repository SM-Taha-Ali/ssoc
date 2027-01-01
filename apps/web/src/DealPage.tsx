import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { apiFetch, formatMoney, humanizeSummary, initials, stageColor, stageLabel, uuid } from './api';

export function DealPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'overview' | 'thread' | 'files' | 'commercial' | 'history'>('overview');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['deal', id],
    queryFn: () => apiFetch<{
      deal: { _id: string; companyId: string; title: string; stage: string; version: number; nextActionText?: string; dueAt?: string; estimatedAmount?: { minor: number; currency: string }; hypothesis?: string; counterevidence?: string; validationQuestion?: string; source: string; qualification?: { result: string; reason: string; route: string; transaction: string; alternative: string } };
      company: { _id: string; name: string; canonicalDomain?: string; suppressed?: boolean } | null;
      contacts: Array<{ _id: string; name: string; role?: string; email?: string }>;
      evidence: Array<{ _id: string; source: string; claim: string; provenance: string; limitation: string }>;
      inbound: Array<{ _id: string; at: string; from: string; body: string; category: string; channel: string }>;
      drafts: Array<{ _id: string; purpose: string; destination: string; body: string; reviewState: string; version: number }>;
      attempts: Array<{ _id: string; state: string; destination: string; channel: string; providerRef?: string; version: number }>;
      assets: Array<{ _id: string; title: string; kind: string; state: string; synthetic: boolean; visibility: string; version: number; locator?: string }>;
      terms: Array<{ _id: string; mode: string; scope: string; exclusions: string; state: string; total: { minor: number; currency: string }; firstDue: { minor: number; currency: string } }>;
      payments: Array<{ _id: string; amount: { minor: number; currency: string }; provider: string; reference: string; status: string }>;
      handoff: { _id: string; state: string; deliveryOwner: string; slackRef?: string; clickupRef?: string; missing: string[] } | null;
      events: Array<{ _id: string; type: string; summary: string; at: string; actorMemberId: string }>;
    }>(`/v2/deals/${id}`)
  });

  async function verifyPayment(p: { _id: string; amount: { minor: number; currency: string } }) {
    setMsg(null);
    try {
      await apiFetch(`/v2/payments/${p._id}/verify`, {
        method: 'POST',
        json: { receiptRef: `manual_rcpt_${Date.now()}`, amount: p.amount, verifiedAt: new Date().toISOString(), requestKey: uuid() }
      });
      setMsg({ kind: 'ok', text: 'Payment independently verified.' });
      await qc.invalidateQueries({ queryKey: ['deal', id] });
    } catch (ex) {
      setMsg({ kind: 'bad', text: ex instanceof Error ? ex.message : 'Verification failed' });
    }
  }

  async function reconcileAttempt(a: { _id: string; version: number }, outcome: 'confirmed' | 'failed') {
    setMsg(null);
    try {
      await apiFetch(`/v2/attempts/${a._id}/reconcile`, {
        method: 'POST',
        json: {
          outcome,
          ...(outcome === 'confirmed' ? { providerRef: `human_checked_${Date.now()}` } : {}),
          expectedVersion: a.version,
          requestKey: uuid()
        }
      });
      setMsg({ kind: 'ok', text: `Attempt reconciled as ${outcome}.` });
      await qc.invalidateQueries({ queryKey: ['deal', id] });
    } catch (ex) {
      setMsg({ kind: 'bad', text: ex instanceof Error ? ex.message : 'Reconciliation failed' });
    }
  }

  if (isLoading) return <div className="page"><p className="row-sub">Loading opportunity…</p></div>;
  if (error || !data) {
    return (
      <div className="page">
        <div className="alert bad">{error instanceof Error ? error.message : 'Opportunity not found'}</div>
        <Link to="/pipeline" className="btn"><ArrowLeft size={14} /> Back to pipeline</Link>
      </div>
    );
  }

  const { deal, company, contacts, evidence, inbound, drafts, attempts, assets, terms, payments, handoff, events } = data;
  const activeDraft = drafts.find((d) => d.reviewState === 'pending');

  return (
    <main className="page">
      <div style={{ marginBottom: 12 }}>
        <Link to="/pipeline" className="row-sub" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <ArrowLeft size={13} /> Pipeline
        </Link>
      </div>

      <div className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span className="initials org" style={{ width: 40, height: 40, fontSize: 15 }}>{initials(company?.name ?? deal.title)}</span>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h1>{company?.name ?? deal.title}</h1>
              <span className="badge"><span className={`dot ${stageColor(deal.stage)}`} />{stageLabel(deal.stage)}</span>
              {company?.suppressed && <span className="pill bad">Suppressed</span>}
            </div>
            <div className="row-sub">{deal.title} · rev v{deal.version}</div>
          </div>
        </div>
        {activeDraft && (
          <Link to={`/today/reviews/${activeDraft._id}`} className="btn btn-primary">Review draft →</Link>
        )}
      </div>

      {msg && <div className={`alert ${msg.kind}`} role="status">{msg.text}</div>}

      <div className="tabs" role="tablist">
        {(['overview', 'thread', 'files', 'commercial', 'history'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={`tab${tab === t ? ' active' : ''}`} onClick={() => setTab(t)}>
            {t === 'thread' ? 'Conversations' : t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="today-grid">
          <div>
            <h2>Commercial summary</h2>
            <p style={{ marginTop: 0 }}>{deal.qualification?.transaction ?? deal.hypothesis ?? deal.title}</p>
            {deal.nextActionText && (
              <div className="panel panel-pad" style={{ background: 'var(--selected)', borderColor: '#d9d4fc', margin: '16px 0' }}>
                <b style={{ color: 'var(--primary)' }}>Next move</b>
                <p style={{ margin: '4px 0 0' }}>{deal.nextActionText}</p>
                {deal.counterevidence && (
                  <p className="row-sub" style={{ marginTop: 8 }}>Counterevidence: {deal.counterevidence}</p>
                )}
              </div>
            )}
            <h2>Evidence ({evidence.length})</h2>
            <div className="row-list">
              {evidence.length === 0 ? <div className="row-sub">No evidence recorded yet.</div> : evidence.map((ev) => (
                <div key={ev._id} style={{ padding: '12px 0', borderBottom: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <span>{ev.claim}</span>
                    <span className={`pill ${ev.provenance === 'independently_verified' ? 'ok' : ''}`}>{ev.provenance.replace(/_/g, ' ')}</span>
                  </div>
                  <div className="row-sub" style={{ marginTop: 4 }}>
                    <a href={ev.source} target="_blank" rel="noreferrer">{ev.source} <ExternalLink size={11} /></a> · {ev.limitation}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="panel panel-pad">
              <h2>Deal details</h2>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, fontSize: 13 }}>
                <span className="row-sub">Estimated value</span><b className="tabular">{formatMoney(deal.estimatedAmount)}</b>
                <span className="row-sub">Stage</span><span>{stageLabel(deal.stage)}</span>
                <span className="row-sub">Route</span><span>{deal.qualification?.route ?? '—'}</span>
                <span className="row-sub">Company</span>
                <Link to={`/companies/${deal.companyId}`}>{company?.name ?? deal.companyId}</Link>
              </div>
            </div>
            <div className="panel panel-pad">
              <h2>Contacts</h2>
              {contacts.length === 0 ? <div className="row-sub">No contacts linked.</div> : contacts.map((c) => (
                <div key={c._id} style={{ padding: '6px 0' }}>
                  <div className="row-title">{c.name}</div>
                  <div className="row-sub">{c.role}{c.email ? ` · ${c.email}` : ''}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'thread' && (
        <div className="row-list">
          {inbound.map((m) => (
            <div key={m._id} className="panel panel-pad" style={{ marginBottom: 12 }}>
              <div className="row-sub"><b>Inbound ({m.category})</b> · {m.from} · {new Date(m.at).toLocaleString()}</div>
              <p style={{ margin: '8px 0 0', whiteSpace: 'pre-wrap' }}>{m.body}</p>
            </div>
          ))}
          {attempts.map((a) => (
            <div key={a._id} className="panel panel-pad" style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <span className="row-sub"><b>Outbound attempt</b> → {a.destination} ({a.channel})</span>
                <span className={`pill ${a.state === 'confirmed' ? 'ok' : a.state === 'unknown' ? 'bad' : 'warn'}`}>{a.state}</span>
              </div>
              {a.state === 'unknown' && (
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <button className="btn btn-primary" onClick={() => void reconcileAttempt(a, 'confirmed')}>Mark confirmed (verified)</button>
                  <button className="btn btn-danger" onClick={() => void reconcileAttempt(a, 'failed')}>Mark failed</button>
                </div>
              )}
            </div>
          ))}
          {inbound.length === 0 && attempts.length === 0 && <div className="row-sub">No messages or dispatch attempts yet.</div>}
        </div>
      )}

      {tab === 'files' && (
        <div className="row-list">
          {assets.length === 0 ? <div className="row-sub">No demo or document assets registered.</div> : assets.map((a) => (
            <div key={a._id} className="panel panel-pad" style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div className="row-title">{a.title} <span className="row-sub">v{a.version}</span></div>
                <div className="row-sub">{a.kind} · {a.synthetic ? 'Synthetic simulation' : 'Real'} · {a.visibility}</div>
              </div>
              <span className={`pill ${a.state === 'ready' ? 'ok' : 'warn'}`}>{a.state}</span>
            </div>
          ))}
        </div>
      )}

      {tab === 'commercial' && (
        <div style={{ display: 'grid', gap: 20 }}>
          <div className="panel panel-pad">
            <h2>Scope &amp; terms revisions ({terms.length})</h2>
            {terms.length === 0 ? <div className="row-sub">No scope terms recorded yet.</div> : terms.map((t) => (
              <div key={t._id} style={{ padding: '12px 0', borderBottom: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <b>{t.mode} · {formatMoney(t.total)} (first due {formatMoney(t.firstDue)})</b>
                  <span className={`pill ${t.state === 'accepted' ? 'ok' : 'warn'}`}>{t.state}</span>
                </div>
                <div className="row-sub" style={{ marginTop: 4 }}>{t.scope} — Exclusions: {t.exclusions}</div>
              </div>
            ))}
          </div>

          <div className="panel panel-pad">
            <h2>Payments ({payments.length})</h2>
            {payments.length === 0 ? <div className="row-sub">No payment reports recorded.</div> : payments.map((p) => (
              <div key={p._id} style={{ padding: '12px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <b className="tabular">{formatMoney(p.amount)}</b> <span className="row-sub">· {p.provider} / {p.reference}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className={`pill ${p.status === 'verified' ? 'ok' : p.status === 'reversed' ? 'bad' : 'warn'}`}>{p.status}</span>
                  {p.status === 'pending' && (
                    <button type="button" className="btn btn-primary" onClick={() => void verifyPayment(p)}>Verify funds</button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="panel panel-pad">
            <h2>Delivery handoff</h2>
            {!handoff ? (
              <div className="row-sub">Handoff opens after verified Won status.</div>
            ) : (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                  <b>Owner: {handoff.deliveryOwner}</b>
                  <span className={`pill ${handoff.state === 'complete' ? 'ok' : 'warn'}`}>{handoff.state}</span>
                </div>
                <div className="row-sub">Slack: {handoff.slackRef ?? 'Missing'} · ClickUp: {handoff.clickupRef ?? 'Missing'}</div>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'history' && (
        <div className="panel panel-pad">
          {events.map((e) => (
            <div key={e._id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <div>
                <div style={{ fontWeight: 550 }}>{humanizeSummary(e.summary)}</div>
                <div className="row-sub">{e.type.replace(/\./g, ' · ')}</div>
              </div>
              <span className="row-sub tabular" style={{ whiteSpace: 'nowrap' }}>{new Date(e.at).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
