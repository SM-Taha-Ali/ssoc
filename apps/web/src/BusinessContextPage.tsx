import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Check, X, History, Lightbulb, Sparkles } from 'lucide-react';
import { apiFetch } from './api';
import { CardsSkeleton } from './Skeletons';
import { ProposalReviewCard, type ConfigProposalRecord, type OrgSettingsDoc } from './SettingsPanels';

interface FieldMeta {
  status: 'owner_confirmed' | 'verified_evidence' | 'ai_recommended' | 'assumption' | 'unknown';
  note?: string;
  source?: string;
  updatedAt?: string;
}

interface Readiness {
  businessContext: 'not_started' | 'draft' | 'approved';
  assistantConnectivity: 'disconnected' | 'connected';
  marketResearch: 'none' | 'recorded';
  campaignReadiness: 'missing' | 'pending_review' | 'active' | 'ended';
  prospectDiscovery: 'blocked_context' | 'needs_campaign' | 'ready';
  liveOutreach: 'simulation' | 'blocked_channel' | 'ready';
  dailyOperations: 'idle' | 'ready' | 'active_run';
}

interface BusinessContextData {
  organization: OrgSettingsDoc & {
    businessContextVersion?: number;
    businessContextStatus?: 'unconfigured' | 'draft' | 'pending_review' | 'approved';
    businessContextUpdatedAt?: string;
    businessContext?: {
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
    };
  };
  currentUserRole: string;
  summary: { version: number; status: string; summary: string; updatedAt?: string; constraints: string[]; hasDraft: boolean; learningsCount: number };
  readiness: {
    businessContext: 'not_started' | 'draft' | 'pending_review' | 'approved';
    assistantConnectivity: 'disconnected' | 'connected';
    marketResearch: 'none' | 'recorded';
    campaignReadiness: 'missing' | 'pending_review' | 'active' | 'ended';
    prospectDiscovery: 'blocked_context' | 'needs_campaign' | 'ready';
    liveOutreach: 'simulation' | 'blocked_channel' | 'ready';
    dailyOperations: 'idle' | 'ready' | 'active_run';
  };
  missing: string[];
  fieldMeta: Record<string, FieldMeta>;
  draftNotes: { answered: Record<string, string>; openQuestions: string[]; updatedAt: string } | null;
  proposals: ConfigProposalRecord[];
  versions: Array<{ _id: string; version: number; summary: string; changedSections: string[]; source: string; createdAt: string }>;
  learnings: Array<{ _id: string; observation: string; impact: string; evidenceRef?: string; playbookVersion?: string; status: string; createdAt: string }>;
}

const META_LABELS: Record<string, { label: string; cls: string }> = {
  owner_confirmed: { label: 'Owner confirmed', cls: 'ok' },
  verified_evidence: { label: 'Verified evidence', cls: 'ok' },
  ai_recommended: { label: 'AI recommended', cls: 'warn' },
  assumption: { label: 'Assumption', cls: 'warn' },
  unknown: { label: 'Unknown', cls: '' }
};

function readinessPill(val: string) {
  if (['approved', 'connected', 'recorded', 'active', 'ready', 'active_run'].includes(val)) return 'ok';
  if (['draft', 'pending_review', 'simulation', 'needs_campaign', 'ended'].includes(val)) return 'warn';
  return '';
}

function MetaBadge({ meta }: { meta?: FieldMeta }) {
  if (!meta) return null;
  const info = META_LABELS[meta.status] ?? { label: meta.status, cls: '' };
  return (
    <span className={`pill ${info.cls}`} style={{ fontSize: 11, padding: '2px 8px' }}>
      {info.label}
    </span>
  );
}

function EditableTextSection({
  title,
  fieldKey,
  value,
  meta,
  isOwner,
  multiline = true,
  placeholder,
  onSave
}: {
  title: string;
  fieldKey: string;
  value: string;
  meta?: FieldMeta;
  isOwner: boolean;
  multiline?: boolean;
  placeholder?: string;
  onSave: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await onSave({ [fieldKey]: draft.trim() });
      setEditing(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel panel-pad">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h2 style={{ margin: 0, fontSize: 15 }}>{title}</h2>
          <MetaBadge meta={meta} />
        </div>
        {isOwner && !editing && (
          <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 10px' }} onClick={() => { setDraft(value); setEditing(true); }}>
            <Pencil size={12} /> Edit
          </button>
        )}
      </div>
      {editing ? (
        <div>
          {multiline ? (
            <textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder} style={{ width: '100%' }} />
          ) : (
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder} style={{ width: '100%' }} />
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}><Check size={13} /> {busy ? 'Saving…' : 'Save'}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => setEditing(false)}><X size={13} /> Cancel</button>
          </div>
        </div>
      ) : (
        <div className="row-sub" style={{ whiteSpace: 'pre-wrap', color: value ? 'var(--text)' : 'var(--muted)' }}>
          {value || 'Not established yet.'}
        </div>
      )}
      {meta?.source && <div className="row-sub" style={{ fontSize: 11, marginTop: 6 }}>Source: {meta.source}</div>}
    </div>
  );
}

function EditableListSection({
  title,
  fieldKey,
  items,
  meta,
  isOwner,
  placeholder,
  extraToggle,
  onSave
}: {
  title: string;
  fieldKey: string;
  items: string[];
  meta?: FieldMeta;
  isOwner: boolean;
  placeholder?: string;
  extraToggle?: { label: string; key: string; checked: boolean };
  onSave: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(items.join('\n'));
  const [toggleVal, setToggleVal] = useState(Boolean(extraToggle?.checked));
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      const list = draft.split('\n').map((s) => s.trim()).filter(Boolean);
      const patch: Record<string, unknown> = { [fieldKey]: list };
      if (extraToggle) patch[extraToggle.key] = toggleVal;
      await onSave(patch);
      setEditing(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel panel-pad">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h2 style={{ margin: 0, fontSize: 15 }}>{title}</h2>
          <MetaBadge meta={meta} />
        </div>
        {isOwner && !editing && (
          <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 10px' }} onClick={() => { setDraft(items.join('\n')); setToggleVal(Boolean(extraToggle?.checked)); setEditing(true); }}>
            <Pencil size={12} /> Edit
          </button>
        )}
      </div>
      {editing ? (
        <div>
          <textarea rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder ?? 'One item per line'} style={{ width: '100%' }} />
          {extraToggle && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 13 }}>
              <input type="checkbox" checked={toggleVal} onChange={(e) => setToggleVal(e.target.checked)} />
              <span>{extraToggle.label}</span>
            </label>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}><Check size={13} /> {busy ? 'Saving…' : 'Save'}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => setEditing(false)}><X size={13} /> Cancel</button>
          </div>
        </div>
      ) : items.length > 0 ? (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, display: 'grid', gap: 4 }}>
          {items.map((x, i) => <li key={i}>{x}</li>)}
        </ul>
      ) : extraToggle?.checked ? (
        <span className="pill ok">Explicitly confirmed: none</span>
      ) : (
        <div className="row-sub">Not established yet.</div>
      )}
    </div>
  );
}

export function BusinessContextPage() {
  const qc = useQueryClient();
  const [msg, setMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const { data, isLoading, error } = useQuery({
    queryKey: ['business-context'],
    queryFn: () => apiFetch<BusinessContextData>('/v2/business-context')
  });

  const refreshAll = async () => {
    await qc.invalidateQueries({ queryKey: ['business-context'] });
    await qc.invalidateQueries({ queryKey: ['settings'] });
    await qc.invalidateQueries({ queryKey: ['today'] });
  };

  const notice = (text: string, isErr?: boolean) => {
    if (isErr) { setErrMsg(text); setMsg(''); }
    else { setMsg(text); setErrMsg(''); }
  };

  async function savePatch(patch: Record<string, unknown>) {
    try {
      await apiFetch('/v2/workspaces/policy', { method: 'PATCH', json: patch });
      await refreshAll();
      notice('Business Context updated and versioned.');
    } catch (e) {
      notice(e instanceof Error ? e.message : 'Failed to save', true);
      throw e;
    }
  }

  if (isLoading) return <CardsSkeleton count={4} />;
  if (error || !data) {
    return <main className="page"><div className="alert bad">{error instanceof Error ? error.message : 'Failed to load Business Context'}</div></main>;
  }

  const { organization: org, summary, readiness, missing, fieldMeta, draftNotes, proposals, versions, learnings } = data;
  const bc = org.businessContext ?? {};
  const isOwner = data.currentUserRole === 'owner';
  const pendingProposals = proposals.filter((p) => p.status === 'pending_owner_review');

  const readinessItems: Array<{ label: string; value: string }> = [
    { label: 'Business context', value: readiness.businessContext },
    { label: 'Assistant', value: readiness.assistantConnectivity },
    { label: 'Market research', value: readiness.marketResearch },
    { label: 'Campaigns', value: readiness.campaignReadiness },
    { label: 'Discovery', value: readiness.prospectDiscovery },
    { label: 'Outreach mode', value: readiness.liveOutreach },
    { label: 'Daily ops', value: readiness.dailyOperations }
  ];

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Business Context</h1>
          <div className="row-sub" style={{ marginTop: 4 }}>
            Canonical organization knowledge hydrated across every connected AI assistant · v{summary.version}
            {summary.updatedAt ? ` · Updated ${new Date(summary.updatedAt).toLocaleString()}` : ''}
          </div>
        </div>
        <span className={`pill ${readinessPill(readiness.businessContext)}`}>
          {readiness.businessContext === 'approved'
            ? 'Approved context'
            : readiness.businessContext === 'pending_review'
              ? 'Pending review'
              : readiness.businessContext === 'draft'
                ? 'Draft (not approved)'
                : 'Not started'}
        </span>
      </div>

      {isOwner && readiness.businessContext !== 'approved' && (
        <div className="alert warn" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span>
            <b>Explicit approval required:</b> Editing fields saves a draft only. Approve Business Context to enable prospect discovery and autonomous campaign planning.
          </span>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void savePatch({ approveBusinessContext: true })}
          >
            <Check size={14} /> Approve Business Context
          </button>
        </div>
      )}

      {readiness.businessContext === 'approved' && pendingProposals.length > 0 && (
        <div className="alert ok">
          Approved <b>v{summary.version}</b> remains active while <b>{pendingProposals.length}</b> proposed revision(s) await owner review below.
        </div>
      )}

      {msg && <div className="alert ok" role="status">{msg}</div>}
      {errMsg && <div className="alert bad" role="alert">{errMsg}</div>}

      <section className="panel panel-pad" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>Executive summary</h2>
          <Link to="/settings?tab=services" className="btn" style={{ minHeight: 30, padding: '4px 10px' }}>Manage offers in Settings</Link>
        </div>
        <p style={{ margin: '0 0 14px', fontSize: 14, lineHeight: 1.55 }}>{summary.summary}</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {readinessItems.map((r) => (
            <span key={r.label} className={`pill ${readinessPill(r.value)}`} style={{ fontSize: 12 }}>
              {r.label}: {r.value.replace(/_/g, ' ')}
            </span>
          ))}
        </div>
        {missing.length > 0 && (
          <div className="row-sub" style={{ marginTop: 12 }}>
            <b>Still missing:</b> {missing.map((m) => m.replace(/_/g, ' ')).join(', ')}
          </div>
        )}
      </section>

      {pendingProposals.length > 0 && (
        <section style={{ display: 'grid', gap: 14, marginBottom: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={16} color="var(--primary)" aria-hidden="true" />
            <h2 style={{ margin: 0 }}>AI-proposed updates ({pendingProposals.length})</h2>
          </div>
          {pendingProposals.map((p) => (
            <ProposalReviewCard key={p._id} proposal={p} org={org} isOwner={isOwner} onSaved={refreshAll} onNotice={notice} />
          ))}
        </section>
      )}

      {draftNotes && (
        <section className="panel panel-pad" style={{ marginBottom: 20, borderColor: '#f5d89a', background: '#fffcf5' }}>
          <h2>Resumable onboarding draft</h2>
          <div className="row-sub" style={{ marginBottom: 8 }}>Last updated {new Date(draftNotes.updatedAt).toLocaleString()}</div>
          {Object.keys(draftNotes.answered).length > 0 && (
            <ul style={{ margin: '0 0 10px 18px', fontSize: 13 }}>
              {Object.entries(draftNotes.answered).map(([k, v]) => <li key={k}><b>{k}:</b> {v}</li>)}
            </ul>
          )}
          {draftNotes.openQuestions.length > 0 && (
            <div className="row-sub"><b>Open questions:</b> {draftNotes.openQuestions.join(' · ')}</div>
          )}
        </section>
      )}

      <div className="form-grid-2" style={{ alignItems: 'start', marginBottom: 24 }}>
        <EditableTextSection title="Executive summary & identity" fieldKey="executiveSummary" value={bc.executiveSummary ?? ''} meta={fieldMeta.executiveSummary} isOwner={isOwner} placeholder="What the business does, who it serves, and its commercial focus." onSave={savePatch} />
        <EditableTextSection title="Positioning" fieldKey="positioning" value={org.positioning ?? ''} meta={fieldMeta.positioning} isOwner={isOwner} placeholder="How the business differentiates in the market." onSave={savePatch} />
        <EditableListSection title="Business objectives" fieldKey="objectives" items={bc.objectives ?? []} meta={fieldMeta.objectives} isOwner={isOwner} onSave={savePatch} />
        <EditableListSection title="Strategic priorities" fieldKey="strategicPriorities" items={bc.strategicPriorities ?? []} meta={fieldMeta.strategicPriorities} isOwner={isOwner} onSave={savePatch} />
        <EditableListSection title="Core capabilities" fieldKey="coreCapabilities" items={bc.coreCapabilities ?? []} meta={fieldMeta.coreCapabilities} isOwner={isOwner} onSave={savePatch} />
        <EditableTextSection title="Competitive differentiation" fieldKey="differentiation" value={bc.differentiation ?? ''} meta={fieldMeta.differentiation} isOwner={isOwner} onSave={savePatch} />
        <EditableListSection title="Ideal customer profiles (ICPs)" fieldKey="icps" items={org.icps ?? []} meta={fieldMeta.icps} isOwner={isOwner} onSave={savePatch} />
        <EditableListSection title="Geographic preferences" fieldKey="allowedTerritories" items={org.allowedTerritories ?? []} meta={fieldMeta.allowedTerritories} isOwner={isOwner} onSave={savePatch} />
        <EditableTextSection title="Commercial & pricing model" fieldKey="pricingNotes" value={org.pricingNotes ?? ''} meta={fieldMeta.pricingNotes} isOwner={isOwner} onSave={savePatch} />
        <EditableTextSection title="Delivery constraints" fieldKey="deliveryConstraints" value={bc.deliveryConstraints ?? ''} meta={fieldMeta.deliveryConstraints} isOwner={isOwner} onSave={savePatch} />
        <EditableListSection title="Credibility & proof" fieldKey="proofLibrary" items={org.proofLibrary ?? []} meta={fieldMeta.proofLibrary} isOwner={isOwner} extraToggle={{ label: 'Explicitly confirmed: no historical client proof yet', key: 'explicitlyNoProof', checked: Boolean(bc.explicitlyNoProof) }} onSave={savePatch} />
        <EditableListSection title="Ethical & industry exclusions" fieldKey="prohibitedIndustries" items={org.prohibitedIndustries ?? []} meta={fieldMeta.prohibitedIndustries} isOwner={isOwner} extraToggle={{ label: 'Explicitly confirmed: no industry exclusions', key: 'explicitlyNoExclusions', checked: Boolean(bc.explicitlyNoExclusions) }} onSave={savePatch} />
        <EditableTextSection title="Sales preferences" fieldKey="salesPreferences" value={bc.salesPreferences ?? ''} meta={fieldMeta.salesPreferences} isOwner={isOwner} onSave={savePatch} />
        <div className="panel panel-pad">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h2 style={{ margin: 0, fontSize: 15 }}>Services &amp; offers ({org.services?.length ?? 0})</h2>
            <Link to="/settings?tab=services" className="btn" style={{ minHeight: 28, padding: '2px 10px' }}>Edit</Link>
          </div>
          {(org.services ?? []).length === 0 ? (
            <div className="row-sub">No productized offers configured yet.</div>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, display: 'grid', gap: 4 }}>
              {(org.services ?? []).map((s, i) => (
                <li key={i}><b>{s.name}</b>{s.pricingGuidance ? ` (${s.pricingGuidance})` : ''} — {s.description}</li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <section className="panel panel-pad" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <Lightbulb size={16} color="var(--primary)" aria-hidden="true" />
          <h2 style={{ margin: 0 }}>Observed commercial learnings ({learnings.length})</h2>
        </div>
        <div className="row-sub" style={{ marginBottom: 10 }}>
          Recorded separately from approved Business Context facts. Learnings inform recommendations but never rewrite confirmed objectives, pricing, exclusions, or permissions.
        </div>
        {learnings.length === 0 ? (
          <div className="row-sub">No observed commercial learnings recorded yet.</div>
        ) : learnings.map((l) => (
          <div key={l._id} style={{ padding: '10px 0', borderTop: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
              <b style={{ fontSize: 13 }}>{l.observation}</b>
              <span className={`pill ${l.status === 'recommended_update' ? 'warn' : ''}`}>{l.status.replace(/_/g, ' ')}</span>
            </div>
            <div className="row-sub" style={{ marginTop: 3 }}>Impact: {l.impact}{l.playbookVersion ? ` · ${l.playbookVersion}` : ''}{l.evidenceRef ? ` · ${l.evidenceRef}` : ''}</div>
          </div>
        ))}
      </section>

      <details className="panel panel-pad">
        <summary style={{ cursor: 'pointer', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
          <History size={15} aria-hidden="true" /> Version history ({versions.length})
        </summary>
        {versions.length === 0 ? (
          <div className="row-sub" style={{ marginTop: 10 }}>No approved context versions recorded yet.</div>
        ) : (
          <div style={{ marginTop: 10 }}>
            {versions.map((v) => (
              <div key={v._id} style={{ padding: '10px 0', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <b>v{v.version}</b> · {v.summary}
                  <div className="row-sub">Changed: {v.changedSections.join(', ')} · Source: {v.source}</div>
                </div>
                <span className="row-sub tabular">{new Date(v.createdAt).toLocaleString()}</span>
              </div>
            ))}
          </div>
        )}
      </details>
    </main>
  );
}
