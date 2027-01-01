import React, { useState } from 'react';
import { Copy, Check, Download, ShieldCheck, RefreshCw, Unplug, ChevronDown } from 'lucide-react';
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
      setStatusMsg('Copy failed — select and copy the endpoint manually.');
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

  const hosts = [
    {
      id: 'codex',
      title: 'ChatGPT & Codex',
      subtitle: 'OpenAI plugin marketplace (.codex-plugin/plugin.json) or remote MCP connector',
      zipUrl: pluginDownloads?.codex ?? '/plugins/ssoc-codex.zip',
      zipLabel: 'Download Codex plugin (.zip)',
      steps: [
        'Download the plugin archive or point Codex at .agents/plugins/marketplace.json.',
        `Add remote Streamable HTTP MCP URL: ${mcpEndpoint}`,
        'Sign in with your personal SSOC OAuth account (PKCE S256).',
        'Start a chat and say: "Start my sales day".'
      ],
      match: hostStateFor(['chatgpt', 'codex', 'openai'])
    },
    {
      id: 'claude',
      title: 'Claude & Claude Code',
      subtitle: 'Anthropic plugin (.claude-plugin/plugin.json) or custom remote MCP connector',
      zipUrl: pluginDownloads?.claude ?? '/plugins/ssoc-claude.zip',
      zipLabel: 'Download Claude plugin (.zip)',
      steps: [
        'Install plugins/ssoc-claude via .claude-plugin/marketplace.json or upload the skill bundle.',
        `Connect remote MCP server: ${mcpEndpoint}`,
        'Complete individual SSOC OAuth sign-in in the browser.',
        'Ask Claude: "Start my sales day".'
      ],
      match: hostStateFor(['claude', 'anthropic'])
    },
    {
      id: 'antigravity',
      title: 'Google Antigravity',
      subtitle: 'Native plugin bundle (plugin.json, mcp_config.json, rules & 9 skills)',
      zipUrl: pluginDownloads?.antigravity ?? '/plugins/ssoc-antigravity.zip',
      zipLabel: 'Download Antigravity plugin (.zip)',
      steps: [
        'Download and extract into your Antigravity plugins directory (~/.gemini/config/plugins/ssoc/).',
        `Verify mcp_config.json points to serverUrl: ${mcpEndpoint}`,
        'Authorize your individual SSOC OAuth account when prompted.',
        'Start with: "Start my sales day".'
      ],
      match: hostStateFor(['antigravity', 'gemini', 'agy'])
    }
  ];

  const activeGrants = grants.filter((g) => !g.revokedAt);

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {statusMsg && <div className="alert ok" role="status">{statusMsg}</div>}

      <div className="panel panel-pad" style={{ display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ marginBottom: 4 }}>Connect your AI assistant</h2>
            <p className="row-sub" style={{ margin: 0 }}>
              Register → Install plugin → Sign in with SSOC → Say <b>&ldquo;Start my sales day&rdquo;</b>. No SSOC LLM API key required.
            </p>
          </div>
          {intelligence && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <span className="pill ok">Intelligence {intelligence.release}</span>
              <span className="pill">Min plugin v{intelligence.minPluginVersion}</span>
              <span className="pill">{intelligence.playbookCount} dynamic playbooks</span>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <code style={{ flex: 1, minWidth: 240, padding: '9px 12px', background: 'var(--subtle)', borderRadius: 6, border: '1px solid var(--border)', fontSize: 13 }}>
            {mcpEndpoint}
          </code>
          <button type="button" className="btn" onClick={() => void copy(mcpEndpoint, 'endpoint')}>
            {copiedKey === 'endpoint' ? <Check size={14} /> : <Copy size={14} />}
            {copiedKey === 'endpoint' ? 'Copied' : 'Copy MCP URL'}
          </button>
          <a href={pluginDownloads?.skillsOnly ?? '/plugins/ssoc-skills-bundle.zip'} download className="btn">
            <Download size={14} /> Skills-only fallback (.zip)
          </a>
        </div>

        <div className="row-sub">
          Methodology updates publish automatically via <code>ssoc_playbook</code> — no reinstall or OAuth reconnect needed for routine playbook releases.
          Hosts are only marked <b>Connection verified</b> after a real authenticated <code>/mcp</code> request succeeds.
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
        {hosts.map((host) => {
          const st = host.match?.connectionState ?? 'not_configured';
          const meta = STATE_META[st];
          return (
            <div key={host.id} className="panel panel-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 8 }}>
                <div>
                  <h2 style={{ margin: 0 }}>{host.title}</h2>
                  <div className="row-sub" style={{ marginTop: 2 }}>{host.subtitle}</div>
                </div>
                <span className={`pill ${meta.tone}`}>{meta.label}</span>
              </div>

              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--muted)', display: 'grid', gap: 5 }}>
                {host.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>

              {host.match && (
                <div style={{ padding: '10px 12px', background: 'var(--subtle)', borderRadius: 6, fontSize: 12, display: 'grid', gap: 4 }}>
                  <div><b>Account:</b> {host.match.memberName} ({host.match.memberEmail})</div>
                  <div><b>Scopes:</b> {host.match.scopes.join(', ')}</div>
                  <div>
                    <b>Last verified MCP call:</b>{' '}
                    {host.match.lastMcpActivityAt ? new Date(host.match.lastMcpActivityAt).toLocaleString() : 'None observed yet'}
                  </div>
                  {host.match.lastClientVersion && (
                    <div><b>Reported plugin:</b> v{host.match.lastClientVersion}</div>
                  )}
                </div>
              )}

              <div style={{ marginTop: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a href={host.zipUrl} download className="btn btn-primary" style={{ textDecoration: 'none' }}>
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
          Advanced OAuth grants ({activeGrants.length} active, {grants.length} total)
        </summary>

        <div style={{ marginTop: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <span className="row-sub">
              Each member authorizes their own host separately via OAuth 2.1 PKCE S256. Downloading a plugin never creates a grant.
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
