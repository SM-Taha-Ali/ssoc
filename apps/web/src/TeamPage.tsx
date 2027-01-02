import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Check, X } from 'lucide-react';
import { apiFetch } from './api';
import { TablePageSkeleton } from './Skeletons';

interface TeamMemberRow {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  zone: string;
  dailyMinutes: number;
  maxActiveDeals: number;
  away: boolean;
  openWorkCount: number;
  bookedMinutes: number;
  activeDeals: number;
  capabilityProfile: {
    preferredRole?: string;
    strengths?: string[];
    supervision?: 'independent' | 'supervised';
    reviewerEligible?: boolean;
    languages?: string[];
    meetingHours?: string;
    weeklyDeliveryMinutes?: number;
    availabilityDates?: string;
    confirmedAt?: string;
    notes?: string;
  } | null;
}

export function TeamPage() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<TeamMemberRow | null>(null);
  const [preferredRole, setPreferredRole] = useState('');
  const [strengths, setStrengths] = useState('');
  const [supervision, setSupervision] = useState<'independent' | 'supervised'>('independent');
  const [reviewerEligible, setReviewerEligible] = useState(false);
  const [languages, setLanguages] = useState('');
  const [meetingHours, setMeetingHours] = useState('');
  const [weeklyMins, setWeeklyMins] = useState('');
  const [msg, setMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['team'],
    queryFn: () => apiFetch<{ members: TeamMemberRow[]; invitations: Array<{ _id: string; email: string; role: string; acceptedAt?: string; revokedAt?: string; expiresAt: string }> }>('/v2/team')
  });

  function openEdit(m: TeamMemberRow) {
    setEditing(m);
    const cp = m.capabilityProfile;
    setPreferredRole(cp?.preferredRole ?? '');
    setStrengths((cp?.strengths ?? []).join(', '));
    setSupervision(cp?.supervision ?? 'independent');
    setReviewerEligible(Boolean(cp?.reviewerEligible));
    setLanguages((cp?.languages ?? []).join(', '));
    setMeetingHours(cp?.meetingHours ?? '');
    setWeeklyMins(cp?.weeklyDeliveryMinutes !== undefined ? String(cp.weeklyDeliveryMinutes) : '');
    setErrMsg(''); setMsg('');
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    try {
      await apiFetch(`/v2/team/${editing.id}/capability`, {
        method: 'PATCH',
        json: {
          preferredRole: preferredRole.trim() || undefined,
          strengths: strengths.split(',').map((s) => s.trim()).filter(Boolean),
          supervision,
          reviewerEligible,
          languages: languages.split(',').map((s) => s.trim()).filter(Boolean),
          meetingHours: meetingHours.trim() || undefined,
          weeklyDeliveryMinutes: weeklyMins ? Number(weeklyMins) : undefined
        }
      });
      setEditing(null);
      setMsg('Capability profile confirmed.');
      await qc.invalidateQueries({ queryKey: ['team'] });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to save capability profile');
    }
  }

  if (isLoading || !data) return <TablePageSkeleton rows={4} />;

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Team &amp; Capabilities</h1>
          <div className="row-sub">Capability profiles are separate from administrative permissions. Unknown capacity remains unknown.</div>
        </div>
      </div>

      {msg && <div className="alert ok" role="status">{msg}</div>}
      {errMsg && <div className="alert bad" role="alert">{errMsg}</div>}

      <div className="panel table-wrap" style={{ marginBottom: 20 }}>
        <table className="data-table">
          <thead><tr><th>Member</th><th>Permission</th><th>Capability profile</th><th>Load</th><th>Availability</th><th>Profile</th></tr></thead>
          <tbody>
            {data.members.map((m) => (
              <tr key={m.id}>
                <td><b>{m.name}</b><div className="row-sub">{m.email} · {m.zone}</div></td>
                <td style={{ textTransform: 'capitalize' }}>{m.role}</td>
                <td>
                  {m.capabilityProfile?.preferredRole ? <b>{m.capabilityProfile.preferredRole}</b> : <span className="row-sub">Unconfirmed</span>}
                  {m.capabilityProfile?.strengths?.length ? <div className="row-sub">{m.capabilityProfile.strengths.join(', ')}</div> : null}
                  {m.capabilityProfile?.reviewerEligible ? <span className="pill ok" style={{ fontSize: 11, marginTop: 4 }}>Reviewer</span> : null}
                </td>
                <td className="tabular row-sub">{m.openWorkCount} task(s) · {m.activeDeals} deal(s)</td>
                <td>
                  <span className={`pill ${m.away ? 'warn' : m.status === 'active' ? 'ok' : ''}`}>{m.away ? 'Away' : m.status}</span>
                  {m.capabilityProfile?.weeklyDeliveryMinutes !== undefined && (
                    <div className="row-sub tabular" style={{ fontSize: 11, marginTop: 2 }}>{m.capabilityProfile.weeklyDeliveryMinutes} min/wk</div>
                  )}
                </td>
                <td>
                  <button type="button" className="btn" style={{ minHeight: 28, padding: '2px 10px' }} onClick={() => openEdit(m)}>
                    <Pencil size={12} /> Confirm
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <form onSubmit={saveProfile} className="panel panel-pad">
          <h2>Capability profile — {editing.name}</h2>
          <div className="form-grid-2">
            <div className="field"><label>Preferred role</label><input value={preferredRole} onChange={(e) => setPreferredRole(e.target.value)} placeholder="e.g. Technical walkthroughs" /></div>
            <div className="field"><label>Strengths (comma-separated)</label><input value={strengths} onChange={(e) => setStrengths(e.target.value)} placeholder="Integrations, scoping" /></div>
            <div className="field"><label>Languages</label><input value={languages} onChange={(e) => setLanguages(e.target.value)} placeholder="English, Urdu" /></div>
            <div className="field"><label>Meeting hours</label><input value={meetingHours} onChange={(e) => setMeetingHours(e.target.value)} placeholder="14:00–19:00 PKT" /></div>
            <div className="field"><label>Weekly delivery capacity (min)</label><input type="number" min={0} value={weeklyMins} onChange={(e) => setWeeklyMins(e.target.value)} placeholder="Leave blank if unknown" /></div>
            <div className="field">
              <label>Work style</label>
              <select value={supervision} onChange={(e) => setSupervision(e.target.value as 'independent' | 'supervised')}>
                <option value="independent">Independent</option>
                <option value="supervised">Supervised</option>
              </select>
            </div>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14, fontSize: 13 }}>
            <input type="checkbox" checked={reviewerEligible} onChange={(e) => setReviewerEligible(e.target.checked)} />
            Eligible to review deliverables
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="btn btn-primary"><Check size={14} /> Save &amp; confirm</button>
            <button type="button" className="btn" onClick={() => setEditing(null)}><X size={14} /> Cancel</button>
          </div>
        </form>
      )}
    </main>
  );
}
