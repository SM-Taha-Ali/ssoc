import React, { useState } from 'react';
import { Plus, Trash2, Check, X, Sparkles, ShieldAlert } from 'lucide-react';
import { apiFetch } from './api';

export interface ServiceOffer {
  name: string;
  description: string;
  pricingGuidance?: string;
  typicalHours?: number;
  exclusions?: string;
}

export type LegalFinancialStatus = 'planned' | 'pending' | 'configured' | 'verified' | 'operational';

export interface PaymentProviderConfig {
  id: 'payoneer_manual' | 'bank_swift' | 'upwork_manual' | 'stripe' | 'safepay';
  label: string;
  status: LegalFinancialStatus;
  accountRef?: string;
  instructions?: string;
  defaultCheckoutUrl?: string;
}

export interface LegalIdentityDoc {
  commercialBrand: string;
  registeredLegalName?: string;
  incorporationJurisdiction?: string;
  companyRegNumber?: string;
  ntn?: string;
  taxRegistrations?: string[];
  registeredAddress?: string;
  operatingAddress?: string;
  website?: string;
  authorizedRepresentatives?: string[];
  defaultCurrency: string;
  supportedCurrencies: string[];
  paymentProviders: PaymentProviderConfig[];
  legalStatus: LegalFinancialStatus;
  financialStatus: LegalFinancialStatus;
}

export interface OrgSettingsDoc {
  name: string;
  slug: string;
  website?: string;
  positioning?: string;
  profile: string;
  services?: ServiceOffer[];
  icps?: string[];
  pricingNotes?: string;
  legalIdentity?: LegalIdentityDoc;
  timezone: string;
  simulationMode: boolean;
  policyVersion: string;
  rules: string[];
  allowedSectors: string[];
  prohibitedIndustries: string[];
  allowedTerritories: string[];
  holidays: string[];
  dailyCapacityMinutes: number;
  maxActiveDeals: number;
  maxNewDecisions: number;
  maxOutboundReviews: number;
  maxProjectHours: number;
  permittedChannels: string[];
  proofLibrary: string[];
}

export interface ConfigProposalRecord {
  _id: string;
  status: 'pending_owner_review' | 'approved' | 'partially_approved' | 'rejected';
  summary: string;
  rationale: string;
  questions: string[];
  sources: Array<{ url: string; title: string; accessed: string; limitation?: string }>;
  changes: Record<string, unknown>;
  appliedKeys?: string[];
  rejectedKeys?: string[];
  playbookVersion?: string;
  createdAt: string;
}

const FIELD_LABELS: Record<string, string> = {
  website: 'Website',
  positioning: 'Positioning',
  profile: 'Organization profile',
  services: 'Services & offers',
  allowedSectors: 'Target industries',
  icps: 'Ideal customer profiles',
  allowedTerritories: 'Target markets',
  pricingNotes: 'Pricing guidance',
  prohibitedIndustries: 'Industry exclusions',
  proofLibrary: 'Proof library',
  rules: 'Commercial rules',
  maxProjectHours: 'Max project hours',
  dailyCapacityMinutes: 'Daily review minutes',
  maxActiveDeals: 'Max active deals',
  maxNewDecisions: 'Max new decisions / day',
  maxOutboundReviews: 'Max outbound reviews / day',
  permittedChannels: 'Permitted channels'
};

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function linesToList(text: string): string[] {
  return text.split('\n').map((s) => s.trim()).filter(Boolean);
}

function formatVal(val: unknown): string {
  if (val === undefined || val === null || val === '') return 'Not set';
  if (Array.isArray(val)) {
    if (val.length === 0) return 'None';
    if (typeof val[0] === 'object' && val[0] !== null) {
      return val.map((item) => {
        const s = item as ServiceOffer;
        return `${s.name}${s.pricingGuidance ? ` (${s.pricingGuidance})` : ''}: ${s.description}`;
      }).join('\n');
    }
    return val.join(', ');
  }
  return String(val);
}

export function OrganizationTab({
  org,
  proposals,
  isOwner,
  onSaved,
  onNotice
}: {
  org: OrgSettingsDoc;
  proposals: ConfigProposalRecord[];
  isOwner: boolean;
  onSaved: () => Promise<void>;
  onNotice: (msg: string, isError?: boolean) => void;
}) {
  const [name, setName] = useState(org.name);
  const [website, setWebsite] = useState(org.website ?? '');
  const [timezone, setTimezone] = useState(org.timezone);
  const [positioning, setPositioning] = useState(org.positioning ?? '');
  const [profile, setProfile] = useState(org.profile);
  const [saving, setSaving] = useState(false);

  const pendingProposals = proposals.filter((p) => p.status === 'pending_owner_review');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/v2/workspaces/policy', {
        method: 'PATCH',
        json: {
          name: name.trim(),
          website: website.trim() || undefined,
          timezone: timezone.trim(),
          positioning: positioning.trim() || undefined,
          profile: profile.trim()
        }
      });
      await onSaved();
      onNotice('Organization profile saved.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to save organization', true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 20 }}>
      {pendingProposals.length > 0 && (
        <div style={{ display: 'grid', gap: 14 }}>
          {pendingProposals.map((p) => (
            <ProposalReviewCard key={p._id} proposal={p} org={org} isOwner={isOwner} onSaved={onSaved} onNotice={onNotice} />
          ))}
        </div>
      )}

      <form onSubmit={save} className="panel panel-pad">
        <h2>Organization identity</h2>
        <div className="row-sub" style={{ marginBottom: 14 }}>
          Your connected AI assistant reads this profile before researching markets or qualifying opportunities. Say <b>“Start my sales day”</b> in your assistant to have it research your website and propose updates here.
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="org-name">Organization name</label>
            <input id="org-name" required disabled={!isOwner} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="org-website">Website</label>
            <input id="org-website" type="url" disabled={!isOwner} value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://example.com" />
          </div>
          <div className="field">
            <label htmlFor="org-tz">Business timezone (IANA)</label>
            <input id="org-tz" required disabled={!isOwner} value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="Asia/Karachi" />
          </div>
        </div>
        <div className="field">
          <label htmlFor="org-pos">Positioning statement</label>
          <textarea id="org-pos" rows={2} disabled={!isOwner} value={positioning} onChange={(e) => setPositioning(e.target.value)} placeholder="Who you serve, what problem you solve, and why buyers hire you instead of alternatives." />
        </div>
        <div className="field">
          <label htmlFor="org-profile">Detailed company profile</label>
          <textarea id="org-profile" rows={4} disabled={!isOwner} value={profile} onChange={(e) => setProfile(e.target.value)} placeholder="Capabilities, delivery model, real strengths, and constraints. Never fabricate client relationships or case studies." />
        </div>
        {isOwner ? (
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save organization'}</button>
        ) : (
          <div className="row-sub">Only workspace owners can edit organization settings.</div>
        )}
      </form>

      {proposals.some((p) => p.status !== 'pending_owner_review') && (
        <details className="panel panel-pad">
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Past configuration proposals ({proposals.filter((p) => p.status !== 'pending_owner_review').length})</summary>
          <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
            {proposals.filter((p) => p.status !== 'pending_owner_review').map((p) => (
              <div key={p._id} style={{ padding: '10px 0', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{p.summary}</div>
                  <div className="row-sub">{new Date(p.createdAt).toLocaleString()} · Applied: {(p.appliedKeys ?? []).map((k) => FIELD_LABELS[k] ?? k).join(', ') || 'None'}</div>
                </div>
                <span className={`pill ${p.status === 'rejected' ? 'bad' : 'ok'}`}>{p.status.replace(/_/g, ' ')}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

export function ProposalReviewCard({
  proposal,
  org,
  isOwner,
  onSaved,
  onNotice
}: {
  proposal: ConfigProposalRecord;
  org: OrgSettingsDoc;
  isOwner: boolean;
  onSaved: () => Promise<void>;
  onNotice: (msg: string, isError?: boolean) => void;
}) {
  const keys = Object.keys(proposal.changes);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(keys));
  const [busy, setBusy] = useState(false);

  function toggle(k: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  async function decide(decision: 'approved' | 'rejected') {
    setBusy(true);
    try {
      await apiFetch(`/v2/config-proposals/${proposal._id}/decision`, {
        method: 'POST',
        json: {
          decision,
          ...(decision === 'approved' ? { selectedKeys: [...selected] } : {}),
          requestKey: uuid()
        }
      });
      await onSaved();
      onNotice(decision === 'approved' ? `Applied ${selected.size} proposed change(s).` : 'Configuration proposal rejected.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Decision failed', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel panel-pad" style={{ borderColor: '#c9c2fa', background: '#fbfaff' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Sparkles size={16} color="var(--primary)" aria-hidden="true" />
          <h2 style={{ margin: 0 }}>AI proposal: {proposal.summary}</h2>
        </div>
        <span className="pill warn">Pending owner review</span>
      </div>
      <p className="row-sub" style={{ marginTop: 0 }}>{proposal.rationale}</p>

      <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
        {keys.map((k) => {
          const current = (org as unknown as Record<string, unknown>)[k];
          const proposed = proposal.changes[k];
          return (
            <label key={k} className="diff-card">
              <input type="checkbox" disabled={!isOwner || busy} checked={selected.has(k)} onChange={() => toggle(k)} style={{ marginTop: 3 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>{FIELD_LABELS[k] ?? k}</div>
                <div className="diff-grid">
                  <div>
                    <div className="row-sub" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.04em' }}>Current</div>
                    <div className="diff-val">{formatVal(current)}</div>
                  </div>
                  <div>
                    <div className="row-sub" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.04em', color: 'var(--primary)' }}>Proposed</div>
                    <div className="diff-val proposed">{formatVal(proposed)}</div>
                  </div>
                </div>
              </div>
            </label>
          );
        })}
      </div>

      {proposal.questions.length > 0 && (
        <div className="alert warn" style={{ marginTop: 14, marginBottom: 0 }}>
          <b>Open questions needing your answer:</b>
          <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
            {proposal.questions.map((q, i) => <li key={i}>{q}</li>)}
          </ul>
        </div>
      )}

      {proposal.sources.length > 0 && (
        <div className="row-sub" style={{ marginTop: 10 }}>
          Sources: {proposal.sources.map((s, i) => (
            <span key={i}>{i > 0 ? ' · ' : ''}<a href={s.url} target="_blank" rel="noreferrer">{s.title}</a></span>
          ))}
        </div>
      )}

      {isOwner && (
        <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-primary" disabled={busy || selected.size === 0} onClick={() => void decide('approved')}>
            <Check size={14} /> Apply {selected.size === keys.length ? 'all changes' : `${selected.size} selected`}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void decide('rejected')}>
            <X size={14} /> Reject proposal
          </button>
        </div>
      )}
    </div>
  );
}

export function ServicesOffersTab({
  org,
  isOwner,
  onSaved,
  onNotice
}: {
  org: OrgSettingsDoc;
  isOwner: boolean;
  onSaved: () => Promise<void>;
  onNotice: (msg: string, isError?: boolean) => void;
}) {
  const [services, setServices] = useState<ServiceOffer[]>(org.services ?? []);
  const [pricingNotes, setPricingNotes] = useState(org.pricingNotes ?? '');
  const [saving, setSaving] = useState(false);

  function addOffer() {
    setServices((prev) => [...prev, { name: '', description: '', pricingGuidance: '', typicalHours: undefined, exclusions: '' }]);
  }

  function updateOffer(idx: number, patch: Partial<ServiceOffer>) {
    setServices((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  }

  function removeOffer(idx: number) {
    setServices((prev) => prev.filter((_, i) => i !== idx));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = services
      .map((s) => ({
        name: s.name.trim(),
        description: s.description.trim(),
        ...(s.pricingGuidance?.trim() ? { pricingGuidance: s.pricingGuidance.trim() } : {}),
        ...(typeof s.typicalHours === 'number' && !Number.isNaN(s.typicalHours) ? { typicalHours: s.typicalHours } : {}),
        ...(s.exclusions?.trim() ? { exclusions: s.exclusions.trim() } : {})
      }))
      .filter((s) => s.name && s.description);

    setSaving(true);
    try {
      await apiFetch('/v2/workspaces/policy', {
        method: 'PATCH',
        json: { services: cleaned, pricingNotes: pricingNotes.trim() || undefined }
      });
      await onSaved();
      onNotice('Services & offers saved.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to save offers', true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} style={{ display: 'grid', gap: 18 }}>
      <div className="panel panel-pad">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>Services &amp; productized offers</h2>
            <div className="row-sub">Define concrete deliverables, hours, pricing guidance, and scope exclusions.</div>
          </div>
          {isOwner && (
            <button type="button" className="btn" onClick={addOffer}><Plus size={14} /> Add offer</button>
          )}
        </div>

        {services.length === 0 ? (
          <div className="row-sub" style={{ padding: '16px 0' }}>No offers configured yet. Add one manually or ask your AI assistant to propose offers from your website.</div>
        ) : (
          <div style={{ display: 'grid', gap: 14 }}>
            {services.map((s, idx) => (
              <div key={idx} className="service-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', marginBottom: 8 }}>
                  <b>Offer {idx + 1}</b>
                  {isOwner && (
                    <button type="button" className="btn btn-danger" style={{ minHeight: 30, padding: '4px 10px' }} onClick={() => removeOffer(idx)}>
                      <Trash2 size={13} /> Remove
                    </button>
                  )}
                </div>
                <div className="form-grid-2">
                  <div className="field">
                    <label>Offer name</label>
                    <input required disabled={!isOwner} value={s.name} onChange={(e) => updateOffer(idx, { name: e.target.value })} placeholder="e.g. CRM Workflow Pilot" />
                  </div>
                  <div className="field">
                    <label>Pricing guidance</label>
                    <input disabled={!isOwner} value={s.pricingGuidance ?? ''} onChange={(e) => updateOffer(idx, { pricingGuidance: e.target.value })} placeholder="e.g. Fixed $1,500–$3,000 pilot" />
                  </div>
                </div>
                <div className="field">
                  <label>Description &amp; acceptance criteria</label>
                  <textarea required rows={2} disabled={!isOwner} value={s.description} onChange={(e) => updateOffer(idx, { description: e.target.value })} placeholder="Concrete outcome, deliverables, and what counts as done." />
                </div>
                <div className="form-grid-2">
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Typical hours</label>
                    <input type="number" min={0} disabled={!isOwner} value={s.typicalHours ?? ''} onChange={(e) => updateOffer(idx, { typicalHours: e.target.value ? Number(e.target.value) : undefined })} placeholder="e.g. 12" />
                  </div>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Scope exclusions</label>
                    <input disabled={!isOwner} value={s.exclusions ?? ''} onChange={(e) => updateOffer(idx, { exclusions: e.target.value })} placeholder="What is explicitly out of scope" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="panel panel-pad">
        <h2>Pricing policy &amp; floors</h2>
        <div className="field" style={{ marginBottom: 14 }}>
          <label htmlFor="pricing-notes">Pricing notes</label>
          <textarea id="pricing-notes" rows={3} disabled={!isOwner} value={pricingNotes} onChange={(e) => setPricingNotes(e.target.value)} placeholder="Minimum engagement floor, payment milestone terms, currencies accepted, and discounting policy." />
        </div>
        {isOwner && <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save services & pricing'}</button>}
      </div>
    </form>
  );
}

export function CommercialPolicyTab({
  org,
  isOwner,
  onSaved,
  onNotice
}: {
  org: OrgSettingsDoc;
  isOwner: boolean;
  onSaved: () => Promise<void>;
  onNotice: (msg: string, isError?: boolean) => void;
}) {
  const [sectors, setSectors] = useState(org.allowedSectors.join('\n'));
  const [icps, setIcps] = useState((org.icps ?? []).join('\n'));
  const [territories, setTerritories] = useState(org.allowedTerritories.join('\n'));
  const [exclusions, setExclusions] = useState(org.prohibitedIndustries.join('\n'));
  const [rules, setRules] = useState(org.rules.join('\n'));
  const [channels, setChannels] = useState(org.permittedChannels.join('\n'));
  const [maxProjectHours, setMaxProjectHours] = useState(org.maxProjectHours);
  const [holidays, setHolidays] = useState((org.holidays ?? []).join('\n'));
  const [simulationMode, setSimulationMode] = useState(org.simulationMode);
  const [saving, setSaving] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/v2/workspaces/policy', {
        method: 'PATCH',
        json: {
          allowedSectors: linesToList(sectors),
          icps: linesToList(icps),
          allowedTerritories: linesToList(territories),
          prohibitedIndustries: linesToList(exclusions),
          rules: linesToList(rules),
          permittedChannels: linesToList(channels),
          maxProjectHours: Number(maxProjectHours),
          holidays: linesToList(holidays),
          simulationMode
        }
      });
      await onSaved();
      onNotice('Commercial policy saved.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to save policy', true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} style={{ display: 'grid', gap: 18 }}>
      <div className="panel panel-pad">
        <h2>Targeting &amp; exclusions</h2>
        <div className="row-sub" style={{ marginBottom: 14 }}>One entry per line. Target markets can include US, UK, EU, Canada, Australia, or any commercially justified geography.</div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="pol-sectors">Target industries</label>
            <textarea id="pol-sectors" rows={4} disabled={!isOwner} value={sectors} onChange={(e) => setSectors(e.target.value)} placeholder="Digital agencies\nB2B SaaS operations" />
          </div>
          <div className="field">
            <label htmlFor="pol-excl">Industry exclusions (hard stop)</label>
            <textarea id="pol-excl" rows={4} disabled={!isOwner} value={exclusions} onChange={(e) => setExclusions(e.target.value)} placeholder="Gambling\nInterest-only lending" />
          </div>
          <div className="field">
            <label htmlFor="pol-icp">Ideal customer profiles (ICPs)</label>
            <textarea id="pol-icp" rows={4} disabled={!isOwner} value={icps} onChange={(e) => setIcps(e.target.value)} placeholder="10–80 person agency with recurring HubSpot handoff bottlenecks" />
          </div>
          <div className="field">
            <label htmlFor="pol-terr">Target markets / territories</label>
            <textarea id="pol-terr" rows={4} disabled={!isOwner} value={territories} onChange={(e) => setTerritories(e.target.value)} placeholder="United States\nUnited Kingdom\nCanada\nAustralia\nEU" />
          </div>
        </div>
      </div>

      <div className="panel panel-pad">
        <h2>Guardrails, channels &amp; execution mode</h2>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="pol-rules">Commercial rules</label>
            <textarea id="pol-rules" rows={4} disabled={!isOwner} value={rules} onChange={(e) => setRules(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="pol-ch">Permitted outreach channels</label>
            <textarea id="pol-ch" rows={4} disabled={!isOwner} value={channels} onChange={(e) => setChannels(e.target.value)} placeholder="test\nmanual\nemail" />
          </div>
          <div className="field">
            <label htmlFor="pol-hrs">Max project hours</label>
            <input id="pol-hrs" type="number" min={1} max={2000} disabled={!isOwner} value={maxProjectHours} onChange={(e) => setMaxProjectHours(Number(e.target.value))} />
          </div>
          <div className="field">
            <label htmlFor="pol-hol">Holidays (YYYY-MM-DD, one per line)</label>
            <textarea id="pol-hol" rows={2} disabled={!isOwner} value={holidays} onChange={(e) => setHolidays(e.target.value)} />
          </div>
        </div>

        <label className="service-card" style={{ display: 'flex', alignItems: 'flex-start', gap: 12, cursor: isOwner ? 'pointer' : 'default', marginTop: 6, background: simulationMode ? 'var(--subtle)' : '#fff6f6', borderColor: simulationMode ? 'var(--border)' : '#f3c4c9' }}>
          <input type="checkbox" disabled={!isOwner} checked={simulationMode} onChange={(e) => setSimulationMode(e.target.checked)} style={{ marginTop: 3 }} />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
              <ShieldAlert size={15} aria-hidden="true" />
              Simulation mode (safe dry-run)
            </div>
            <div className="row-sub">AI assistants can never disable simulation mode. Keep enabled until verified senders, offers, and exclusions are reviewed.</div>
          </div>
        </label>

        {isOwner && (
          <div style={{ marginTop: 16 }}>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save commercial policy'}</button>
          </div>
        )}
      </div>
    </form>
  );
}

export function ProofLibraryTab({
  org,
  isOwner,
  onSaved,
  onNotice
}: {
  org: OrgSettingsDoc;
  isOwner: boolean;
  onSaved: () => Promise<void>;
  onNotice: (msg: string, isError?: boolean) => void;
}) {
  const [items, setItems] = useState<string[]>(org.proofLibrary ?? []);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  function addItem() {
    const v = draft.trim();
    if (!v) return;
    setItems((prev) => [...prev, v]);
    setDraft('');
  }

  async function save() {
    setSaving(true);
    try {
      await apiFetch('/v2/workspaces/policy', {
        method: 'PATCH',
        json: { proofLibrary: items }
      });
      await onSaved();
      onNotice('Proof library saved.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to save proof library', true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="panel panel-pad">
      <h2>Verified proof library</h2>
      <div className="row-sub" style={{ marginBottom: 14 }}>Only add real case studies, live demos, public repositories, or verifiable client outcomes. Never invent relationships or revenue figures.</div>
      {isOwner && (
        <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
          <input style={{ flex: 1, minWidth: 240 }} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="e.g. Live synthetic demo: https://... or verified outcome summary" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addItem(); } }} />
          <button type="button" className="btn" onClick={addItem}><Plus size={14} /> Add proof</button>
        </div>
      )}
      {items.length === 0 ? (
        <div className="row-sub" style={{ padding: '12px 0' }}>No verified proof items added yet.</div>
      ) : (
        <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
          {items.map((item, idx) => (
            <div key={idx} className="service-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 14px' }}>
              <span style={{ fontSize: 13 }}>{item}</span>
              {isOwner && (
                <button type="button" className="btn btn-danger" style={{ minHeight: 28, padding: '2px 8px' }} onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}>
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {isOwner && (
        <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save proof library'}</button>
      )}
    </div>
  );
}

export function CapacityFormCard({
  org,
  isOwner,
  onSaved,
  onNotice
}: {
  org: OrgSettingsDoc;
  isOwner: boolean;
  onSaved: () => Promise<void>;
  onNotice: (msg: string, isError?: boolean) => void;
}) {
  const [dailyCapacityMinutes, setDailyCapacityMinutes] = useState(org.dailyCapacityMinutes);
  const [maxActiveDeals, setMaxActiveDeals] = useState(org.maxActiveDeals);
  const [maxNewDecisions, setMaxNewDecisions] = useState(org.maxNewDecisions);
  const [maxOutboundReviews, setMaxOutboundReviews] = useState(org.maxOutboundReviews);
  const [saving, setSaving] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/v2/workspaces/policy', {
        method: 'PATCH',
        json: {
          dailyCapacityMinutes: Number(dailyCapacityMinutes),
          maxActiveDeals: Number(maxActiveDeals),
          maxNewDecisions: Number(maxNewDecisions),
          maxOutboundReviews: Number(maxOutboundReviews)
        }
      });
      await onSaved();
      onNotice('Capacity ceilings saved.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to save capacity', true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="panel panel-pad">
      <h2>Daily capacity ceilings</h2>
      <div className="form-grid-2" style={{ marginTop: 10 }}>
        <div className="field">
          <label htmlFor="cap-min">Review minutes / day</label>
          <input id="cap-min" type="number" min={15} max={720} disabled={!isOwner} value={dailyCapacityMinutes} onChange={(e) => setDailyCapacityMinutes(Number(e.target.value))} />
        </div>
        <div className="field">
          <label htmlFor="cap-active">Max active deals</label>
          <input id="cap-active" type="number" min={1} max={200} disabled={!isOwner} value={maxActiveDeals} onChange={(e) => setMaxActiveDeals(Number(e.target.value))} />
        </div>
        <div className="field">
          <label htmlFor="cap-new">Max new decisions / day</label>
          <input id="cap-new" type="number" min={1} max={50} disabled={!isOwner} value={maxNewDecisions} onChange={(e) => setMaxNewDecisions(Number(e.target.value))} />
        </div>
        <div className="field">
          <label htmlFor="cap-rev">Max outbound reviews / day</label>
          <input id="cap-rev" type="number" min={1} max={50} disabled={!isOwner} value={maxOutboundReviews} onChange={(e) => setMaxOutboundReviews(Number(e.target.value))} />
        </div>
      </div>
      {isOwner && <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save capacity'}</button>}
    </form>
  );
}

const LEGAL_STATUSES: LegalFinancialStatus[] = ['planned', 'pending', 'configured', 'verified', 'operational'];
const DEFAULT_PROVIDERS: Array<Pick<PaymentProviderConfig, 'id' | 'label'>> = [
  { id: 'payoneer_manual', label: 'Payoneer Business (manual payment link)' },
  { id: 'bank_swift', label: 'Corporate Bank Transfer / SWIFT' },
  { id: 'upwork_manual', label: 'Upwork Agency Contract' }
];

export function LegalIdentityTab({
  org,
  isOwner,
  onSaved,
  onNotice
}: {
  org: OrgSettingsDoc;
  isOwner: boolean;
  onSaved: () => Promise<void>;
  onNotice: (msg: string, isError?: boolean) => void;
}) {
  const existing = org.legalIdentity;
  const [commercialBrand, setCommercialBrand] = useState(existing?.commercialBrand ?? org.name);
  const [registeredLegalName, setRegisteredLegalName] = useState(existing?.registeredLegalName ?? '');
  const [incorporationJurisdiction, setIncorporationJurisdiction] = useState(existing?.incorporationJurisdiction ?? '');
  const [companyRegNumber, setCompanyRegNumber] = useState(existing?.companyRegNumber ?? '');
  const [ntn, setNtn] = useState(existing?.ntn ?? '');
  const [registeredAddress, setRegisteredAddress] = useState(existing?.registeredAddress ?? '');
  const [operatingAddress, setOperatingAddress] = useState(existing?.operatingAddress ?? '');
  const [defaultCurrency, setDefaultCurrency] = useState(existing?.defaultCurrency ?? 'USD');
  const [supportedCurrencies, setSupportedCurrencies] = useState((existing?.supportedCurrencies ?? ['USD']).join(', '));
  const [legalStatus, setLegalStatus] = useState<LegalFinancialStatus>(existing?.legalStatus ?? 'planned');
  const [financialStatus, setFinancialStatus] = useState<LegalFinancialStatus>(existing?.financialStatus ?? 'planned');
  const [providers, setProviders] = useState<PaymentProviderConfig[]>(() =>
    DEFAULT_PROVIDERS.map((dp) => existing?.paymentProviders?.find((p) => p.id === dp.id) ?? { ...dp, status: 'planned' })
  );
  const [saving, setSaving] = useState(false);

  function updateProvider(id: PaymentProviderConfig['id'], patch: Partial<PaymentProviderConfig>) {
    setProviders((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/v2/workspaces/legal-identity', {
        method: 'PATCH',
        json: {
          commercialBrand: commercialBrand.trim(),
          registeredLegalName: registeredLegalName.trim() || undefined,
          incorporationJurisdiction: incorporationJurisdiction.trim() || undefined,
          companyRegNumber: companyRegNumber.trim() || undefined,
          ntn: ntn.trim() || undefined,
          registeredAddress: registeredAddress.trim() || undefined,
          operatingAddress: operatingAddress.trim() || undefined,
          defaultCurrency: defaultCurrency.trim().toUpperCase() || 'USD',
          supportedCurrencies: supportedCurrencies.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean),
          legalStatus,
          financialStatus,
          paymentProviders: providers.map((p) => ({
            ...p,
            accountRef: p.accountRef?.trim() || undefined,
            instructions: p.instructions?.trim() || undefined,
            defaultCheckoutUrl: p.defaultCheckoutUrl?.trim() || undefined
          }))
        }
      });
      await onSaved();
      onNotice('Legal & financial identity saved.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to save legal identity', true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} style={{ display: 'grid', gap: 18 }}>
      <div className="panel panel-pad">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>Legal identity &amp; incorporation</h2>
          <div style={{ display: 'flex', gap: 8 }}>
            <span className={`pill ${legalStatus === 'verified' || legalStatus === 'operational' ? 'ok' : 'warn'}`}>Legal: {legalStatus}</span>
            <span className={`pill ${financialStatus === 'verified' || financialStatus === 'operational' ? 'ok' : 'warn'}`}>Financial: {financialStatus}</span>
          </div>
        </div>
        <div className="row-sub" style={{ marginBottom: 14 }}>
          Invoices never display <b>LLC</b>, <b>Inc.</b>, or <b>Private Limited</b> as a verified registered entity until legal status is set to <b>verified</b> or <b>operational</b> with a registered legal name.
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="leg-brand">Commercial brand</label>
            <input id="leg-brand" required disabled={!isOwner} value={commercialBrand} onChange={(e) => setCommercialBrand(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="leg-name">Registered legal name (leave blank if unformed)</label>
            <input id="leg-name" disabled={!isOwner} value={registeredLegalName} onChange={(e) => setRegisteredLegalName(e.target.value)} placeholder="Only after formal registration" />
          </div>
          <div className="field">
            <label htmlFor="leg-jur">Incorporation jurisdiction</label>
            <input id="leg-jur" disabled={!isOwner} value={incorporationJurisdiction} onChange={(e) => setIncorporationJurisdiction(e.target.value)} placeholder="e.g. Pakistan (SECP)" />
          </div>
          <div className="field">
            <label htmlFor="leg-reg">Company registration number</label>
            <input id="leg-reg" disabled={!isOwner} value={companyRegNumber} onChange={(e) => setCompanyRegNumber(e.target.value)} placeholder="Unassigned until incorporated" />
          </div>
          <div className="field">
            <label htmlFor="leg-ntn">NTN / Tax ID</label>
            <input id="leg-ntn" disabled={!isOwner} value={ntn} onChange={(e) => setNtn(e.target.value)} placeholder="Unassigned until registered" />
          </div>
          <div className="field">
            <label htmlFor="leg-cur">Default currency</label>
            <input id="leg-cur" maxLength={3} disabled={!isOwner} value={defaultCurrency} onChange={(e) => setDefaultCurrency(e.target.value.toUpperCase())} />
          </div>
          <div className="field">
            <label htmlFor="leg-scur">Supported currencies (comma-separated)</label>
            <input id="leg-scur" disabled={!isOwner} value={supportedCurrencies} onChange={(e) => setSupportedCurrencies(e.target.value)} placeholder="USD, GBP, EUR, PKR" />
          </div>
          <div className="field">
            <label htmlFor="leg-lstat">Legal readiness status</label>
            <select id="leg-lstat" disabled={!isOwner} value={legalStatus} onChange={(e) => setLegalStatus(e.target.value as LegalFinancialStatus)}>
              {LEGAL_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="leg-fstat">Financial readiness status</label>
            <select id="leg-fstat" disabled={!isOwner} value={financialStatus} onChange={(e) => setFinancialStatus(e.target.value as LegalFinancialStatus)}>
              {LEGAL_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        </div>
        <div className="form-grid-2">
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="leg-raddr">Registered address</label>
            <textarea id="leg-raddr" rows={2} disabled={!isOwner} value={registeredAddress} onChange={(e) => setRegisteredAddress(e.target.value)} />
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="leg-oaddr">Operating address</label>
            <textarea id="leg-oaddr" rows={2} disabled={!isOwner} value={operatingAddress} onChange={(e) => setOperatingAddress(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="panel panel-pad">
        <h2>Payment provider adapters</h2>
        <div className="row-sub" style={{ marginBottom: 12 }}>
          Manual providers record verified payment instructions and HTTPS payment links only. SSOC never stores card credentials or fabricates provider transactions.
        </div>
        <div style={{ display: 'grid', gap: 12 }}>
          {providers.map((p) => (
            <div key={p.id} className="service-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                <b>{p.label}</b>
                <select aria-label={`${p.label} status`} disabled={!isOwner} value={p.status} onChange={(e) => updateProvider(p.id, { status: e.target.value as LegalFinancialStatus })} style={{ width: 'auto', minWidth: 140 }}>
                  {LEGAL_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div className="form-grid-2">
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>Account reference (no passwords/secrets)</label>
                  <input disabled={!isOwner} value={p.accountRef ?? ''} onChange={(e) => updateProvider(p.id, { accountRef: e.target.value })} placeholder="e.g. Receiving account label or IBAN suffix" />
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>Default authorized HTTPS link</label>
                  <input type="url" disabled={!isOwner} value={p.defaultCheckoutUrl ?? ''} onChange={(e) => updateProvider(p.id, { defaultCheckoutUrl: e.target.value })} placeholder="https://..." />
                </div>
              </div>
              <div className="field" style={{ marginTop: 10, marginBottom: 0 }}>
                <label>Invoice payment instructions</label>
                <textarea rows={2} disabled={!isOwner} value={p.instructions ?? ''} onChange={(e) => updateProvider(p.id, { instructions: e.target.value })} placeholder="Manual transfer / remittance instructions printed on draft invoices." />
              </div>
            </div>
          ))}
        </div>
        {isOwner ? (
          <div style={{ marginTop: 16 }}>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save legal & financial setup'}</button>
          </div>
        ) : (
          <div className="row-sub" style={{ marginTop: 12 }}>Only workspace owners can update legal identity and payment configuration.</div>
        )}
      </div>
    </form>
  );
}

interface EmailDeliveryRow {
  _id: string;
  kind: string;
  to: string;
  subject?: string;
  provider: string;
  status: 'sent' | 'failed' | 'unconfigured';
  error?: string;
  attemptCount?: number;
  at: string;
}

interface EmailSettingsResponse {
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
  deliveries: EmailDeliveryRow[];
}

export function EmailDeliveryTab({
  isOwner,
  emailData,
  onRefresh,
  onNotice
}: {
  isOwner: boolean;
  emailData?: EmailSettingsResponse;
  onRefresh: () => Promise<void>;
  onNotice: (msg: string, isError?: boolean) => void;
}) {
  const [testTo, setTestTo] = useState('');
  const [busy, setBusy] = useState(false);

  if (!isOwner) {
    return (
      <div className="panel panel-pad row-sub">
        Only workspace owners can view transactional email provider settings and delivery logs.
      </div>
    );
  }
  if (!emailData) {
    return <div className="panel panel-pad row-sub">Email settings unavailable right now.</div>;
  }

  const { config, deliveries } = emailData;

  async function sendTest(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiFetch<{ sent: boolean; status: string; provider: string; error?: string }>('/v2/settings/email/test', {
        method: 'POST',
        json: { to: testTo.trim() || undefined }
      });
      await onRefresh();
      if (res.sent) onNotice(`Test email sent via ${res.provider}.`);
      else onNotice(`Test email ${res.status}: ${res.error ?? 'Provider not configured'}`, true);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Test send failed', true);
    } finally {
      setBusy(false);
    }
  }

  async function retry(id: string) {
    setBusy(true);
    try {
      const res = await apiFetch<{ retried: boolean; requiresReissue?: boolean; reason?: string; result?: { error?: string; provider?: string } }>(`/v2/settings/email/deliveries/${id}/retry`, { method: 'POST' });
      await onRefresh();
      if (res.retried) onNotice(`Retry succeeded via ${res.result?.provider}.`);
      else onNotice(res.reason ?? res.result?.error ?? 'Retry failed', !res.requiresReissue);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Retry failed', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div className="panel panel-pad">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>Transactional email provider</h2>
          <span className={`pill ${config.configured ? 'ok' : 'warn'}`}>
            {config.configured ? `Active: ${config.activeProvider}` : 'Not configured'}
          </span>
        </div>
        <div className="row-sub" style={{ marginBottom: 12 }}>
          Sender: <b>{config.fromName} &lt;{config.fromAddress}&gt;</b> · Mode: <code>{config.requestedProvider}</code> · Gmail API: <b>{config.providers.gmail_api.configured ? 'configured' : 'not set'}</b> · Resend: <b>{config.providers.resend.configured ? 'configured' : 'not set'}</b>
        </div>
        <details style={{ marginBottom: 14 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13 }}>Google Workspace alias setup (no extra mailbox needed)</summary>
          <ul style={{ margin: '8px 0 0 18px', fontSize: 13, display: 'grid', gap: 4 }}>
            {config.workspaceAliasGuide.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
        </details>
        <form onSubmit={sendTest} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end' }}>
          <div className="field" style={{ flex: 1, minWidth: 220, marginBottom: 0 }}>
            <label htmlFor="eml-test">Send verification test to</label>
            <input id="eml-test" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="Defaults to your owner email" />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Sending…' : 'Send test email'}</button>
        </form>
      </div>

      <div className="panel table-wrap">
        <table className="data-table">
          <thead><tr><th>When</th><th>Kind</th><th>Recipient</th><th>Provider</th><th>Status</th><th>Detail</th><th>Action</th></tr></thead>
          <tbody>
            {deliveries.length === 0 ? (
              <tr><td colSpan={7} className="row-sub">No delivery attempts recorded yet.</td></tr>
            ) : deliveries.map((d) => (
              <tr key={d._id}>
                <td className="tabular row-sub">{new Date(d.at).toLocaleString()}</td>
                <td>{d.kind.replace(/_/g, ' ')}</td>
                <td>{d.to}</td>
                <td>{d.provider}</td>
                <td><span className={`pill ${d.status === 'sent' ? 'ok' : d.status === 'failed' ? 'bad' : 'warn'}`}>{d.status}</span></td>
                <td className="row-sub">{d.error ?? (d.attemptCount && d.attemptCount > 1 ? `${d.attemptCount} attempts` : 'OK')}</td>
                <td>
                  {d.status !== 'sent' && (
                    <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 8px' }} disabled={busy} onClick={() => void retry(d._id)}>Retry</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
