import React, { useState } from 'react';
import { Copy, Check, Download, ShieldCheck, RefreshCw, Unplug, ChevronDown, Terminal } from 'lucide-react';
import { apiFetch } from './api';

export interface GrantRecord {
  id: string;
  clientId: string;
  clientName?: string;
  memberId: string;
  memberName?: string;
  memberEmail?: string;
  scopes: string[];
  dispatchEnabled: boolean;
  accessExpiresAt: string;
  revokedAt?: string;
  lastMcpActivityAt?: string;
  lastClientVersion?: string;
  connectionState:
    | 'not_configured'
    | 'authorization_pending'
    | 'authorized'
    | 'connection_verified'
    | 'reauthorization_required'
    | 'update_required'
    | 'connection_failed';
}

export interface ConnectedAgentsProps {
  mcpEndpoint: string;
  intelligence?: {
    release: string;
    pluginVersion: string;
    minPluginVersion: string;
    digest: string;
    playbookCount: number;
  };
  pluginDownloads?: {
    codex: string;
    claude: string;
    antigravity: string;
    skillsOnly: string;
  };
  distributionRepo?: string;
  grants: GrantRecord[];
  onRefresh: () => Promise<void>;
}

const STATE_META: Record<GrantRecord['connectionState'], { label: string; tone: 'ok' | 'warn' | 'bad' | '' }> = {
  not_configured: { label: 'Not configured', tone: '' },
  authorization_pending: { label: 'Pending sign-in', tone: 'warn' },
  authorized: { label: 'Signed in', tone: 'warn' },
  connection_verified: { label: 'Connection verified', tone: 'ok' },
  reauthorization_required: { label: 'Sign in again', tone: 'bad' },
  update_required: { label: 'Update required', tone: 'bad' },
  connection_failed: { label: 'Connection issue', tone: 'bad' }
};

export function ConnectedAgentsTab({
  mcpEndpoint,
  intelligence,
  pluginDownloads,
  distributionRepo = 'SM-Taha-Ali/ssoc-plugins',
  grants,
  onRefresh
}: ConnectedAgentsProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [busyId, setBusyId] = useState<string | null>(null);

  async function copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1800);
    } catch {
      setStatusMsg('Copy failed — please select and copy manually.');
    }
  }

  async function revokeGrant(id: string) {
    setBusyId(id);
    setStatusMsg('');
    try {
      await apiFetch(`/v2/workspaces/grants/${id}`, { method: 'DELETE' });
      setStatusMsg('Assistant disconnected.');
      await onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  async function toggleDispatch(id: string, enabled: boolean) {
    setBusyId(id);
    setStatusMsg('');
    try {
      await apiFetch(`/v2/workspaces/grants/${id}/dispatch`, { method: 'PATCH', json: { enabled } });
      setStatusMsg(enabled ? 'Outreach execution enabled.' : 'Outreach execution paused (drafts only).');
      await onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  const hostStateFor = (matchTerms: string[]): GrantRecord | undefined =>
    grants.find((g) => {
      const label = (g.clientName ?? g.clientId).toLowerCase();
      return matchTerms.some((term) => label.includes(term));
    });

  const claudeCodeCmd = `claude plugin marketplace add ${distributionRepo}\nclaude plugin install ssoc@ssoc-plugins`;
  const agyCmd = `agy plugin install https://github.com/${distributionRepo}`;

  const hosts = [
    {
      id: 'chatgpt',
      title: 'ChatGPT',
      subtitle: 'Desktop & Codex marketplace',
      primaryLabel: 'Copy marketplace source',
      primaryCopy: distributionRepo,
      icon: 'copy' as const,
      sourceHint: distributionRepo,
      steps: [
        ['Install plugin', `Open Plugins → Add → Add a marketplace → GitHub repository, paste ${distributionRepo}, and install SSOC.`],
        ['Sign in with SSOC', 'Your workspace and all nine sales workflows connect automatically.'],
        ['Start selling', 'Open a chat and say “Start my sales day”.']
      ],
      match: hostStateFor(['chatgpt', 'codex', 'openai'])
    },
    {
      id: 'claude',
      title: 'Claude',
      subtitle: 'Repository plugin marketplace',
      primaryLabel: 'Copy marketplace source',
      primaryCopy: distributionRepo,
      icon: 'copy' as const,
      sourceHint: distributionRepo,
      steps: [
        ['Install plugin', `Add ${distributionRepo} as a plugin marketplace and install SSOC.`],
        ['Sign in with SSOC', 'Complete your personal SSOC sign-in when prompted.'],
        ['Start selling', 'Open a chat and say “Start my sales day”.']
      ],
      match: hostStateFor(['claude desktop', 'claude app', 'anthropic'])
    },
    {
      id: 'claude-code',
      title: 'Claude Code',
      subtitle: 'Direct terminal installation',
      primaryLabel: 'Copy install command',
      primaryCopy: claudeCodeCmd,
      icon: 'terminal' as const,
      codeSnippet: claudeCodeCmd,
      steps: [
        ['Install plugin', 'Run the command above in your terminal.'],
        ['Sign in with SSOC', 'Follow the browser prompt to link your personal account.'],
        ['Start selling', 'Ask Claude Code: “Start my sales day”.']
      ],
      match: hostStateFor(['claude code'])
    },
    {
      id: 'antigravity',
      title: 'Google Antigravity',
      subtitle: 'Direct GitHub installation',
      primaryLabel: 'Copy install command',
      primaryCopy: agyCmd,
      icon: 'terminal' as const,
      codeSnippet: agyCmd,
      steps: [
        ['Install plugin', 'Run the command above to install SSOC with all nine sales skills.'],
        ['Sign in with SSOC', 'Authorize your personal SSOC account when prompted.'],
        ['Start selling', 'Open Antigravity and say “Start my sales day”.']
      ],
      match: hostStateFor(['antigravity', 'gemini', 'agy'])
    }
  ];

  const activeGrants = grants.filter((g) => !g.revokedAt);

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {statusMsg && <div className="alert ok" role="status">{statusMsg}</div>}

      <div className="panel panel-pad" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ marginBottom: 4 }}>Connect your AI assistant</h2>
          <p className="row-sub" style={{ margin: 0 }}>
            Install SSOC once in your preferred assistant, sign in, and start selling. Sales playbooks stay up to date automatically — no reinstall needed.
          </p>
        </div>
        {intelligence && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <span className="pill ok">Playbooks {intelligence.release}</span>
            <span className="pill">{intelligence.playbookCount} workflows bundled</span>
          </div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 16 }}>
        {hosts.map((host) => {
          const st = host.match?.connectionState ?? 'not_configured';
          const meta = STATE_META[st];
          const copied = copiedKey === host.id;
          return (
            <div key={host.id} className="panel panel-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 8 }}>
                <div>
                  <h2 style={{ margin: 0 }}>{host.title}</h2>
                  <div className="row-sub" style={{ marginTop: 2 }}>{host.subtitle}</div>
                </div>
                <span className={`pill ${meta.tone}`}>{meta.label}</span>
              </div>

              {host.codeSnippet ? (
                <pre style={{ margin: 0, padding: '9px 11px', background: 'var(--subtle)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, overflowX: 'auto', whiteSpace: 'pre-wrap' }}>
                  {host.codeSnippet}
                </pre>
              ) : host.sourceHint ? (
                <code style={{ padding: '8px 11px', background: 'var(--subtle)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13 }}>
                  {host.sourceHint}
                </code>
              ) : null}

              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--muted)', display: 'grid', gap: 8 }}>
                {host.steps.map(([label, desc]) => (
                  <li key={label}>
                    <b style={{ color: 'var(--text)' }}>{label}</b> — {desc}
                  </li>
                ))}
              </ol>

              {host.match && (
                <div style={{ padding: '10px 12px', background: 'var(--subtle)', borderRadius: 6, fontSize: 12, display: 'grid', gap: 3 }}>
                  <div><b>Account:</b> {host.match.memberName}</div>
                  <div><b>Permissions:</b> {host.match.scopes.join(', ')}</div>
                  <div>
                    <b>Last activity:</b>{' '}
                    {host.match.lastMcpActivityAt ? new Date(host.match.lastMcpActivityAt).toLocaleString() : 'Waiting for first check-in'}
                  </div>
                </div>
              )}

              <div style={{ marginTop: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void copy(host.primaryCopy, host.id)}
                >
                  {copied ? <Check size={14} /> : host.icon === 'terminal' ? <Terminal size={14} /> : <Copy size={14} />}
                  {copied ? 'Copied!' : host.primaryLabel}
                </button>
                {host.match && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={busyId === host.match.id}
                    onClick={() => void revokeGrant(host.match!.id)}
                  >
                    <Unplug size={14} /> Disconnect
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <details className="panel panel-pad">
        <summary style={{ cursor: 'pointer', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8, listStyle: 'none' }}>
          <ChevronDown size={16} aria-hidden="true" />
          <Download size={15} aria-hidden="true" />
          One-time host automation prompt
        </summary>
        <div style={{ marginTop: 12, display: 'grid', gap: 10 }}>
          <p className="row-sub" style={{ margin: 0 }}>Paste this once into your connected AI assistant to verify identity, capabilities, and whether weekday hourly ticks are supported in your host:</p>
          <pre style={{ margin: 0, padding: 12, background: 'var(--subtle)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, whiteSpace: 'pre-wrap' }}>
{`Connect my SSOC workspace. Resolve me from OAuth and show my workspace, role, timezone and permissions. Confirm my availability and responsibilities once. Check whether this host can schedule authenticated SSOC calls with the required tools. Propose a weekday schedule within my agreed hours. Use an hourly cadence by default, only offering 30 minutes where supported. Show the next run and proof of registration. Keep simulation enabled. Never contact anyone, activate campaigns, approve your own work, change access, make commitments or verify funds. On every run follow the SSOC daily procedure. Return one concise list of what is ready for my review, urgent blockers and the next action. If scheduling is unavailable, explain exactly what requires a manual start.`}
          </pre>
          <button
            type="button"
            className="btn"
            style={{ width: 'fit-content' }}
            onClick={() => void copy('Connect my SSOC workspace. Resolve me from OAuth and show my workspace, role, timezone and permissions. Confirm my availability and responsibilities once. Check whether this host can schedule authenticated SSOC calls with the required tools. Propose a weekday schedule within my agreed hours. Use an hourly cadence by default, only offering 30 minutes where supported. Show the next run and proof of registration. Keep simulation enabled. Never contact anyone, activate campaigns, approve your own work, change access, make commitments or verify funds. On every run follow the SSOC daily procedure. Return one concise list of what is ready for my review, urgent blockers and the next action. If scheduling is unavailable, explain exactly what requires a manual start.', 'setup-prompt')}
          >
            {copiedKey === 'setup-prompt' ? <Check size={14} /> : <Copy size={14} />}
            {copiedKey === 'setup-prompt' ? 'Copied prompt' : 'Copy setup prompt'}
          </button>
        </div>
      </details>

      <details className="panel panel-pad">
        <summary style={{ cursor: 'pointer', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8, listStyle: 'none' }}>
          <ChevronDown size={16} aria-hidden="true" />
          <Download size={15} aria-hidden="true" />
          Alternative installation methods
        </summary>
        <div style={{ marginTop: 14, display: 'grid', gap: 14 }}>
          <p className="row-sub" style={{ margin: 0 }}>
            If your assistant does not support installing from GitHub directly, download a bundled archive (already includes your SSOC connection settings) or copy the connection URL below.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <a href={pluginDownloads?.codex ?? '/plugins/ssoc-codex.zip'} download className="btn" style={{ textDecoration: 'none' }}>
              <Download size={14} /> ChatGPT / Codex (.zip)
            </a>
            <a href={pluginDownloads?.claude ?? '/plugins/ssoc-claude.zip'} download className="btn" style={{ textDecoration: 'none' }}>
              <Download size={14} /> Claude (.zip)
            </a>
            <a href={pluginDownloads?.antigravity ?? '/plugins/ssoc-antigravity.zip'} download className="btn" style={{ textDecoration: 'none' }}>
              <Download size={14} /> Antigravity (.zip)
            </a>
            <a href={pluginDownloads?.skillsOnly ?? '/plugins/ssoc-skills-bundle.zip'} download className="btn" style={{ textDecoration: 'none' }}>
              <Download size={14} /> Skills only (.zip)
            </a>
          </div>
          <div>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Manual connection URL</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <code style={{ flex: 1, minWidth: 240, padding: '8px 12px', background: 'var(--subtle)', borderRadius: 6, border: '1px solid var(--border)', fontSize: 13 }}>
                {mcpEndpoint}
              </code>
              <button type="button" className="btn" onClick={() => void copy(mcpEndpoint, 'endpoint')}>
                {copiedKey === 'endpoint' ? <Check size={14} /> : <Copy size={14} />}
                {copiedKey === 'endpoint' ? 'Copied' : 'Copy URL'}
              </button>
            </div>
          </div>
        </div>
      </details>

      <details className="panel panel-pad">
        <summary style={{ cursor: 'pointer', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8, listStyle: 'none' }}>
          <ChevronDown size={16} aria-hidden="true" />
          <ShieldCheck size={16} aria-hidden="true" />
          Advanced &amp; connected sessions ({activeGrants.length} active)
        </summary>
        <div style={{ marginTop: 14, display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span className="row-sub">
              Each team member signs in with their own account. Downloading a plugin never marks an assistant connected — verification happens on the first real check-in.
            </span>
            <button type="button" className="btn" onClick={() => void onRefresh()}>
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Assistant</th>
                  <th>Member</th>
                  <th>Status</th>
                  <th>Permissions</th>
                  <th>Last activity</th>
                  <th>Execution</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {grants.length === 0 ? (
                  <tr><td colSpan={7} className="row-sub">No assistants connected yet.</td></tr>
                ) : grants.map((g) => {
                  const meta = STATE_META[g.connectionState];
                  return (
                    <tr key={g.id}>
                      <td>
                        <b>{g.clientName ?? 'Assistant'}</b>
                        <div className="row-sub"><code>{g.clientId}</code></div>
                      </td>
                      <td>{g.memberName ?? g.memberId}</td>
                      <td><span className={`pill ${meta.tone}`}>{meta.label}</span></td>
                      <td className="row-sub">{g.scopes.join(', ')}</td>
                      <td className="tabular row-sub">
                        {g.lastMcpActivityAt ? new Date(g.lastMcpActivityAt).toLocaleString() : 'Never'}
                      </td>
                      <td>
                        {g.revokedAt ? (
                          <span className="row-sub">—</span>
                        ) : (
                          <button
                            type="button"
                            className="btn"
                            disabled={busyId === g.id}
                            onClick={() => void toggleDispatch(g.id, !g.dispatchEnabled)}
                          >
                            {g.dispatchEnabled ? 'Pause' : 'Enable'}
                          </button>
                        )}
                      </td>
                      <td>
                        {g.revokedAt ? (
                          <span className="row-sub">Revoked</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-danger"
                            disabled={busyId === g.id}
                            onClick={() => void revokeGrant(g.id)}
                          >
                            Disconnect
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </details>
    </div>
  );
}
