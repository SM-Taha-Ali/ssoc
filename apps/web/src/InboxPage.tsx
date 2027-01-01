import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Send, ExternalLink } from 'lucide-react';
import { apiFetch, initials, stageColor, stageLabel, uuid } from './api';

interface InboxItem {
  _id: string;
  dealId: string;
  dealTitle: string;
  companyName: string;
  companyDomain: string;
  stage: string;
  purpose: string;
  sender: string;
  senderDisplay?: string;
  channel: string;
  destination: string;
  subject?: string;
  body: string;
  digest: string;
  version: number;
  reviewState: string;
  gate: { mode: 'host' | 'manual' | 'blocked'; reason: string };
  latestInbound: { body: string; at: string; category: string; from: string } | null;
  latestAttempt: { _id: string; state: string; detail?: string } | null;
  hasNewerInbound: boolean;
  updatedAt: string;
}

export function InboxPage() {
  const { id: routeDraftId } = useParams();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ['inbox'],
    queryFn: () => apiFetch<{ items: InboxItem[] }>('/v2/inbox')
  });

  const items = data?.items ?? [];
  const [selectedId, setSelectedId] = useState<string | undefined>(routeDraftId);
  const [editBody, setEditBody] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'bad' | 'warn'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (routeDraftId) setSelectedId(routeDraftId);
    else if (!selectedId && items.length > 0) setSelectedId(items[0]._id);
  }, [routeDraftId, items, selectedId]);

  const current = items.find((i) => i._id === selectedId) ?? items[0];

  useEffect(() => {
    if (current) {
      setEditBody(current.body);
      setIsEditing(false);
    }
  }, [current?._id, current?.version]);

  async function decide(decision: 'approved' | 'rejected') {
    if (!current) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch(`/v2/reviews/${current._id}/decision`, {
        method: 'POST',
        json: {
          revision: current.version,
          digest: current.digest,
          decision,
          requestKey: uuid()
        }
      });
      setFeedback({
        kind: 'ok',
        text: decision === 'approved'
          ? 'Draft approved. Human grant recorded (24h TTL). Approving does NOT send automatically.'
          : 'Draft rejected.'
      });
      await qc.invalidateQueries({ queryKey: ['inbox'] });
      await qc.invalidateQueries({ queryKey: ['inbox-count'] });
      await qc.invalidateQueries({ queryKey: ['today'] });
    } catch (err) {
      setFeedback({ kind: 'bad', text: err instanceof Error ? err.message : 'Decision failed' });
    } finally {
      setBusy(false);
    }
  }

  async function saveRevision() {
    if (!current) return;
    setBusy(true);
    setFeedback(null);
    try {
      const dealRes = await apiFetch<{ deal: { version: number } }>(`/v2/deals/${current.dealId}`);
      const next = await apiFetch<{ id: string }>('/v2/tools/ssoc_draft', {
        method: 'POST',
        json: {
          dealId: current.dealId,
          purpose: current.purpose,
          sender: current.sender,
          channel: current.channel,
          destination: current.destination,
          ...(current.subject ? { subject: current.subject } : {}),
          body: editBody,
          assets: [],
          previous: current._id,
          requestKey: uuid(),
          expectedVersion: dealRes.deal.version
        }
      });
      setFeedback({ kind: 'ok', text: 'New draft revision saved. Any previous grant was invalidated.' });
      setIsEditing(false);
      await qc.invalidateQueries({ queryKey: ['inbox'] });
      setSelectedId(next.id);
    } catch (err) {
      setFeedback({ kind: 'bad', text: err instanceof Error ? err.message : 'Failed to save revision' });
    } finally {
      setBusy(false);
    }
  }

  if (isLoading) return <div className="page"><p className="row-sub">Loading inbox…</p></div>;
  if (error) return <div className="page"><div className="alert bad">{error instanceof Error ? error.message : 'Inbox error'}</div></div>;

  if (items.length === 0) {
    return (
      <main className="page">
        <h1>Inbox</h1>
        <div className="panel panel-pad" style={{ marginTop: 16 }}>
          <p style={{ margin: 0, color: 'var(--muted)' }}>No drafts or replies awaiting review.</p>
        </div>
      </main>
    );
  }

  const primaryActionLabel =
    current?.gate.mode === 'host'
      ? 'Approve draft (host dispatch ready)'
      : current?.gate.mode === 'manual'
        ? 'Approve draft (manual send)'
        : 'Approve blocked by policy';

  return (
    <div className="inbox-layout">
      <section className="inbox-queue" aria-label="Review queue">
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <b style={{ fontSize: 15 }}>Needs review</b>
          <span className="row-sub tabular">{items.length}</span>
        </div>
        {items.map((item) => (
          <button
            key={item._id}
            type="button"
            className={`queue-item${current?._id === item._id ? ' selected' : ''}`}
            onClick={() => { setSelectedId(item._id); setFeedback(null); }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <b style={{ fontSize: 13 }}>{item.companyName || item.dealTitle}</b>
              <span className={`pill ${item.reviewState === 'approved' ? 'ok' : item.reviewState === 'invalidated' ? 'bad' : 'warn'}`}>
                {item.reviewState}
              </span>
            </div>
            <div style={{ fontSize: 13, fontWeight: 550, marginTop: 3 }}>{item.subject || item.dealTitle}</div>
            <div className="row-sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 }}>
              {item.body}
            </div>
          </button>
        ))}
      </section>

      {current && (
        <section className="inbox-detail" aria-label="Review detail">
          <div className="inbox-body">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="initials org" aria-hidden="true">{initials(current.companyName || current.dealTitle)}</span>
                <b>{current.companyName}</b>
                <span className="badge">
                  <span className={`dot ${stageColor(current.stage)}`} aria-hidden="true" />
                  {stageLabel(current.stage)}
                </span>
              </div>
              <Link to={`/deals/${current.dealId}`} className="btn" style={{ minHeight: 32, padding: '4px 10px' }}>
                View opportunity <ExternalLink size={13} />
              </Link>
            </div>

            <h1 style={{ fontSize: 22, marginBottom: 6 }}>{current.subject || current.dealTitle}</h1>
            <div className="row-sub" style={{ marginBottom: 16 }}>
              Revision v{current.version} · Digest <code className="tabular">{current.digest.slice(0, 12)}</code> · Gate: <b>{current.gate.mode}</b> ({current.gate.reason})
            </div>

            {feedback && <div className={`alert ${feedback.kind}`} role="status">{feedback.text}</div>}

            {current.hasNewerInbound && (
              <div className="alert warn" role="alert" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <AlertTriangle size={16} aria-hidden="true" />
                A newer inbound reply arrived after this draft was created. Prior grant invalidated — revise before approving.
              </div>
            )}

            {current.latestAttempt?.state === 'unknown' && (
              <div className="alert bad" role="alert">
                Previous submission outcome is <b>unknown</b>. Do NOT retry blindly — reconcile with provider evidence first.
              </div>
            )}

            {current.latestInbound && (
              <div className="panel panel-pad" style={{ marginBottom: 14 }}>
                <div className="row-sub" style={{ marginBottom: 6 }}>
                  <b>Latest inbound</b> · {current.latestInbound.from} · {current.latestInbound.category}
                </div>
                <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{current.latestInbound.body}</p>
              </div>
            )}

            <div className="compose-box">
              <div className="compose-head">
                <span>Suggested {current.purpose} draft · Channel: <b>{current.channel}</b></span>
                {!isEditing && (
                  <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 10px' }} onClick={() => setIsEditing(true)}>
                    Edit
                  </button>
                )}
              </div>
              <div className="compose-meta">From <b>{current.senderDisplay ?? current.sender}</b></div>
              <div className="compose-meta">To <b>{current.destination}</b></div>
              {isEditing ? (
                <textarea
                  className="compose-textarea"
                  aria-label="Draft body"
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                />
              ) : (
                <div style={{ padding: 16, whiteSpace: 'pre-wrap', lineHeight: '22px' }}>{current.body}</div>
              )}
            </div>
          </div>

          <div className="inbox-footer">
            <button type="button" className="btn btn-danger" disabled={busy || current.reviewState !== 'pending'} onClick={() => void decide('rejected')}>
              Reject
            </button>
            <div style={{ display: 'flex', gap: 10 }}>
              {isEditing ? (
                <>
                  <button type="button" className="btn" onClick={() => { setIsEditing(false); setEditBody(current.body); }}>Cancel</button>
                  <button type="button" className="btn btn-primary" disabled={busy || editBody === current.body} onClick={() => void saveRevision()}>
                    Save revision
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || current.reviewState !== 'pending' || current.gate.mode === 'blocked' || current.hasNewerInbound}
                  onClick={() => void decide('approved')}
                >
                  {current.gate.mode === 'host' ? <Send size={14} /> : <Check size={14} />}
                  {primaryActionLabel}
                </button>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
