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
  authorization_pending: { label: 'Authorization pending', tone: 'warn' },
  authorized: { label: 'Authorized (unverified)', tone: 'warn' },
  connection_verified: { label: 'Connection verified', tone: 'ok' },
  reauthorization_required: { label: 'Reauthorization required', tone: 'bad' },
  update_required: { label: 'Update required', tone: 'bad' },
  connection_failed: { label: 'Connection failed', tone: 'bad' }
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
      setStatusMsg('Copy failed — select and copy manually.');
    }
  }

  async function revokeGrant(id: string) {
    setBusyId(id);
    setStatusMsg('');
    try {
      await apiFetch(`/v2/workspaces/grants/${id}`, { method: 'DELETE' });
      setStatusMsg('Host connection revoked. Existing tokens invalidated immediately.');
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
      setStatusMsg(enabled ? 'Host dispatch enabled.' : 'Host dispatch paused (read/draft mode only).');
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
      title: 'ChatGPT & Codex',
      subtitle: 'GitHub marketplace · Plugins → Add → Add a marketplace',
      primaryLabel: 'Copy marketplace source',
      primaryCopy: distributionRepo,
      primaryIcon: 'copy' as const,
      zipUrl: pluginDownloads?.codex ?? '/plugins/ssoc-codex.zip',
      zipLabel: 'Download .zip fallback',
      steps: [
        'Open Plugins → Add → Add a marketplace → GitHub repository.',
        `Paste ${distributionRepo} and install ssoc.`,
        'Sign in with your personal SSOC account.',
        'Say: "Start my sales day".'
      ],
      match: hostStateFor(['chatgpt', 'codex', 'openai'])
    },
    {
      id: 'claude',
      title: 'Claude',
      subtitle: 'Repository plugin marketplace (.claude-plugin)',
      primaryLabel: 'Copy marketplace source',
      primaryCopy: distributionRepo,
      primaryIcon: 'copy' as const,
      zipUrl: pluginDownloads?.claude ?? '/plugins/ssoc-claude.zip',
      zipLabel: 'Download .zip fallback',
      steps: [
        `Add marketplace ${distributionRepo} in Claude.`,
        'Install the ssoc plugin (bundles all 9 skills + MCP).',
        'Complete your personal SSOC OAuth sign-in.',
        'Ask Claude: "Start my sales day".'
      ],
      match: hostStateFor(['claude desktop', 'claude app', 'anthropic'])
    },
    {
      id: 'claude-code',
      title: 'Claude Code',
      subtitle: 'Verified CLI marketplace & install commands',
      primaryLabel: 'Copy install command',
      primaryCopy: claudeCodeCmd,
      primaryIcon: 'terminal' as const,
      codeSnippet: claudeCodeCmd,
      zipUrl: pluginDownloads?.claude ?? '/plugins/ssoc-claude.zip',
      zipLabel: 'Download .zip fallback',
      steps: [
        'Run the verified commands below in your terminal.',
        'Authenticate with your SSOC account when prompted.',
        'Say: "Start my sales day".'
      ],
      match: hostStateFor(['claude code'])
    },
    {
      id: 'antigravity',
      title: 'Google Antigravity',
      subtitle: 'Direct GitHub CLI install or local plugin folder',
      primaryLabel: 'Copy install command',
      primaryCopy: agyCmd,
      primaryIcon: 'terminal' as const,
      codeSnippet: agyCmd,
      zipUrl: pluginDownloads?.antigravity ?? '/plugins/ssoc-antigravity.zip',
      zipLabel: 'Local folder / .zip fallback',
      steps: [
        'Run the install command (or extract the archive into ~/.gemini/config/plugins/ssoc/).',
        'Authorize your SSOC OAuth account.',
        'Say: "Start my sales day".'
      ],
      match: hostStateFor(['antigravity', 'gemini', 'agy'])
    }
  ];

  const activeGrants = grants.filter((g) => !g.revokedAt);

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {statusMsg && <div className="alert ok" role="status">{statusMsg}</div>}

      <div className="panel panel-pad" style={{ display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ marginBottom: 4 }}>Connect your AI assistant</h2>
            <p className="row-sub" style={{ margin: 0 }}>
              Choose assistant → Install SSOC → Sign in → Verify connection → Say <b>&ldquo;Start my sales day&rdquo;</b>.
            </p>
          </div>
          {intelligence && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <span className="pill ok">Playbooks {intelligence.release}</span>
              <span className="pill">Min plugin v{intelligence.minPluginVersion}</span>
              <span className="pill">{intelligence.playbookCount} dynamic playbooks</span>
            </div>
          )}
        </div>
        <div className="row-sub">
          GitHub marketplace: <code>{distributionRepo}</code> · Sales methodologies update automatically over MCP with no reinstall required.
          Hosts are only marked <b>Connection verified</b> after a real authenticated MCP call succeeds.
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
        {hosts.map((host) => {
          const st = host.match?.connectionState ?? 'not_configured';
          const meta = STATE_META[st];
          const copied = copiedKey === host.id;
          return (
            <div key={host.id} className="panel panel-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 8 }}>
                <div>
                  <h2 style={{ margin: 0 }}>{host.title}</h2>
                  <div className="row-sub" style={{ marginTop: 2 }}>{host.subtitle}</div>
                </div>
                <span className={`pill ${meta.tone}`}>{meta.label}</span>
              </div>

              {host.codeSnippet && (
                <pre style={{ margin: 0, padding: '9px 11px', background: 'var(--subtle)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, overflowX: 'auto', whiteSpace: 'pre-wrap' }}>
                  {host.codeSnippet}
                </pre>
              )}

              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--muted)', display: 'grid', gap: 4 }}>
                {host.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>

              {host.match && (
                <div style={{ padding: '10px 12px', background: 'var(--subtle)', borderRadius: 6, fontSize: 12, display: 'grid', gap: 4 }}>
                  <div><b>Account:</b> {host.match.memberName} ({host.match.memberEmail})</div>
                  <div><b>Permissions:</b> {host.match.scopes.join(', ')}</div>
                  <div>
                    <b>Last activity:</b>{' '}
                    {host.match.lastMcpActivityAt ? new Date(host.match.lastMcpActivityAt).toLocaleString() : 'None observed yet'}
                  </div>
                </div>
              )}

              <div style={{ marginTop: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void copy(host.primaryCopy, host.id)}
                >
                  {copied ? <Check size={14} /> : host.primaryIcon === 'terminal' ? <Terminal size={14} /> : <Copy size={14} />}
                  {copied ? 'Copied!' : host.primaryLabel}
                </button>
                <a href={host.zipUrl} download className="btn" style={{ textDecoration: 'none' }}>
                  <Download size={14} /> {host.zipLabel}
                </a>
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
          <ShieldCheck size={16} aria-hidden="true" />
          Advanced setup &amp; OAuth grants ({activeGrants.length} active)
        </summary>

        <div style={{ marginTop: 14, display: 'grid', gap: 14 }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Manual MCP endpoint configuration</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <code style={{ flex: 1, minWidth: 240, padding: '8px 12px', background: 'var(--subtle)', borderRadius: 6, border: '1px solid var(--border)', fontSize: 13 }}>
                {mcpEndpoint}
              </code>
              <button type="button" className="btn" onClick={() => void copy(mcpEndpoint, 'endpoint')}>
                {copiedKey === 'endpoint' ? <Check size={14} /> : <Copy size={14} />}
                {copiedKey === 'endpoint' ? 'Copied' : 'Copy MCP URL'}
              </button>
              <a href={pluginDownloads?.skillsOnly ?? '/plugins/ssoc-skills-bundle.zip'} download className="btn">
                <Download size={14} /> Skills-only (.zip)
              </a>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="row-sub">
              Each member authorizes their own host via OAuth 2.1 PKCE S256. Downloading a plugin never creates a grant.
            </span>
            <button type="button" className="btn" onClick={() => void onRefresh()}>
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Host / Client</th>
                  <th>Member</th>
                  <th>Status</th>
                  <th>Scopes</th>
                  <th>Last MCP call</th>
                  <th>Dispatch</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {grants.length === 0 ? (
                  <tr><td colSpan={7} className="row-sub">No OAuth grants authorized yet.</td></tr>
                ) : grants.map((g) => {
                  const meta = STATE_META[g.connectionState];
                  return (
                    <tr key={g.id}>
                      <td>
                        <b>{g.clientName ?? 'MCP Client'}</b>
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
                            Revoke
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
