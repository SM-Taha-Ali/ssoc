import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, AlertTriangle, ArrowRight, Clock } from 'lucide-react';
import { apiFetch, formatMoney, humanizeSummary, initials } from './api';

interface TodayData {
  asOf: string;
  day: string;
  zone: string;
  brief: { state: string; items: Array<{ id: string; label: string; status: string; next?: string }>; blockers: string[]; summary: string; lastSync?: string };
  queue: { items: Array<{ id: string; label: string; companyName?: string; status: string; due?: string; next?: string }>; capacity: { minutes: number; booked: number; available: number; openSlots: number; newLimit: number; away: boolean }; blockers: string[] };
  meetings: Array<{ _id: string; dealId: string; dealTitle: string; companyName: string; start: string; end: string; zone: string; status: string }>;
  waiting: Array<{ kind: string; id: string; dealId: string; companyName: string; label: string; amount?: { minor: number; currency: string }; missing?: string[]; at: string }>;
  activity: Array<{ _id: string; type: string; summary: string; at: string }>;
  freshness: Array<{ source: string; status: string; lastSuccessAt?: string }>;
}

export function TodayPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['today'],
    queryFn: () => apiFetch<TodayData>('/v2/today')
  });

  if (isLoading) return <div className="page"><p className="row-sub">Loading today’s desk…</p></div>;
  if (error) {
    return (
      <div className="page">
        <div className="alert bad" role="alert">
          Failed to load Today: {error instanceof Error ? error.message : 'Unknown error'}
          <button className="btn" style={{ marginLeft: 12 }} onClick={() => void refetch()}>Retry</button>
        </div>
      </div>
    );
  }
  if (!data) return null;

  const hasBlockers = data.brief.blockers.length > 0 || data.brief.state === 'missing';
  const decisions = data.brief.items.length;
  const nextCall = data.meetings[0];
  const priorities = data.queue.items.filter((i) => !['won', 'handed_over', 'lost', 'disqualified', 'suppressed'].includes(i.status));
  const fmtTime = (iso: string, tz: string) =>
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

  const headingDate = new Intl.DateTimeFormat('en-US', {
    timeZone: data.zone, weekday: 'long', month: 'long', day: 'numeric'
  }).format(new Date(data.asOf));

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>{headingDate}</h1>
          <div className="row-sub tabular" style={{ marginTop: 4 }}>
            {data.zone} · {data.queue.capacity.away ? 'On leave (intake paused)' : `${data.queue.capacity.available} / ${data.queue.capacity.minutes} min free · admit up to ${data.queue.capacity.newLimit}`}
          </div>
        </div>
        <div className={`pill ${hasBlockers ? 'warn' : 'ok'}`}>
          {hasBlockers ? <AlertTriangle size={14} aria-hidden="true" /> : <CheckCircle2 size={14} aria-hidden="true" />}
          {data.brief.state === 'missing'
            ? 'Morning run missing'
            : hasBlockers
              ? `${data.brief.blockers.length} blocker(s)`
              : `Briefing ready${data.brief.lastSync ? ` · ${fmtTime(data.brief.lastSync, data.zone)}` : ''}`}
        </div>
      </div>

      <section className={`summary-banner${hasBlockers ? ' warn' : ''}`} aria-label="Daily summary">
        <div>
          <h2>
            {data.brief.state === 'missing'
              ? 'Morning run has not started'
              : decisions > 0
                ? `${decisions} decision${decisions === 1 ? '' : 's'} waiting${nextCall ? ' before your next call' : ''}`
                : 'No pending approvals'}
          </h2>
          <p>
            {data.brief.state === 'missing'
              ? 'Connect your MCP host or start a daily run. No simulated work is fabricated.'
              : nextCall
                ? `${nextCall.companyName || nextCall.dealTitle} starts at ${fmtTime(nextCall.start, data.zone)}. ${data.brief.summary}`
                : data.brief.summary}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          {data.brief.state === 'missing' ? (
            <Link to="/activity" className="btn btn-primary">Inspect activity <ArrowRight size={15} /></Link>
          ) : (
            <Link to="/inbox" className="btn btn-primary">Review inbox <ArrowRight size={15} /></Link>
          )}
        </div>
      </section>

      {data.brief.blockers.length > 0 && (
        <div className="alert warn" role="status">
          <b>Blockers:</b> {data.brief.blockers.join(' · ')}
        </div>
      )}

      <div className="today-grid">
        <div>
          <h2>Priorities</h2>
          <div className="row-list" style={{ marginBottom: 28 }}>
            {priorities.length === 0 ? (
              <div className="row-sub" style={{ padding: '16px 0' }}>No active priorities in your queue.</div>
            ) : (
              priorities.slice(0, 8).map((item) => (
                <Link key={item.id} to={`/deals/${item.id}`} className="row-item">
                  <span className="initials org" aria-hidden="true">{initials(item.companyName || item.label)}</span>
                  <div style={{ minWidth: 0 }}>
                    <div className="row-title">{item.companyName || item.label}</div>
                    <div className="row-sub">{item.companyName ? `${item.label} · ` : ''}{item.next ?? item.status.replace(/_/g, ' ')}</div>
                  </div>
                  <span className="row-sub tabular">
                    {item.due ? fmtTime(item.due, data.zone) : ''}
                  </span>
                </Link>
              ))
            )}
          </div>

          <h2>Waiting on others</h2>
          <div className="row-list">
            {data.waiting.length === 0 ? (
              <div className="row-sub" style={{ padding: '12px 0' }}>No pending payments or handoffs.</div>
            ) : (
              data.waiting.map((w) => (
                <Link key={w.id} to={`/deals/${w.dealId}`} className="row-item">
                  <span className="initials org" aria-hidden="true">{initials(w.companyName)}</span>
                  <div>
                    <div className="row-title">{w.companyName}</div>
                    <div className="row-sub">
                      {w.label}{w.amount ? ` · ${formatMoney(w.amount)}` : ''}{w.missing?.length ? ` · missing ${w.missing.join(', ')}` : ''}
                    </div>
                  </div>
                  <span className="pill warn">{w.kind === 'payment_pending' ? 'Verify' : 'Handoff'}</span>
                </Link>
              ))
            )}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          <section>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2>Schedule</h2>
              <span className="row-sub">{data.zone}</span>
            </div>
            <div className="panel panel-pad">
              {data.meetings.length === 0 ? (
                <div className="row-sub">No meetings booked.</div>
              ) : (
                data.meetings.map((m) => (
                  <div key={m._id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
                    <div>
                      <div className="row-title">{m.companyName || m.dealTitle}</div>
                      <div className="row-sub tabular" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <Clock size={12} aria-hidden="true" />
                        {fmtTime(m.start, data.zone)} · {m.status}
                      </div>
                    </div>
                    <Link to={`/deals/${m.dealId}`} className="btn" style={{ minHeight: 30, padding: '4px 10px' }}>Brief</Link>
                  </div>
                ))
              )}
            </div>
          </section>

          <section>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2>Agent activity</h2>
              <Link to="/activity" className="row-sub">View all</Link>
            </div>
            <div className="panel panel-pad">
              {data.activity.length === 0 ? (
                <div className="row-sub">No recorded activity yet.</div>
              ) : (
                data.activity.slice(0, 6).map((e) => (
                  <div key={e._id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
                    <span style={{ fontSize: 13 }}>{humanizeSummary(e.summary)}</span>
                    <span className="row-sub tabular" style={{ whiteSpace: 'nowrap' }}>{fmtTime(e.at, data.zone)}</span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
