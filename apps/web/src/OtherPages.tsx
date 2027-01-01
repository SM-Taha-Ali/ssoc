import React, { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { apiFetch, formatMoney, humanizeSummary, initials, stageColor, stageLabel, uuid } from './api';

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
  if (isLoading) return <div className="page"><p className="row-sub">Loading company…</p></div>;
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

export function ResearchPage() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['research'],
    queryFn: () => apiFetch<{
      studies: Array<{ _id: string; question: string; date: string; contrary: string; decision: string; revisit: string; results: Array<{ market: string; channel: string; sample: number; eligible: number; unknown: number; costMinutes: number; recommendation: string }> }>;
      plans: Array<{ _id: string; market: string; segment: string; offer: string; route: string; budgetMinutes: number; stopRule: string; status: string }>;
      campaigns: Array<{ _id: string; name: string; market: string; segment: string; route: string; active: boolean; budgetMinutes: number; stopRule: string }>;
    }>('/v2/research')
  });

  async function decidePlan(id: string, decision: 'activated' | 'rejected') {
    await apiFetch(`/v2/campaign-plans/${id}/decision`, {
      method: 'POST',
      json: { decision, requestKey: uuid() }
    });
    await qc.invalidateQueries({ queryKey: ['research'] });
  }

  if (isLoading) return <div className="page"><p className="row-sub">Loading research…</p></div>;

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Research</h1>
          <div className="row-sub">Dated market studies, sampling denominators, and owner-approved campaigns</div>
        </div>
      </div>

      <h2>Active campaigns ({data?.campaigns.length ?? 0})</h2>
      <div className="panel table-wrap" style={{ marginBottom: 24 }}>
        <table className="data-table">
          <thead><tr><th>Campaign</th><th>Market</th><th>Route</th><th>Budget</th><th>Stop rule</th><th>Status</th></tr></thead>
          <tbody>
            {(data?.campaigns ?? []).length === 0 ? (
              <tr><td colSpan={6} className="row-sub">No active campaigns configured.</td></tr>
            ) : (data?.campaigns ?? []).map((c) => (
              <tr key={c._id}>
                <td><b>{c.name}</b><div className="row-sub">{c.segment}</div></td>
                <td>{c.market}</td>
                <td>{c.route}</td>
                <td className="tabular">{c.budgetMinutes} min</td>
                <td>{c.stopRule}</td>
                <td><span className={`pill ${c.active ? 'ok' : ''}`}>{c.active ? 'Active' : 'Paused'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(data?.plans ?? []).length > 0 && (
        <>
          <h2>Proposed campaign plans (owner review)</h2>
          <div style={{ display: 'grid', gap: 12, marginBottom: 24 }}>
            {data!.plans.map((p) => (
              <div key={p._id} className="panel panel-pad" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <b>{p.market} · {p.segment}</b>
                  <div className="row-sub">{p.offer} · {p.route} · {p.budgetMinutes} min · Stop: {p.stopRule}</div>
                </div>
                {p.status === 'pending_owner_review' ? (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn btn-primary" onClick={() => void decidePlan(p._id, 'activated')}>Activate</button>
                    <button className="btn" onClick={() => void decidePlan(p._id, 'rejected')}>Reject</button>
                  </div>
                ) : <span className="pill">{p.status}</span>}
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
  const { data, isLoading } = useQuery({
    queryKey: ['calendar'],
    queryFn: () => apiFetch<{
      meetings: Array<{ _id: string; dealId: string; dealTitle: string; start: string; end: string; zone: string; status: string; notes: string }>;
      providerFreshness: { source: string; status: string; lastSuccessAt?: string };
    }>('/v2/calendar')
  });
  if (isLoading) return <div className="page"><p className="row-sub">Loading calendar…</p></div>;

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
  const { data, isLoading } = useQuery({
    queryKey: ['reports'],
    queryFn: () => apiFetch<{
      totalDeals: number;
      stages: Record<string, number>;
      collectedByCurrency: Array<{ minor: number; currency: string }>;
      pendingByCurrency: Array<{ minor: number; currency: string }>;
      reversedByCurrency: Array<{ minor: number; currency: string }>;
      limitations: string[];
    }>('/v2/reports')
  });
  if (isLoading || !data) return <div className="page"><p className="row-sub">Loading reports…</p></div>;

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
  if (isLoading) return <div className="page"><p className="row-sub">Loading activity…</p></div>;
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

export function SettingsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'team' | 'agents' | 'policy' | 'leave'>('team');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'seller' | 'manager'>('seller');
  const [inviteUrl, setInviteUrl] = useState('');
  const [msg, setMsg] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['settings'],
    queryFn: () => apiFetch<{
      organization: { name: string; slug: string; timezone: string; simulationMode: boolean; policyVersion: string; dailyCapacityMinutes: number; maxActiveDeals: number; maxNewDecisions: number; maxProjectHours: number; permittedChannels: string[] };
      mcpEndpoint: string;
      members: Array<{ id: string; name: string; email: string; role: string; status: string; zone: string; dailyMinutes: number; senderBindings: Array<{ id: string; channel: string; address: string; verified: boolean }> }>;
      invitations: Array<{ id: string; email: string; role: string; expiresAt: string; acceptedAt?: string; revokedAt?: string }>;
      grants: Array<{ id: string; clientId: string; scopes: string[]; dispatchEnabled: boolean; accessExpiresAt: string }>;
      coverages: Array<{ _id: string; status: string; start: string; end: string; dealIds: string[] }>;
    }>('/v2/settings')
  });

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    setMsg('');
    const res = await apiFetch<{ inviteUrl: string }>('/v2/workspaces/invitations', {
      method: 'POST',
      json: { email: inviteEmail, role: inviteRole }
    });
    setInviteUrl(res.inviteUrl);
    setInviteEmail('');
    await qc.invalidateQueries({ queryKey: ['settings'] });
  }

  async function revokeGrant(id: string) {
    await apiFetch(`/v2/workspaces/grants/${id}`, { method: 'DELETE' });
    setMsg('MCP host grant revoked.');
    await qc.invalidateQueries({ queryKey: ['settings'] });
  }

  async function toggleDispatch(id: string, enabled: boolean) {
    await apiFetch(`/v2/workspaces/grants/${id}/dispatch`, { method: 'PATCH', json: { enabled } });
    await qc.invalidateQueries({ queryKey: ['settings'] });
  }

  if (isLoading || !data) return <div className="page"><p className="row-sub">Loading settings…</p></div>;

  return (
    <main className="page">
      <h1>Workspace settings</h1>
      <div className="row-sub" style={{ marginTop: 4, marginBottom: 16 }}>
        {data.organization.name} · {data.organization.timezone} · Policy {data.organization.policyVersion}
        {data.organization.simulationMode && ' · Simulation mode'}
      </div>

      {msg && <div className="alert ok" role="status">{msg}</div>}

      <div className="tabs" role="tablist">
        {(['team', 'agents', 'policy', 'leave'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={`tab${tab === t ? ' active' : ''}`} onClick={() => setTab(t)}>
            {t === 'agents' ? 'Connected agents' : t === 'leave' ? 'Leave & coverage' : t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {tab === 'team' && (
        <div style={{ display: 'grid', gap: 20 }}>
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
          <div className="panel panel-pad">
            <h2>MCP connector endpoint</h2>
            <p className="row-sub" style={{ marginTop: 0 }}>
              Use OAuth 2.1 with PKCE S256. Each member authorizes their own host separately — never share tokens.
            </p>
            <code style={{ display: 'block', padding: '10px 12px', background: 'var(--subtle)', borderRadius: 6, border: '1px solid var(--border)' }}>
              {data.mcpEndpoint}
            </code>
          </div>
          <div className="panel table-wrap">
            <table className="data-table">
              <thead><tr><th>Client ID</th><th>Scopes</th><th>Dispatch</th><th>Expires</th><th>Actions</th></tr></thead>
              <tbody>
                {data.grants.length === 0 ? (
                  <tr><td colSpan={5} className="row-sub">No active MCP OAuth grants.</td></tr>
                ) : data.grants.map((g) => (
                  <tr key={g.id}>
                    <td><code>{g.clientId}</code></td>
                    <td className="row-sub">{g.scopes.join(', ')}</td>
                    <td>
                      <button type="button" className="btn" onClick={() => void toggleDispatch(g.id, !g.dispatchEnabled)}>
                        {g.dispatchEnabled ? 'Enabled (click to pause)' : 'Paused (enable)'}
                      </button>
                    </td>
                    <td className="tabular row-sub">{new Date(g.accessExpiresAt).toLocaleString()}</td>
                    <td><button type="button" className="btn btn-danger" onClick={() => void revokeGrant(g.id)}>Revoke</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'policy' && (
        <div className="panel panel-pad">
          <h2>Organization ceilings &amp; channels</h2>
          <div className="stats-row" style={{ marginTop: 12 }}>
            <div className="stat-card"><div className="label">Review minutes / day</div><div className="value">{data.organization.dailyCapacityMinutes}</div></div>
            <div className="stat-card"><div className="label">New decisions / day</div><div className="value">{data.organization.maxNewDecisions}</div></div>
            <div className="stat-card"><div className="label">Max active deals</div><div className="value">{data.organization.maxActiveDeals}</div></div>
            <div className="stat-card"><div className="label">Max project hours</div><div className="value">{data.organization.maxProjectHours}</div></div>
          </div>
          <div className="row-sub">Permitted channels: {data.organization.permittedChannels.join(', ')}</div>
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
