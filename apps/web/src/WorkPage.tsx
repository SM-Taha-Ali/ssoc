import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, LayoutGrid, List, Paperclip, Check, RotateCcw, AlertCircle, X } from 'lucide-react';
import { apiFetch } from './api';
import { TablePageSkeleton } from './Skeletons';

type WorkStatus = 'planned' | 'ready' | 'in_progress' | 'waiting' | 'in_review' | 'completed' | 'cancelled';

const STATUS_COLS: Array<{ id: WorkStatus; label: string }> = [
  { id: 'planned', label: 'Planned' },
  { id: 'ready', label: 'Ready' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'in_review', label: 'In review' },
  { id: 'completed', label: 'Completed' }
];

interface WorkItem {
  _id: string;
  parentType: 'initiative' | 'deal';
  parentId: string;
  title: string;
  deliverable: string;
  whyMatters?: string;
  acceptanceCriteria?: string;
  ownerMemberId?: string;
  reviewerMemberId?: string;
  priority: 'urgent' | 'high' | 'normal' | 'low';
  dueAt?: string;
  estimatedMinutes?: number;
  dependencies: string[];
  blockerReason?: string;
  status: WorkStatus;
  reviewRequired: boolean;
  requiresArtifact: boolean;
  overdue?: boolean;
  artifacts: Array<{ version: number; label: string; locator: string; kind: string; visibility: string; createdAt: string }>;
  reviews: Array<{ id: string; artifactVersion?: number; decision: string; note: string; reviewerMemberId: string; at: string }>;
  comments: Array<{ id: string; authorMemberId: string; text: string; at: string }>;
  version: number;
  updatedAt: string;
}

interface WorkBoardResponse {
  items: WorkItem[];
  initiatives: Array<{ _id: string; title: string; description: string; status: string }>;
  deals: Array<{ _id: string; title: string; stage: string }>;
  members: Array<{ _id: string; name: string; email: string; role: string }>;
  counts: Record<string, number>;
}

export function WorkPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [viewMode, setViewMode] = useState<'board' | 'list'>(() => (typeof window !== 'undefined' && window.innerWidth <= 820 ? 'list' : 'board'));
  const [scopeView, setScopeView] = useState<'team' | 'mine'>('team');
  const [blockedOnly, setBlockedOnly] = useState(false);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [showNewInit, setShowNewInit] = useState(false);
  const [showNewTask, setShowNewTask] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState('');
  const [okMsg, setOkMsg] = useState('');

  // New initiative state
  const [initTitle, setInitTitle] = useState('');
  const [initDesc, setInitDesc] = useState('');

  // New task state
  const [tParentType, setTParentType] = useState<'initiative' | 'deal'>('initiative');
  const [tParentId, setTParentId] = useState('');
  const [tTitle, setTTitle] = useState('');
  const [tDeliverable, setTDeliverable] = useState('');
  const [tOwner, setTOwner] = useState('');
  const [tReviewer, setTReviewer] = useState('');
  const [tPriority, setTPriority] = useState<'urgent' | 'high' | 'normal' | 'low'>('normal');
  const [tEst, setTEst] = useState('45');
  const [tDep, setTDep] = useState('');
  const [tReviewReq, setTReviewReq] = useState(true);

  // Drawer state
  const selectedId = params.get('item') ?? '';
  const [artLabel, setArtLabel] = useState('');
  const [artLocator, setArtLocator] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [commentText, setCommentText] = useState('');

  const qs = new URLSearchParams();
  qs.set('view', scopeView);
  if (blockedOnly) qs.set('blocked', 'true');
  if (reviewOnly) qs.set('review', 'true');

  const { data, isLoading } = useQuery({
    queryKey: ['work', scopeView, blockedOnly, reviewOnly],
    queryFn: () => apiFetch<WorkBoardResponse>(`/v2/work?${qs.toString()}`)
  });

  useEffect(() => {
    if (!tParentId && data) {
      if (tParentType === 'initiative' && data.initiatives[0]) setTParentId(data.initiatives[0]._id);
      if (tParentType === 'deal' && data.deals[0]) setTParentId(data.deals[0]._id);
    }
  }, [data, tParentType, tParentId]);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['work'] });
    await qc.invalidateQueries({ queryKey: ['today'] });
  };

  const setSelected = (id: string) => {
    const next = new URLSearchParams(params);
    if (id) next.set('item', id);
    else next.delete('item');
    setParams(next, { replace: true });
  };

  async function createInitiative(e: React.FormEvent) {
    e.preventDefault();
    setErrMsg(''); setOkMsg('');
    try {
      const created = await apiFetch<{ _id: string }>('/v2/initiatives', {
        method: 'POST',
        json: { title: initTitle.trim(), description: initDesc.trim() }
      });
      setInitTitle(''); setInitDesc(''); setShowNewInit(false);
      setTParentType('initiative'); setTParentId(created._id);
      setOkMsg('Initiative created.');
      await refresh();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to create initiative');
    }
  }

  async function createTask(e: React.FormEvent) {
    e.preventDefault();
    setErrMsg(''); setOkMsg('');
    try {
      await apiFetch('/v2/work', {
        method: 'POST',
        json: {
          parentType: tParentType,
          parentId: tParentId,
          title: tTitle.trim(),
          deliverable: tDeliverable.trim(),
          ownerMemberId: tOwner || undefined,
          reviewerMemberId: tReviewer || undefined,
          priority: tPriority,
          estimatedMinutes: tEst ? Number(tEst) : undefined,
          dependencies: tDep ? [tDep] : [],
          reviewRequired: tReviewReq,
          requiresArtifact: tReviewReq
        }
      });
      setTTitle(''); setTDeliverable(''); setTDep(''); setShowNewTask(false);
      setOkMsg('Work item created.');
      await refresh();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to create work item');
    }
  }

  async function moveStatus(item: WorkItem, nextStatus: WorkStatus) {
    setErrMsg(''); setOkMsg('');
    try {
      await apiFetch(`/v2/work/${item._id}/transition`, {
        method: 'POST',
        json: { expectedVersion: item.version, status: nextStatus }
      });
      await refresh();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Move failed — rolled back');
      await refresh();
    }
  }

  async function addArtifact(item: WorkItem, e: React.FormEvent) {
    e.preventDefault();
    setErrMsg('');
    try {
      await apiFetch(`/v2/work/${item._id}/artifacts`, {
        method: 'POST',
        json: { expectedVersion: item.version, label: artLabel.trim(), locator: artLocator.trim(), kind: 'link' }
      });
      setArtLabel(''); setArtLocator('');
      setOkMsg('Deliverable artifact attached.');
      await refresh();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to attach artifact');
    }
  }

  async function decideReview(item: WorkItem, decision: 'approved' | 'revision_requested') {
    setErrMsg('');
    try {
      const res = await apiFetch<{ unblockedIds: string[] }>(`/v2/work/${item._id}/review`, {
        method: 'POST',
        json: { expectedVersion: item.version, decision, note: reviewNote.trim() || decision }
      });
      setReviewNote('');
      setOkMsg(
        decision === 'approved'
          ? `Approved.${res.unblockedIds?.length ? ` Unblocked ${res.unblockedIds.length} dependent task(s).` : ''}`
          : 'Revision requested.'
      );
      await refresh();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Review failed');
    }
  }

  async function submitComment(item: WorkItem, e: React.FormEvent) {
    e.preventDefault();
    if (!commentText.trim()) return;
    setErrMsg('');
    try {
      await apiFetch(`/v2/work/${item._id}/comments`, {
        method: 'POST',
        json: { text: commentText.trim() }
      });
      setCommentText('');
      await refresh();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Comment failed');
    }
  }

  if (isLoading || !data) return <TablePageSkeleton rows={5} cards={4} />;

  const memMap = new Map(data.members.map((m) => [m._id, m.name]));
  const initMap = new Map(data.initiatives.map((i) => [i._id, i.title]));
  const dealMap = new Map(data.deals.map((d) => [d._id, d.title]));
  const parentLabel = (w: WorkItem) =>
    w.parentType === 'initiative' ? (initMap.get(w.parentId) ?? 'Initiative') : (dealMap.get(w.parentId) ?? 'Opportunity');
  const selected = data.items.find((i) => i._id === selectedId) ?? null;

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Work</h1>
          <div className="row-sub">Initiatives, opportunity deliverables, dependencies, and human reviews — works even with zero campaigns</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={() => setShowNewInit((v) => !v)}><Plus size={14} /> Initiative</button>
          <button type="button" className="btn btn-primary" onClick={() => setShowNewTask((v) => !v)}><Plus size={14} /> New task</button>
        </div>
      </div>

      {okMsg && <div className="alert ok" role="status">{okMsg}</div>}
      {errMsg && <div className="alert bad" role="alert">{errMsg}</div>}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className={`btn${scopeView === 'team' ? ' btn-primary' : ''}`} onClick={() => setScopeView('team')}>Team</button>
          <button type="button" className={`btn${scopeView === 'mine' ? ' btn-primary' : ''}`} onClick={() => setScopeView('mine')}>Mine</button>
          <button type="button" className={`btn${reviewOnly ? ' btn-primary' : ''}`} onClick={() => setReviewOnly((v) => !v)}>In review ({data.counts.in_review ?? 0})</button>
          <button type="button" className={`btn${blockedOnly ? ' btn-primary' : ''}`} onClick={() => setBlockedOnly((v) => !v)}>Blocked ({data.counts.waiting ?? 0})</button>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" aria-label="Board view" className={`btn${viewMode === 'board' ? ' btn-primary' : ''}`} onClick={() => setViewMode('board')}><LayoutGrid size={14} /> Board</button>
          <button type="button" aria-label="List view" className={`btn${viewMode === 'list' ? ' btn-primary' : ''}`} onClick={() => setViewMode('list')}><List size={14} /> List</button>
        </div>
      </div>

      {showNewInit && (
        <form onSubmit={createInitiative} className="panel panel-pad" style={{ marginBottom: 18 }}>
          <h2>Create internal initiative</h2>
          <div className="form-grid-2">
            <div className="field"><label>Title</label><input required value={initTitle} onChange={(e) => setInitTitle(e.target.value)} placeholder="e.g. Launch Preparation" /></div>
            <div className="field"><label>Description</label><input value={initDesc} onChange={(e) => setInitDesc(e.target.value)} placeholder="Scope and expected outcome" /></div>
          </div>
          <button type="submit" className="btn btn-primary">Create initiative</button>
        </form>
      )}

      {showNewTask && (
        <form onSubmit={createTask} className="panel panel-pad" style={{ marginBottom: 18 }}>
          <h2>Create work item</h2>
          <div className="form-grid-2">
            <div className="field">
              <label>Parent type</label>
              <select value={tParentType} onChange={(e) => { setTParentType(e.target.value as 'initiative' | 'deal'); setTParentId(''); }}>
                <option value="initiative">Internal initiative</option>
                <option value="deal">Opportunity</option>
              </select>
            </div>
            <div className="field">
              <label>Parent</label>
              <select required value={tParentId} onChange={(e) => setTParentId(e.target.value)}>
                <option value="">Select…</option>
                {(tParentType === 'initiative' ? data.initiatives : data.deals).map((p) => (
                  <option key={p._id} value={p._id}>{p.title}</option>
                ))}
              </select>
            </div>
            <div className="field"><label>Title</label><input required value={tTitle} onChange={(e) => setTTitle(e.target.value)} placeholder="Concrete task title" /></div>
            <div className="field"><label>Deliverable</label><input required value={tDeliverable} onChange={(e) => setTDeliverable(e.target.value)} placeholder="What counts as done" /></div>
            <div className="field">
              <label>Owner</label>
              <select value={tOwner} onChange={(e) => setTOwner(e.target.value)}>
                <option value="">Unassigned</option>
                {data.members.map((m) => <option key={m._id} value={m._id}>{m.name} ({m.role})</option>)}
              </select>
            </div>
            <div className="field">
              <label>Reviewer</label>
              <select value={tReviewer} onChange={(e) => setTReviewer(e.target.value)}>
                <option value="">Owner / Manager</option>
                {data.members.map((m) => <option key={m._id} value={m._id}>{m.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Depends on (optional)</label>
              <select value={tDep} onChange={(e) => setTDep(e.target.value)}>
                <option value="">None</option>
                {data.items.filter((i) => i.status !== 'completed').map((i) => <option key={i._id} value={i._id}>{i.title}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Priority &amp; estimate (min)</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <select value={tPriority} onChange={(e) => setTPriority(e.target.value as 'urgent' | 'high' | 'normal' | 'low')}>
                  <option value="urgent">Urgent</option><option value="high">High</option><option value="normal">Normal</option><option value="low">Low</option>
                </select>
                <input type="number" min={0} value={tEst} onChange={(e) => setTEst(e.target.value)} style={{ width: 90 }} />
              </div>
            </div>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, fontSize: 13 }}>
            <input type="checkbox" checked={tReviewReq} onChange={(e) => setTReviewReq(e.target.checked)} />
            Require durable artifact &amp; human review before completion
          </label>
          <button type="submit" className="btn btn-primary" disabled={!tParentId}>Create work item</button>
        </form>
      )}

      {viewMode === 'board' ? (
        <div className="kanban-board" aria-label="Work Kanban board">
          {STATUS_COLS.map((col) => {
            const colItems = data.items.filter((i) => i.status === col.id);
            return (
              <section
                key={col.id}
                className="kanban-col"
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (!dragId) return;
                  const found = data.items.find((x) => x._id === dragId);
                  setDragId(null);
                  if (found && found.status !== col.id) void moveStatus(found, col.id);
                }}
              >
                <div className="kanban-col-head">
                  <b>{col.label}</b>
                  <span className="pill">{colItems.length}</span>
                </div>
                <div style={{ display: 'grid', gap: 8 }}>
                  {colItems.length === 0 ? (
                    <div className="row-sub" style={{ fontSize: 12, padding: '8px 4px' }}>Empty</div>
                  ) : colItems.map((item) => (
                    <article
                      key={item._id}
                      draggable
                      onDragStart={() => setDragId(item._id)}
                      className="kanban-card"
                      onClick={() => setSelected(item._id)}
                    >
                      <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{item.title}</div>
                      <div className="row-sub" style={{ fontSize: 12 }}>{parentLabel(item)}</div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8, alignItems: 'center' }}>
                        <span className="pill" style={{ fontSize: 11 }}>{item.ownerMemberId ? (memMap.get(item.ownerMemberId) ?? 'Member') : 'Unassigned'}</span>
                        {item.artifacts.length > 0 && <span className="row-sub" style={{ fontSize: 11 }}><Paperclip size={11} /> {item.artifacts.length}</span>}
                        {item.blockerReason && <span className="pill warn" style={{ fontSize: 11 }}><AlertCircle size={11} /> Blocked</span>}
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="panel table-wrap">
          <table className="data-table">
            <thead><tr><th>Task</th><th>Parent</th><th>Owner</th><th>Status</th><th>Evidence</th><th>Move</th></tr></thead>
            <tbody>
              {data.items.length === 0 ? (
                <tr><td colSpan={6} className="row-sub">No work items match this view.</td></tr>
              ) : data.items.map((item) => (
                <tr key={item._id}>
                  <td>
                    <button type="button" onClick={() => setSelected(item._id)} style={{ background: 'none', border: 0, padding: 0, fontWeight: 600, cursor: 'pointer', color: 'var(--text)', textAlign: 'left' }}>
                      {item.title}
                    </button>
                    <div className="row-sub">{item.deliverable}</div>
                  </td>
                  <td className="row-sub">{parentLabel(item)}</td>
                  <td>{item.ownerMemberId ? (memMap.get(item.ownerMemberId) ?? 'Member') : 'Unassigned'}</td>
                  <td><span className={`pill ${item.status === 'completed' ? 'ok' : item.status === 'waiting' || item.status === 'in_review' ? 'warn' : ''}`}>{item.status.replace(/_/g, ' ')}</span></td>
                  <td className="row-sub tabular">{item.artifacts.length} file(s)</td>
                  <td>
                    <select aria-label={`Status for ${item.title}`} value={item.status} onChange={(e) => void moveStatus(item, e.target.value as WorkStatus)}>
                      {STATUS_COLS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                      <option value="cancelled">Cancelled</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <div role="dialog" aria-modal="true" aria-label={selected.title} className="drawer-backdrop" onClick={() => setSelected('')}>
          <aside className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
              <div>
                <div className="row-sub">{selected.parentType === 'deal' ? <Link to={`/deals/${selected.parentId}`}>{parentLabel(selected)}</Link> : parentLabel(selected)} · v{selected.version}</div>
                <h2 style={{ margin: '4px 0 0' }}>{selected.title}</h2>
              </div>
              <button type="button" className="btn" aria-label="Close detail" onClick={() => setSelected('')}><X size={15} /></button>
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
              <select aria-label="Change status" value={selected.status} onChange={(e) => void moveStatus(selected, e.target.value as WorkStatus)}>
                {STATUS_COLS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                <option value="cancelled">Cancelled</option>
              </select>
              <span className="pill">{selected.priority}</span>
              {selected.ownerMemberId && <span className="pill">{memMap.get(selected.ownerMemberId) ?? 'Member'}</span>}
            </div>

            <div style={{ marginTop: 14, fontSize: 13 }}>
              <div><b>Deliverable:</b> {selected.deliverable}</div>
              {selected.blockerReason && <div className="alert warn" style={{ marginTop: 8 }}>{selected.blockerReason}</div>}
            </div>

            <div style={{ marginTop: 16 }}>
              <h3>Deliverable artifacts ({selected.artifacts.length})</h3>
              {selected.artifacts.map((a) => (
                <div key={a.version} className="service-card" style={{ padding: '8px 12px', marginBottom: 6, fontSize: 13 }}>
                  <b>v{a.version} · {a.label}</b>
                  <div className="row-sub"><a href={a.locator} target="_blank" rel="noreferrer">{a.locator}</a></div>
                </div>
              ))}
              <form onSubmit={(e) => void addArtifact(selected, e)} style={{ display: 'grid', gap: 8, marginTop: 8 }}>
                <input required placeholder="Artifact label" value={artLabel} onChange={(e) => setArtLabel(e.target.value)} />
                <input required placeholder="https:// durable URL or reference" value={artLocator} onChange={(e) => setArtLocator(e.target.value)} />
                <button type="submit" className="btn"><Paperclip size={13} /> Attach artifact</button>
              </form>
            </div>

            {selected.status === 'in_review' && (
              <div style={{ marginTop: 16, padding: 12, borderRadius: 8, background: 'var(--selected)', border: '1px solid #d9d4fc' }}>
                <h3 style={{ marginTop: 0 }}>Human review</h3>
                <textarea rows={2} placeholder="Review note or requested revisions" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-primary" onClick={() => void decideReview(selected, 'approved')}><Check size={14} /> Approve</button>
                  <button type="button" className="btn" onClick={() => void decideReview(selected, 'revision_requested')}><RotateCcw size={14} /> Request revision</button>
                </div>
              </div>
            )}

            {selected.reviews.length > 0 && (
              <div style={{ marginTop: 16 }}>
                <h3>Review history</h3>
                {selected.reviews.map((r) => (
                  <div key={r.id} className="row-sub" style={{ padding: '6px 0', borderTop: '1px solid var(--border)' }}>
                    <b>{r.decision.replace(/_/g, ' ')}</b> — {r.note} ({new Date(r.at).toLocaleString()})
                  </div>
                ))}
              </div>
            )}

            <div style={{ marginTop: 16 }}>
              <h3>Comments ({selected.comments.length})</h3>
              {selected.comments.map((c) => (
                <div key={c.id} className="row-sub" style={{ padding: '6px 0', borderTop: '1px solid var(--border)' }}>
                  <b>{memMap.get(c.authorMemberId) ?? 'Member'}:</b> {c.text}
                </div>
              ))}
              <form onSubmit={(e) => void submitComment(selected, e)} style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <input style={{ flex: 1 }} placeholder="Add comment…" value={commentText} onChange={(e) => setCommentText(e.target.value)} />
                <button type="submit" className="btn">Post</button>
              </form>
            </div>
          </aside>
        </div>
      )}
    </main>
  );
}
