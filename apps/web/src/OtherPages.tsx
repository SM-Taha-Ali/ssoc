import React, { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, Plus } from 'lucide-react';
import { apiFetch, formatMoney, humanizeSummary, initials, stageColor, stageLabel, uuid } from './api';
import { ConnectedAgentsTab, type GrantRecord } from './ConnectedAgentsTab';
import { CardsSkeleton, DetailSkeleton, SettingsSkeleton, TablePageSkeleton } from './Skeletons';
import {
  CapacityFormCard,
  CommercialPolicyTab,
  EmailDeliveryTab,
  LegalIdentityTab,
  OrganizationTab,
  ProofLibraryTab,
  ServicesOffersTab,
  type ConfigProposalRecord,
  type OrgSettingsDoc
} from './SettingsPanels';

export function CompanyPage() {
  const { id } = useParams();
  const { data, isLoading, error } = useQuery({
    queryKey: ['company', id],
    queryFn: () => apiFetch<{
      company: { _id: string; name: string; canonicalDomain?: string; aliases: string[]; suppressed: boolean; suppressionReason?: string };
      contacts: Array<{ _id: string; name: string; role?: string; email?: string }>;
      deals: Array<{ _id: string; title: string; stage: string; nextActionText?: string }>;
    }>(`/v2/companies/${id}`)
  });
  if (isLoading) return <DetailSkeleton />;
  if (error || !data) return <div className="page"><div className="alert bad">Company not found</div></div>;

  return (
    <main className="page">
      <div className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span className="initials org" style={{ width: 40, height: 40 }}>{initials(data.company.name)}</span>
          <div>
            <h1>{data.company.name}</h1>
            <div className="row-sub">{data.company.canonicalDomain ?? 'No canonical domain'}</div>
          </div>
        </div>
        {data.company.suppressed && <span className="pill bad">Suppressed: {data.company.suppressionReason}</span>}
      </div>
      <div className="today-grid">
        <div className="panel panel-pad">
          <h2>Opportunities ({data.deals.length})</h2>
          {data.deals.map((d) => (
            <Link key={d._id} to={`/deals/${d._id}`} className="row-item">
              <span className="initials org">{initials(d.title)}</span>
              <div><div className="row-title">{d.title}</div><div className="row-sub">{d.nextActionText ?? d.stage}</div></div>
              <span className="badge"><span className={`dot ${stageColor(d.stage)}`} />{stageLabel(d.stage)}</span>
            </Link>
          ))}
        </div>
        <div className="panel panel-pad">
          <h2>Contacts ({data.contacts.length})</h2>
          {data.contacts.length === 0 ? <div className="row-sub">No contacts yet.</div> : data.contacts.map((c) => (
            <div key={c._id} style={{ padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
              <div className="row-title">{c.name}</div>
              <div className="row-sub">{c.role}{c.email ? ` · ${c.email}` : ''}</div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}

interface CampaignRow {
  _id: string;
  name: string;
  market: string;
  segment: string;
  route: string;
  active: boolean;
  status?: 'draft' | 'pending_review' | 'active' | 'paused' | 'ended' | 'archived';
  budgetMinutes: number;
  stopRule: string;
  offer?: string;
  buyerRole?: string;
  objective?: string;
  targetBuyers?: string;
  sourceStrategy?: string;
  qualificationReasoning?: string;
  experiments?: string;
  version?: number;
}

export function ResearchPage() {
  const qc = useQueryClient();
  const [showNew, setShowNew] = useState(false);
  const [editing, setEditing] = useState<CampaignRow | null>(null);
  const [historyCamp, setHistoryCamp] = useState<{ name: string; history: Array<{ version: number; status: string; summary: string; at: string }> } | null>(null);
  const [name, setName] = useState('');
  const [market, setMarket] = useState('');
  const [segment, setSegment] = useState('');
  const [buyerRole, setBuyerRole] = useState('Operations / Delivery Lead');
  const [offer, setOffer] = useState('');
  const [objective, setObjective] = useState('');
  const [targetBuyers, setTargetBuyers] = useState('');
  const [sourceStrategy, setSourceStrategy] = useState('');
  const [qualReasoning, setQualReasoning] = useState('');
  const [experiments, setExperiments] = useState('');
  const [route, setRoute] = useState('email');
  const [budgetMinutes, setBudgetMinutes] = useState(60);
  const [stopRule, setStopRule] = useState('Stop after 15 verified contacts with 0 positive replies');
  const [errMsg, setErrMsg] = useState('');
  const [okMsg, setOkMsg] = useState('');

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['research'],
    queryFn: () => apiFetch<{
      studies: Array<{ _id: string; question: string; date: string; contrary: string; decision: string; revisit: string; results: Array<{ market: string; channel: string; sample: number; eligible: number; unknown: number; costMinutes: number; recommendation: string }> }>;
      plans: Array<{
        _id: string; market: string; segment: string; offer: string; route: string; budgetMinutes: number; stopRule: string; status: string;
        reasoning?: {
          whyMarket?: string; whySegment?: string; buyingSignals?: string; commercialOpportunity?: string;
          competitiveEnvironment?: string; recommendedOffer?: string; acquisitionChannels?: string[];
          risksAndAssumptions?: string; sources?: string[]; evaluationCriteria?: string;
        };
      }>;
      campaigns: CampaignRow[];
    }>('/v2/research')
  });

  function resetForm() {
    setName(''); setMarket(''); setSegment(''); setBuyerRole('Operations / Delivery Lead');
    setOffer(''); setObjective(''); setTargetBuyers(''); setSourceStrategy('');
    setQualReasoning(''); setExperiments(''); setRoute('email'); setBudgetMinutes(60);
    setStopRule('Stop after 15 verified contacts with 0 positive replies');
    setEditing(null);
  }

  function startEdit(c: CampaignRow) {
    setEditing(c);
    setName(c.name); setMarket(c.market); setSegment(c.segment);
    setBuyerRole(c.buyerRole ?? ''); setOffer(c.offer ?? '');
    setObjective(c.objective ?? ''); setTargetBuyers(c.targetBuyers ?? '');
    setSourceStrategy(c.sourceStrategy ?? ''); setQualReasoning(c.qualificationReasoning ?? '');
    setExperiments(c.experiments ?? ''); setRoute(c.route);
    setBudgetMinutes(c.budgetMinutes); setStopRule(c.stopRule);
    setShowNew(true);
  }

  async function decidePlan(id: string, decision: 'activated' | 'rejected') {
    setErrMsg('');
    try {
      await apiFetch(`/v2/campaign-plans/${id}/decision`, {
        method: 'POST',
        json: { decision, requestKey: uuid() }
      });
      setOkMsg(`Campaign plan ${decision}.`);
      await qc.invalidateQueries({ queryKey: ['research'] });
      await qc.invalidateQueries({ queryKey: ['today'] });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to update campaign plan');
    }
  }

  async function transitionCamp(id: string, action: 'submit_review' | 'approve' | 'activate' | 'pause' | 'resume' | 'archive') {
    setErrMsg(''); setOkMsg('');
    try {
      await apiFetch(`/v2/workspaces/campaigns/${id}/transition`, { method: 'POST', json: { action } });
      setOkMsg(`Campaign updated (${action.replace(/_/g, ' ')}).`);
      await qc.invalidateQueries({ queryKey: ['research'] });
      await qc.invalidateQueries({ queryKey: ['today'] });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to transition campaign');
    }
  }

  async function viewHistory(c: CampaignRow) {
    try {
      const res = await apiFetch<{ name: string; history: Array<{ version: number; status: string; summary: string; at: string }> }>(`/v2/workspaces/campaigns/${c._id}/history`);
      setHistoryCamp(res);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to load campaign history');
    }
  }

  async function submitCampaign(mode: 'draft' | 'active') {
    setErrMsg(''); setOkMsg('');
    const payload = {
      name: name.trim(),
      market: market.trim(),
      segment: segment.trim(),
      buyerRole: buyerRole.trim(),
      offer: offer.trim(),
      objective: objective.trim() || undefined,
      targetBuyers: targetBuyers.trim() || undefined,
      sourceStrategy: sourceStrategy.trim() || undefined,
      qualificationReasoning: qualReasoning.trim() || undefined,
      experiments: experiments.trim() || undefined,
      route: route.trim(),
      budgetMinutes: Number(budgetMinutes),
      stopRule: stopRule.trim()
    };
    try {
      if (editing) {
        await apiFetch(`/v2/workspaces/campaigns/${editing._id}`, { method: 'PATCH', json: payload });
        setOkMsg(`Campaign "${payload.name}" updated (version incremented).`);
      } else {
        await apiFetch('/v2/workspaces/campaigns', {
          method: 'POST',
          json: { ...payload, sourcePermissions: ['permitted_public'], status: mode, active: mode === 'active' }
        });
        setOkMsg(mode === 'active' ? 'Campaign created and activated.' : 'Campaign saved as draft.');
      }
      resetForm(); setShowNew(false);
      await qc.invalidateQueries({ queryKey: ['research'] });
      await qc.invalidateQueries({ queryKey: ['today'] });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to save campaign');
    }
  }

  if (isLoading) return <TablePageSkeleton rows={4} />;
  if (error || !data) {
    return (
      <main className="page">
        <div className="alert bad" role="alert">
          {error instanceof Error ? error.message : 'Failed to load Research & Campaigns'}
          <button type="button" className="btn" style={{ marginLeft: 12 }} onClick={() => void refetch()}>Retry</button>
        </div>
      </main>
    );
  }

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Research &amp; Campaigns</h1>
          <div className="row-sub">International market studies, draft/review campaign lifecycle, version history, and active campaigns</div>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => { if (showNew) { resetForm(); setShowNew(false); } else setShowNew(true); }}>
          {showNew ? 'Close' : <><Plus size={15} /> New campaign</>}
        </button>
      </div>

      {okMsg && <div className="alert ok" role="status">{okMsg}</div>}
      {errMsg && <div className="alert bad" role="alert">{errMsg}</div>}

      {showNew && (
        <form onSubmit={(e) => { e.preventDefault(); void submitCampaign('draft'); }} className="panel panel-pad" style={{ marginBottom: 24 }}>
          <h2>{editing ? `Edit campaign: ${editing.name}` : 'Create campaign'}</h2>
          <div className="form-grid-2">
            <div className="field"><label htmlFor="c-name">Campaign name</label><input id="c-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. US HubSpot Agencies Pilot" /></div>
            <div className="field"><label htmlFor="c-mkt">Target market / country</label><input id="c-mkt" required value={market} onChange={(e) => setMarket(e.target.value)} placeholder="e.g. United States / UK / Canada" /></div>
            <div className="field"><label htmlFor="c-seg">Customer segment</label><input id="c-seg" required value={segment} onChange={(e) => setSegment(e.target.value)} placeholder="10–80 person B2B digital agencies" /></div>
            <div className="field"><label htmlFor="c-role">Primary buyer role</label><input id="c-role" required value={buyerRole} onChange={(e) => setBuyerRole(e.target.value)} /></div>
            <div className="field"><label htmlFor="c-offer">Recommended offer</label><input id="c-offer" required value={offer} onChange={(e) => setOffer(e.target.value)} placeholder="e.g. Fixed 10h workflow pilot" /></div>
            <div className="field"><label htmlFor="c-route">Acquisition channel</label><input id="c-route" required value={route} onChange={(e) => setRoute(e.target.value)} placeholder="email, manual, partner" /></div>
            <div className="field"><label htmlFor="c-bgt">Weekly budget (minutes)</label><input id="c-bgt" type="number" min={10} required value={budgetMinutes} onChange={(e) => setBudgetMinutes(Number(e.target.value))} /></div>
            <div className="field"><label htmlFor="c-stop">Evaluation / stop rule</label><input id="c-stop" required value={stopRule} onChange={(e) => setStopRule(e.target.value)} /></div>
            <div className="field"><label>Objective</label><input value={objective} onChange={(e) => setObjective(e.target.value)} placeholder="Commercial goal for this campaign" /></div>
            <div className="field"><label>Target buyers</label><input value={targetBuyers} onChange={(e) => setTargetBuyers(e.target.value)} placeholder="Specific firmographic & role cues" /></div>
            <div className="field"><label>Source strategy</label><input value={sourceStrategy} onChange={(e) => setSourceStrategy(e.target.value)} placeholder="Permitted public sources" /></div>
            <div className="field"><label>Qualification reasoning</label><input value={qualReasoning} onChange={(e) => setQualReasoning(e.target.value)} placeholder="Contextual criteria (never keywords only)" /></div>
          </div>
          <div className="field"><label>Experiments &amp; notes</label><textarea rows={2} value={experiments} onChange={(e) => setExperiments(e.target.value)} placeholder="Hypotheses to test and compare against baseline" /></div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary">{editing ? 'Save revision' : 'Save draft'}</button>
            {!editing && (
              <button type="button" className="btn" onClick={() => void submitCampaign('active')}>Create &amp; activate campaign</button>
            )}
          </div>
        </form>
      )}

      {historyCamp && (
        <div className="panel panel-pad" style={{ marginBottom: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h2 style={{ margin: 0 }}>Version history — {historyCamp.name}</h2>
            <button type="button" className="btn" onClick={() => setHistoryCamp(null)}>Close</button>
          </div>
          {historyCamp.history.length === 0 ? (
            <div className="row-sub">No version entries recorded before this update.</div>
          ) : historyCamp.history.slice().reverse().map((h) => (
            <div key={h.version} style={{ padding: '8px 0', borderTop: '1px solid var(--border)', fontSize: 13, display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <div><b>v{h.version}</b> · <span className="pill">{h.status}</span> · {h.summary}</div>
              <span className="row-sub tabular">{new Date(h.at).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}

      <h2>Campaigns ({data?.campaigns.length ?? 0})</h2>
      <div className="panel table-wrap" style={{ marginBottom: 24 }}>
        <table className="data-table">
          <thead><tr><th>Campaign</th><th>Market</th><th>Route</th><th>Budget</th><th>Stop rule</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            {(data?.campaigns ?? []).length === 0 ? (
              <tr><td colSpan={7} className="row-sub">No campaigns configured yet. Save a draft above or ask your AI assistant to propose a market study and campaign plan.</td></tr>
            ) : (data?.campaigns ?? []).map((c) => {
              const st = c.status ?? (c.active ? 'active' : 'paused');
              return (
                <tr key={c._id}>
                  <td><b>{c.name}</b> <span className="row-sub">v{c.version ?? 1}</span><div className="row-sub">{c.segment}{c.offer ? ` · ${c.offer}` : ''}</div></td>
                  <td>{c.market}</td>
                  <td>{c.route}</td>
                  <td className="tabular">{c.budgetMinutes} min</td>
                  <td>{c.stopRule}</td>
                  <td><span className={`pill ${st === 'active' ? 'ok' : st === 'archived' ? 'bad' : 'warn'}`}>{st.replace(/_/g, ' ')}</span></td>
                  <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => startEdit(c)}>Edit</button>
                    {st === 'draft' && <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => void transitionCamp(c._id, 'submit_review')}>Submit</button>}
                    {(st === 'draft' || st === 'pending_review') && <button type="button" className="btn btn-primary" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => void transitionCamp(c._id, 'approve')}>Approve &amp; activate</button>}
                    {st === 'active' && <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => void transitionCamp(c._id, 'pause')}>Pause</button>}
                    {st === 'paused' && <button type="button" className="btn btn-primary" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => void transitionCamp(c._id, 'resume')}>Resume</button>}
                    {st !== 'archived' && <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => void transitionCamp(c._id, 'archive')}>Archive</button>}
                    <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => void apiFetch(`/v2/workspaces/campaigns/${c._id}/clone`, { method: 'POST' }).then(() => qc.invalidateQueries({ queryKey: ['research'] }))}>Clone</button>
                    <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => void viewHistory(c)}>History</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {(data?.plans ?? []).length > 0 && (
        <>
          <h2>Proposed campaign plans (owner review)</h2>
          <div style={{ display: 'grid', gap: 12, marginBottom: 24 }}>
            {data!.plans.map((p) => (
              <div key={p._id} className="panel panel-pad">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <b>{p.market} · {p.segment}</b>
                    <div className="row-sub">{p.offer} · {p.route} · {p.budgetMinutes} min · Stop: {p.stopRule}</div>
                  </div>
                  {p.status === 'pending_owner_review' ? (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn btn-primary" onClick={() => void decidePlan(p._id, 'activated')}>Activate</button>
                      <button className="btn" onClick={() => void decidePlan(p._id, 'rejected')}>Reject</button>
                    </div>
                  ) : <span className={`pill ${p.status === 'activated' ? 'ok' : 'bad'}`}>{p.status}</span>}
                </div>
                {p.reasoning && (
                  <details style={{ marginTop: 12 }}>
                    <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600, color: 'var(--primary)' }}>View full market reasoning &amp; sources</summary>
                    <div className="reasoning-grid">
                      {p.reasoning.whyMarket && <div><b>Why this market:</b> {p.reasoning.whyMarket}</div>}
                      {p.reasoning.whySegment && <div><b>Why this segment:</b> {p.reasoning.whySegment}</div>}
                      {p.reasoning.buyingSignals && <div><b>Buying signals:</b> {p.reasoning.buyingSignals}</div>}
                      {p.reasoning.commercialOpportunity && <div><b>Commercial opportunity:</b> {p.reasoning.commercialOpportunity}</div>}
                      {p.reasoning.competitiveEnvironment && <div><b>Competitive environment:</b> {p.reasoning.competitiveEnvironment}</div>}
                      {p.reasoning.recommendedOffer && <div><b>Recommended offer:</b> {p.reasoning.recommendedOffer}</div>}
                      {p.reasoning.acquisitionChannels?.length ? <div><b>Channels:</b> {p.reasoning.acquisitionChannels.join(', ')}</div> : null}
                      {p.reasoning.risksAndAssumptions && <div><b>Risks &amp; assumptions:</b> {p.reasoning.risksAndAssumptions}</div>}
                      {p.reasoning.evaluationCriteria && <div><b>Evaluation criteria:</b> {p.reasoning.evaluationCriteria}</div>}
                      {p.reasoning.sources?.length ? <div><b>Sources:</b> {p.reasoning.sources.join(' · ')}</div> : null}
                    </div>
                  </details>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      <h2>Market studies ({data?.studies.length ?? 0})</h2>
      <div style={{ display: 'grid', gap: 14 }}>
        {(data?.studies ?? []).length === 0 ? (
          <div className="panel panel-pad row-sub">No eligible studies recorded yet.</div>
        ) : (data?.studies ?? []).map((s) => (
          <div key={s._id} className="panel panel-pad">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <b>{s.question}</b>
              <span className="row-sub tabular">{s.date} · revisit {s.revisit}</span>
            </div>
            <p className="row-sub" style={{ marginTop: 6 }}>Decision: {s.decision} · Contrary evidence: {s.contrary}</p>
            <div className="table-wrap" style={{ marginTop: 12 }}>
              <table className="data-table">
                <thead><tr><th>Market</th><th>Channel</th><th>Sample</th><th>Eligible</th><th>Unknown</th><th>Minutes</th><th>Recommendation</th></tr></thead>
                <tbody>
                  {s.results.map((r, i) => (
                    <tr key={i}>
                      <td>{r.market}</td>
                      <td>{r.channel}</td>
                      <td className="tabular">{r.sample}</td>
                      <td className="tabular">{r.eligible}</td>
                      <td className="tabular">{r.unknown}</td>
                      <td className="tabular">{r.costMinutes}</td>
                      <td>{r.recommendation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}

export function CalendarPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['calendar'],
    queryFn: () => apiFetch<{
      meetings: Array<{ _id: string; dealId: string; dealTitle: string; start: string; end: string; zone: string; status: string; notes: string }>;
      providerFreshness: { source: string; status: string; lastSuccessAt?: string };
    }>('/v2/calendar')
  });
  if (isLoading) return <CardsSkeleton count={3} />;
  if (error || !data) {
    return (
      <main className="page">
        <div className="alert bad" role="alert">
          {error instanceof Error ? error.message : 'Failed to load calendar'}
          <button type="button" className="btn" style={{ marginLeft: 12 }} onClick={() => void refetch()}>Retry</button>
        </div>
      </main>
    );
  }

  const fmt = (iso: string, tz: string) =>
    new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Calendar</h1>
          <div className="row-sub">Confirmed, proposed, moved and cancelled meetings in paired timezones</div>
        </div>
        <span className={`pill ${data?.providerFreshness.status === 'ok' ? 'ok' : 'warn'}`}>
          Calendar provider: {data?.providerFreshness.status ?? 'disconnected'}
        </span>
      </div>
      {data?.providerFreshness.status !== 'ok' && (
        <div className="alert warn">Calendar provider is disconnected — availability is not confirmed live.</div>
      )}
      <div className="panel table-wrap">
        <table className="data-table">
          <thead><tr><th>Meeting</th><th>Local (PKT)</th><th>UTC</th><th>Status</th><th>Notes</th></tr></thead>
          <tbody>
            {(data?.meetings ?? []).length === 0 ? (
              <tr><td colSpan={5} className="row-sub">No meetings scheduled.</td></tr>
            ) : (data?.meetings ?? []).map((m) => (
              <tr key={m._id}>
                <td><Link to={`/deals/${m.dealId}`}><b>{m.dealTitle}</b></Link></td>
                <td className="tabular">{fmt(m.start, 'Asia/Karachi')}</td>
                <td className="tabular">{fmt(m.start, 'UTC')}</td>
                <td><span className={`pill ${m.status === 'confirmed' || m.status === 'held' ? 'ok' : m.status === 'missed' || m.status === 'cancelled' ? 'bad' : 'warn'}`}>{m.status}</span></td>
                <td className="row-sub">{m.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}

export function ReportsPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['reports'],
    queryFn: () => apiFetch<{
      totalDeals: number;
      stages: Record<string, number>;
      byPlaybookVersion?: Record<string, { qualified: number; hold: number; disqualified: number; won: number; note: string }>;
      connectionStats?: {
        historicalGrants: number;
        activeConnections: number;
        verifiedConnections: number;
        expiredConnections: number;
        revokedConnections: number;
        uniqueConnectedMembers: number;
      };
      collectedByCurrency: Array<{ minor: number; currency: string }>;
      pendingByCurrency: Array<{ minor: number; currency: string }>;
      reversedByCurrency: Array<{ minor: number; currency: string }>;
      limitations: string[];
    }>('/v2/reports')
  });
  if (isLoading) return <TablePageSkeleton rows={4} cards={4} />;
  if (error || !data) {
    return (
      <main className="page">
        <div className="alert bad" role="alert">
          {error instanceof Error ? error.message : 'Failed to load reports'}
          <button type="button" className="btn" style={{ marginLeft: 12 }} onClick={() => void refetch()}>Retry</button>
        </div>
      </main>
    );
  }

  const fmtList = (list: Array<{ minor: number; currency: string }>) =>
    list.length === 0 ? '$0' : list.map((m) => formatMoney(m)).join(' · ');

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Reports</h1>
          <div className="row-sub">Verified cleared cash by currency and cohort stage counts</div>
        </div>
      </div>

      <div className="stats-row">
        <div className="stat-card"><div className="label">Total opportunities</div><div className="value">{data.totalDeals}</div></div>
        <div className="stat-card"><div className="label">Collected (verified)</div><div className="value">{fmtList(data.collectedByCurrency)}</div></div>
        <div className="stat-card"><div className="label">Pending verification</div><div className="value">{fmtList(data.pendingByCurrency)}</div></div>
        <div className="stat-card"><div className="label">Reversed / refunded</div><div className="value">{fmtList(data.reversedByCurrency)}</div></div>
      </div>

      {data.connectionStats && (
        <div className="panel panel-pad" style={{ marginBottom: 20 }}>
          <h2>Connected agent counts (canonical)</h2>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
            <span className="pill ok">Active: {data.connectionStats.activeConnections}</span>
            <span className="pill ok">Verified MCP: {data.connectionStats.verifiedConnections}</span>
            <span className="pill">Unique members: {data.connectionStats.uniqueConnectedMembers}</span>
            <span className="pill warn">Expired: {data.connectionStats.expiredConnections}</span>
            <span className="pill">Revoked: {data.connectionStats.revokedConnections}</span>
            <span className="pill">Historical grants: {data.connectionStats.historicalGrants}</span>
          </div>
        </div>
      )}

      <div className="panel panel-pad" style={{ marginBottom: 20 }}>
        <h2>Stage distribution</h2>
        {Object.keys(data.stages).length === 0 ? (
          <div className="row-sub">No deals yet.</div>
        ) : (
          <table className="data-table">
            <thead><tr><th>Stage</th><th>Count</th><th>Share</th></tr></thead>
            <tbody>
              {Object.entries(data.stages).sort(([a], [b]) => a.localeCompare(b)).map(([stage, count]) => (
                <tr key={stage}>
                  <td><span className="badge"><span className={`dot ${stageColor(stage)}`} />{stageLabel(stage)}</span></td>
                  <td className="tabular">{count}</td>
                  <td className="tabular">{data.totalDeals ? `${Math.round((count / data.totalDeals) * 100)}%` : '0%'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {data.byPlaybookVersion && Object.keys(data.byPlaybookVersion).length > 0 && (
        <div className="panel panel-pad" style={{ marginBottom: 20 }}>
          <h2>Outcomes by playbook version</h2>
          <p className="row-sub" style={{ marginTop: 0 }}>Compare methodology versions only at equal cohort maturity. Small samples are directional only.</p>
          <table className="data-table">
            <thead><tr><th>Playbook version</th><th>Qualified</th><th>Hold</th><th>Disqualified</th><th>Won</th></tr></thead>
            <tbody>
              {Object.entries(data.byPlaybookVersion).sort(([a], [b]) => a.localeCompare(b)).map(([ver, stats]) => (
                <tr key={ver}>
                  <td><code>{ver}</code></td>
                  <td className="tabular">{stats.qualified}</td>
                  <td className="tabular">{stats.hold}</td>
                  <td className="tabular">{stats.disqualified}</td>
                  <td className="tabular">{stats.won}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="alert warn">
        <b>Accounting disclosures:</b> {data.limitations.join(' ')}
      </div>
    </main>
  );
}

export function ActivityPage() {
  const nav = useNavigate();
  const [filter, setFilter] = useState<'all' | 'deal' | 'draft' | 'payment' | 'system'>('all');
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['activity'],
    queryFn: () => apiFetch<{
      events: Array<{ _id: string; dealId?: string; type: string; summary: string; source: string; at: string }>;
      runs: Array<{ _id: string; day: string; status: string; step: string; notes: string }>;
      unknownAttempts: Array<{ _id: string; destination: string; dealId: string; detail?: string }>;
      freshness: Array<{ source: string; status: string; lastSuccessAt?: string }>;
    }>('/v2/activity')
  });
  if (isLoading) return <CardsSkeleton count={4} />;
  if (error || !data) {
    return (
      <main className="page">
        <div className="alert bad" role="alert">
          Failed to load activity: {error instanceof Error ? error.message : 'Unknown error'}
          <button type="button" className="btn" style={{ marginLeft: 12 }} onClick={() => void refetch()}>Retry</button>
        </div>
      </main>
    );
  }

  const events = data.events.filter((e) => {
    if (filter === 'all') return true;
    if (filter === 'deal') return e.type.startsWith('deal.') || e.type.startsWith('meeting.') || e.type.startsWith('inbound.');
    if (filter === 'draft') return e.type.startsWith('draft.') || e.type.startsWith('review.') || e.type.startsWith('attempt.');
    if (filter === 'payment') return e.type.startsWith('payment.') || e.type.startsWith('terms.') || e.type.startsWith('handoff.');
    return e.type.startsWith('run.') || e.type.startsWith('workspace.') || e.type.startsWith('organization.') || e.type.startsWith('membership.') || e.type.startsWith('oauth.') || e.type.startsWith('sender.') || e.type.startsWith('study.');
  });

  const formatLabel = (type: string) => type.replace(/\./g, ' · ');

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
            <button
              type="button"
              className="back-link"
              onClick={() => (window.history.length > 1 ? nav(-1) : nav('/today'))}
            >
              <ArrowLeft size={14} strokeWidth={1.65} aria-hidden="true" />
              Back
            </button>
            <h1 style={{ fontSize: 24, lineHeight: '30px' }}>Activity</h1>
          </div>
          <p className="row-sub" style={{ margin: 0 }}>Daily run checkpoints, unknown dispatch locks, and append-only audit trail</p>
        </div>
        <button type="button" className="btn" onClick={() => void refetch()}>Refresh</button>
      </div>

      {data.unknownAttempts.length > 0 && (
        <div className="alert bad" role="alert">
          <b>{data.unknownAttempts.length} unknown dispatch lock(s)</b> — reconcile before retrying:
          {data.unknownAttempts.map((a) => (
            <div key={a._id} style={{ marginTop: 4 }}><Link to={`/deals/${a.dealId}`}>{a.destination}</Link>: {a.detail}</div>
          ))}
        </div>
      )}

      <div className="filter-pills" role="group" aria-label="Filter activity events">
        {([
          ['all', 'All events'],
          ['deal', 'Deals & calls'],
          ['draft', 'Drafts & sends'],
          ['payment', 'Commercial'],
          ['system', 'System & runs']
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`filter-pill${filter === key ? ' active' : ''}`}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="today-grid">
        <div className="panel panel-pad">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h2 style={{ margin: 0 }}>Audit log</h2>
            <span className="row-sub tabular">{events.length} event{events.length === 1 ? '' : 's'}</span>
          </div>
          {events.length === 0 ? (
            <div className="row-sub" style={{ padding: '16px 0' }}>No events match this filter.</div>
          ) : events.map((e) => (
            <div key={e._id} style={{ padding: '12px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 12 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 550, color: 'var(--text)' }}>{humanizeSummary(e.summary)}</div>
                <div className="row-sub" style={{ marginTop: 2, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span>{formatLabel(e.type)}</span>
                  <span>· {e.source}</span>
                  {e.dealId && (
                    <Link to={`/deals/${e.dealId}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      Open deal <ExternalLink size={11} />
                    </Link>
                  )}
                </div>
              </div>
              <span className="row-sub tabular" style={{ whiteSpace: 'nowrap' }}>
                {new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(e.at))}
              </span>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="panel panel-pad">
            <h2>Daily runs</h2>
            {data.runs.length === 0 ? <div className="row-sub">No runs recorded yet.</div> : data.runs.map((r) => (
              <div key={r._id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <b className="tabular">{r.day}</b>
                  <span className={`pill ${r.status === 'complete' ? 'ok' : 'warn'}`}>{r.status}</span>
                </div>
                <div className="row-sub" style={{ marginTop: 4 }}>{r.step.replace(/_/g, ' ')} · {r.notes}</div>
              </div>
            ))}
          </div>

          <div className="panel panel-pad">
            <h2>Source sync</h2>
            {data.freshness.length === 0 ? (
              <div className="row-sub">No external sources connected.</div>
            ) : data.freshness.map((f) => (
              <div key={f.source} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
                <span style={{ textTransform: 'capitalize', fontWeight: 550 }}>{f.source}</span>
                <span className={`pill ${f.status === 'ok' ? 'ok' : 'warn'}`}>{f.status}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}

type SettingsTabId = 'organization' | 'services' | 'policy' | 'legal' | 'email' | 'proof' | 'team' | 'agents' | 'leave';
const SETTINGS_TABS: Array<{ id: SettingsTabId; label: string }> = [
  { id: 'organization', label: 'Organization' },
  { id: 'services', label: 'Services & offers' },
  { id: 'policy', label: 'Commercial policy' },
  { id: 'legal', label: 'Legal & financial' },
  { id: 'email', label: 'Email delivery' },
  { id: 'proof', label: 'Proof library' },
  { id: 'team', label: 'Team & capacity' },
  { id: 'agents', label: 'Connected agents' },
  { id: 'leave', label: 'Leave & coverage' }
];

export function SettingsPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab') as SettingsTabId | null;
  const tab: SettingsTabId = SETTINGS_TABS.some((t) => t.id === rawTab) ? (rawTab as SettingsTabId) : 'organization';
  const setTab = (next: SettingsTabId) => {
    const p = new URLSearchParams(params);
    p.set('tab', next);
    setParams(p, { replace: true });
  };

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'seller' | 'manager'>('seller');
  const [inviteUrl, setInviteUrl] = useState('');
  const [msg, setMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const notice = (text: string, isError?: boolean) => {
    if (isError) { setErrMsg(text); setMsg(''); }
    else { setMsg(text); setErrMsg(''); }
  };

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['settings'],
    queryFn: () => apiFetch<{
      organization: OrgSettingsDoc;
      currentUserRole?: string;
      connectionStats?: {
        historicalGrants: number;
        activeConnections: number;
        verifiedConnections: number;
        expiredConnections: number;
        revokedConnections: number;
        uniqueConnectedMembers: number;
      };
      configProposals?: ConfigProposalRecord[];
      mcpEndpoint: string;
      intelligence?: { release: string; pluginVersion: string; minPluginVersion: string; digest: string; playbookCount: number };
      pluginDownloads?: { codex: string; claude: string; antigravity: string; skillsOnly: string };
      members: Array<{ id: string; name: string; email: string; role: string; status: string; zone: string; dailyMinutes: number; senderBindings: Array<{ id: string; channel: string; address: string; verified: boolean }> }>;
      invitations: Array<{ id: string; email: string; role: string; expiresAt: string; acceptedAt?: string; revokedAt?: string }>;
      grants: GrantRecord[];
      coverages: Array<{ _id: string; status: string; start: string; end: string; dealIds: string[] }>;
    }>('/v2/settings')
  });

  const { data: emailData, refetch: refetchEmail } = useQuery({
    queryKey: ['settings-email'],
    queryFn: () => apiFetch<{
      config: {
        activeProvider: 'gmail_api' | 'resend' | 'unconfigured';
        configured: boolean;
        fromAddress: string;
        fromName: string;
        requestedProvider: string;
        providers: {
          gmail_api: { configured: boolean; modes: string[] };
          resend: { configured: boolean; envVars: string[] };
        };
        workspaceAliasGuide: string[];
      };
      deliveries: Array<{ _id: string; kind: string; to: string; subject?: string; provider: string; status: 'sent' | 'failed' | 'unconfigured'; error?: string; attemptCount?: number; at: string }>;
    }>('/v2/settings/email'),
    enabled: Boolean(data?.currentUserRole === 'owner' && tab === 'email')
  });

  const refreshAll = async () => {
    await qc.invalidateQueries({ queryKey: ['settings'] });
    await qc.invalidateQueries({ queryKey: ['today'] });
  };

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    notice('');
    try {
      const res = await apiFetch<{ inviteUrl: string }>('/v2/workspaces/invitations', {
        method: 'POST',
        json: { email: inviteEmail, role: inviteRole }
      });
      setInviteUrl(res.inviteUrl);
      setInviteEmail('');
      await refreshAll();
    } catch (err) {
      notice(err instanceof Error ? err.message : 'Failed to create invite', true);
    }
  }

  if (isLoading) return <SettingsSkeleton />;
  if (error || !data) {
    return (
      <main className="page">
        <div className="alert bad" role="alert">
          {error instanceof Error ? error.message : 'Failed to load workspace settings'}
          <button type="button" className="btn" style={{ marginLeft: 12 }} onClick={() => void refetch()}>Retry</button>
        </div>
      </main>
    );
  }

  const isOwner = data.currentUserRole === 'owner';
  const pendingProps = (data.configProposals ?? []).filter((p) => p.status === 'pending_owner_review').length;

  return (
    <main className="page">
      <h1>Workspace settings</h1>
      <div className="row-sub" style={{ marginTop: 4, marginBottom: 16 }}>
        {data.organization.name} · {data.organization.timezone} · Policy {data.organization.policyVersion}
        {data.organization.simulationMode && ' · Simulation mode'}
      </div>

      {msg && <div className="alert ok" role="status">{msg}</div>}
      {errMsg && <div className="alert bad" role="alert">{errMsg}</div>}

      <div className="tabs" role="tablist" style={{ flexWrap: 'wrap' }}>
        {SETTINGS_TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}{t.id === 'organization' && pendingProps > 0 ? ` (${pendingProps})` : ''}
          </button>
        ))}
      </div>

      {tab === 'organization' && (
        <OrganizationTab org={data.organization} proposals={data.configProposals ?? []} isOwner={isOwner} onSaved={refreshAll} onNotice={notice} />
      )}

      {tab === 'services' && (
        <ServicesOffersTab org={data.organization} isOwner={isOwner} onSaved={refreshAll} onNotice={notice} />
      )}

      {tab === 'policy' && (
        <CommercialPolicyTab org={data.organization} isOwner={isOwner} onSaved={refreshAll} onNotice={notice} />
      )}

      {tab === 'legal' && (
        <LegalIdentityTab org={data.organization} isOwner={isOwner} onSaved={refreshAll} onNotice={notice} />
      )}

      {tab === 'email' && (
        <EmailDeliveryTab isOwner={isOwner} emailData={emailData} onRefresh={async () => { await refetchEmail(); }} onNotice={notice} />
      )}

      {tab === 'proof' && (
        <ProofLibraryTab org={data.organization} isOwner={isOwner} onSaved={refreshAll} onNotice={notice} />
      )}

      {tab === 'team' && (
        <div style={{ display: 'grid', gap: 20 }}>
          <CapacityFormCard org={data.organization} isOwner={isOwner} onSaved={refreshAll} onNotice={notice} />

          <div className="panel table-wrap">
            <table className="data-table">
              <thead><tr><th>Member</th><th>Role</th><th>Zone</th><th>Senders</th><th>Status</th></tr></thead>
              <tbody>
                {data.members.map((m) => (
                  <tr key={m.id}>
                    <td><b>{m.name}</b><div className="row-sub">{m.email}</div></td>
                    <td style={{ textTransform: 'capitalize' }}>{m.role}</td>
                    <td>{m.zone}</td>
                    <td className="row-sub">{m.senderBindings.length} bound</td>
                    <td><span className={`pill ${m.status === 'active' ? 'ok' : 'bad'}`}>{m.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form onSubmit={invite} className="panel panel-pad">
            <h2>Invite member</h2>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end' }}>
              <div className="field" style={{ flex: 1, minWidth: 220, marginBottom: 0 }}>
                <label htmlFor="inv-email">Work email</label>
                <input id="inv-email" type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="teammate@company.com" />
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label htmlFor="inv-role">Role</label>
                <select id="inv-role" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'seller' | 'manager')}>
                  <option value="seller">Seller</option>
                  <option value="manager">Manager</option>
                </select>
              </div>
              <button type="submit" className="btn btn-primary">Create single-use invite</button>
            </div>
            {inviteUrl && (
              <div className="alert ok" style={{ marginTop: 12, marginBottom: 0, wordBreak: 'break-all' }}>
                Single-use 72h invite URL: <code>{inviteUrl}</code>
              </div>
            )}
          </form>
        </div>
      )}

      {tab === 'agents' && (
        <div style={{ display: 'grid', gap: 16 }}>
          {data.connectionStats && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
              <span className="pill ok">Active: {data.connectionStats.activeConnections}</span>
              <span className="pill ok">Verified: {data.connectionStats.verifiedConnections}</span>
              <span className="pill">Unique members: {data.connectionStats.uniqueConnectedMembers}</span>
              <span className="pill warn">Expired: {data.connectionStats.expiredConnections}</span>
              <span className="pill">Revoked: {data.connectionStats.revokedConnections}</span>
              <span className="pill">Historical grants: {data.connectionStats.historicalGrants}</span>
            </div>
          )}
          <ConnectedAgentsTab
            mcpEndpoint={data.mcpEndpoint}
            intelligence={data.intelligence}
            pluginDownloads={data.pluginDownloads}
            grants={data.grants}
            onRefresh={refreshAll}
          />
        </div>
      )}

      {tab === 'leave' && (
        <div className="panel panel-pad">
          <h2>Coverage requests</h2>
          {data.coverages.length === 0 ? (
            <div className="row-sub">No leave coverage requests recorded.</div>
          ) : data.coverages.map((c) => (
            <div key={c._id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
              <span className="tabular">{new Date(c.start).toLocaleDateString()} – {new Date(c.end).toLocaleDateString()} ({c.dealIds.length} deal(s))</span>
              <span className={`pill ${c.status === 'accepted' ? 'ok' : 'warn'}`}>{c.status}</span>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
