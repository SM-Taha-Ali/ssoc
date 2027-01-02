import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { apiFetch, setCsrfToken } from './api';

export function JoinPage({ onAuthed }: { onAuthed: () => void }) {
  const [params] = useSearchParams();
  const invite = params.get('invite') ?? '';
  const rawNext = params.get('next') ?? '';
  const safeNext = rawNext === '/oauth/authorize' || rawNext.startsWith('/oauth/authorize?') ? rawNext : '';
  const oauthClient = safeNext ? params.get('client') ?? 'MCP host' : '';
  const oauthRedirectHost = (() => {
    if (!safeNext) return '';
    try {
      const q = new URLSearchParams(safeNext.split('?')[1] ?? '');
      const ru = q.get('redirect_uri') ?? '';
      return ru ? new URL(ru).host : '';
    } catch {
      return '';
    }
  })();
  const [mode, setMode] = useState<'login' | 'register'>(invite ? 'register' : 'login');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // Never store verification tokens in sessionStorage
  const [verifyInfo, setVerifyInfo] = useState<{ token: string; email: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const nav = useNavigate();

  async function finishOAuthRedirect(fallbackNext: string) {
    try {
      const q = new URLSearchParams(fallbackNext.split('?')[1] ?? '');
      const scopes = (q.get('scope') ?? 'read').split(/\s+/).filter(Boolean);
      const auth = await apiFetch<{ redirectTo: string }>('/oauth/authorize', {
        method: 'POST',
        json: {
          client_id: q.get('client_id') ?? '',
          redirect_uri: q.get('redirect_uri') ?? '',
          code_challenge: q.get('code_challenge') ?? '',
          code_challenge_method: q.get('code_challenge_method') ?? 'S256',
          state: q.get('state') ?? '',
          resource: q.get('resource') ?? '',
          scopes,
          decision: 'allow'
        }
      });
      window.location.assign(auth.redirectTo);
    } catch {
      window.location.assign(fallbackNext);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (mode === 'register') {
        const reg = await apiFetch<{ verifyToken?: string; email: string; deliveryStatus?: string }>('/v2/auth/register', {
          method: 'POST',
          json: { email, name, password }
        });
        if (reg.verifyToken) {
          setVerifyInfo({ token: reg.verifyToken, email: reg.email });
        } else {
          setNotice(
            reg.deliveryStatus === 'sent'
              ? `Verification link sent to ${reg.email}. Open your inbox to activate your account.`
              : `Account created for ${reg.email}. Transactional email is not configured yet — ask your administrator to set RESEND_API_KEY.`
          );
          setMode('login');
        }
        setLoading(false);
        return;
      }
      const login = await apiFetch<{ csrfToken: string; activeOrgId?: string }>('/v2/auth/login', {
        method: 'POST',
        json: { email, password }
      });
      setCsrfToken(login.csrfToken);
      if (invite) {
        await apiFetch('/v2/workspaces/invitations/accept', {
          method: 'POST',
          json: { inviteToken: invite }
        });
      }
      onAuthed();
      if (login.activeOrgId || invite) {
        if (safeNext) await finishOAuthRedirect(safeNext);
        else nav('/today');
      } else {
        nav(safeNext ? `/setup?next=${encodeURIComponent(safeNext)}${oauthClient ? `&client=${encodeURIComponent(oauthClient)}` : ''}` : '/setup');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed';
      if (mode === 'login' && /verify your email/i.test(msg)) {
        try {
          const re = await apiFetch<{ alreadyVerified: boolean; verifyToken?: string; email: string }>('/v2/auth/resend-verify', {
            method: 'POST',
            json: { email, password }
          });
          if (!re.alreadyVerified && re.verifyToken) {
            setVerifyInfo({ token: re.verifyToken, email: re.email });
            setError('');
            return;
          }
        } catch {
          // fall through to original error message
        }
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  }

  async function verifyNow() {
    if (!verifyInfo) return;
    setError('');
    setLoading(true);
    try {
      await apiFetch('/v2/auth/verify', { method: 'POST', json: { token: verifyInfo.token } });
      setVerifyInfo(null);
      if (!password) {
        setMode('login');
        setNotice('Email verified. Enter your password to sign in.');
        return;
      }
      const login = await apiFetch<{ csrfToken: string; activeOrgId?: string }>('/v2/auth/login', {
        method: 'POST',
        json: { email, password }
      });
      setCsrfToken(login.csrfToken);
      if (invite) {
        await apiFetch('/v2/workspaces/invitations/accept', {
          method: 'POST',
          json: { inviteToken: invite }
        });
        onAuthed();
        if (safeNext) await finishOAuthRedirect(safeNext);
        else nav('/today');
      } else {
        onAuthed();
        nav(safeNext ? `/setup?next=${encodeURIComponent(safeNext)}${oauthClient ? `&client=${encodeURIComponent(oauthClient)}` : ''}` : '/setup');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="brand" style={{ paddingLeft: 0 }}>
          <span className="brand-mark">S</span>
          <span>SSOC</span>
        </div>
        <h1 style={{ fontSize: 22, marginBottom: 6 }}>
          {mode === 'login' ? 'Sign in to your workspace' : invite ? 'Accept workspace invitation' : 'Create your SSOC account'}
        </h1>
        <p style={{ color: 'var(--muted)', marginTop: 0, marginBottom: 18 }}>
          {safeNext
            ? `Sign in to connect ${oauthClient}${oauthRedirectHost ? ` (${oauthRedirectHost})` : ''}.`
            : 'Multi-tenant pre-sales operations & authenticated MCP connector.'}
        </p>

        {error && <div className="alert bad" role="alert">{error}</div>}
        {notice && <div className="alert ok">{notice}</div>}
        {verifyInfo ? (
          <div>
            <div className="alert ok">
              Account created for <b>{verifyInfo.email}</b>. Verify email to continue (dev mode exposes token directly; no external email sent).
            </div>
            <button type="button" className="btn btn-primary" style={{ width: '100%' }} disabled={loading} onClick={verifyNow}>
              Verify email &amp; continue
            </button>
          </div>
        ) : (
          <form onSubmit={submit}>
            {mode === 'register' && (
              <div className="field">
                <label htmlFor="name">Full name</label>
                <input id="name" required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
              </div>
            )}
            <div className="field">
              <label htmlFor="email">Work email</label>
              <input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
            </div>
            <div className="field">
              <label htmlFor="password">Password (min 10 characters)</label>
              <input id="password" type="password" minLength={10} required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
            </div>
            <button type="submit" className="btn btn-primary" style={{ width: '100%', marginTop: 6 }} disabled={loading}>
              {loading ? 'Please wait…' : mode === 'login' ? (safeNext ? 'Sign in & connect' : 'Sign in') : 'Create account'}
            </button>
          </form>
        )}

        <div style={{ marginTop: 18, fontSize: 13, display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--muted)' }}>
          <button
            type="button"
            className="btn"
            style={{ border: 0, padding: 0, background: 'transparent', color: 'var(--primary)' }}
            onClick={() => { setVerifyInfo(null); setError(''); setNotice(''); setMode(mode === 'login' ? 'register' : 'login'); }}
          >
            {mode === 'login' ? 'Create account' : 'Already have an account?'}
          </button>
          <Link to="/recover">Recover access</Link>
        </div>
      </div>
    </div>
  );
}

export function VerifyPage() {
  const [params] = useSearchParams();
  const [token, setToken] = useState(params.get('token') ?? '');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    try {
      await apiFetch('/v2/auth/verify', { method: 'POST', json: { token } });
      setMsg('Email verified. You can now sign in.');
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : 'Verification failed');
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <h1 style={{ fontSize: 22, marginBottom: 10 }}>Verify email</h1>
        {msg && <div className="alert ok">{msg} <Link to="/join">Sign in</Link></div>}
        {err && <div className="alert bad" role="alert">{err}</div>}
        <form onSubmit={submit}>
          <div className="field">
            <label htmlFor="vtok">Verification token</label>
            <input id="vtok" required value={token} onChange={(e) => setToken(e.target.value)} />
          </div>
          <button className="btn btn-primary" type="submit">Verify</button>
        </form>
      </div>
    </div>
  );
}

export function ChangePasswordPage({ email, onDone, onLogout }: { email: string; onDone: () => void; onLogout: () => void }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    if (newPassword !== confirm) {
      setErr('New passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      await apiFetch('/v2/auth/change-password', {
        method: 'POST',
        json: { currentPassword, newPassword }
      });
      onDone();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to change password');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-shell">
      <form className="auth-card" onSubmit={submit}>
        <div className="brand-row"><span className="brand-mark">S</span><span>SSOC</span></div>
        <h1>Set your new password</h1>
        <p>First-time sign-in for <b>{email}</b> requires replacing your temporary password before continuing.</p>
        {err && <div className="alert bad" role="alert">{err}</div>}
        <div className="field">
          <label htmlFor="pw-cur">Temporary password</label>
          <input id="pw-cur" type="password" required autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="pw-new">New password (min 10 characters)</label>
          <input id="pw-new" type="password" required minLength={10} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="pw-cf">Confirm new password</label>
          <input id="pw-cf" type="password" required minLength={10} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
        <button className="btn btn-primary" style={{ width: '100%', marginTop: 6 }} disabled={loading}>
          {loading ? 'Updating…' : 'Update password & continue'}
        </button>
        <div style={{ marginTop: 14, textAlign: 'center' }}>
          <button type="button" className="btn" onClick={onLogout}>Sign out</button>
        </div>
      </form>
    </div>
  );
}

export function RecoverPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch('/v2/auth/recover', { method: 'POST', json: { email } });
    setSent(true);
  }
  return (
    <div className="auth-page">
      <div className="auth-card">
        <h1 style={{ fontSize: 22, marginBottom: 10 }}>Recover access</h1>
        {sent ? (
          <div className="alert ok">If an account exists for that email, a reset link has been queued. <Link to="/join">Back to sign in</Link></div>
        ) : (
          <form onSubmit={submit}>
            <div className="field">
              <label htmlFor="remail">Work email</label>
              <input id="remail" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <button className="btn btn-primary" type="submit">Request reset</button>
          </form>
        )}
      </div>
    </div>
  );
}

export function SetupPage({ onComplete }: { onComplete: () => void }) {
  const [params] = useSearchParams();
  const rawNext = params.get('next') ?? '';
  const safeNext = rawNext === '/oauth/authorize' || rawNext.startsWith('/oauth/authorize?') ? rawNext : '';
  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('');
  const [timezone, setTimezone] = useState('Asia/Karachi');
  const [error, setError] = useState('');
  const nav = useNavigate();

  async function createWs(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/v2/workspaces', {
        method: 'POST',
        json: { name, domain: domain || undefined, timezone, simulationMode: true, permittedChannels: ['test', 'manual'] }
      });
      onComplete();
      setStep(2);
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : 'Failed to create workspace');
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card" style={{ maxWidth: 520 }}>
        <div className="pill" style={{ marginBottom: 12 }}>Setup · Step {step} of 4</div>
        <h1 style={{ fontSize: 22, marginBottom: 8 }}>Set up your workspace</h1>
        {error && <div className="alert bad" role="alert">{error}</div>}
        {step === 1 && (
          <form onSubmit={createWs}>
            <div className="field">
              <label htmlFor="wsname">Workspace name</label>
              <input id="wsname" required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. QuminAI" />
            </div>
            <div className="field">
              <label htmlFor="wsdom">Company domain (optional)</label>
              <input id="wsdom" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="quminai.com" />
            </div>
            <div className="field">
              <label htmlFor="wstz">Business timezone (IANA)</label>
              <input id="wstz" required value={timezone} onChange={(e) => setTimezone(e.target.value)} />
            </div>
            <p className="row-sub" style={{ marginBottom: 14 }}>
              New workspaces default to empty data and simulation mode (sending disabled).
            </p>
            <button type="submit" className="btn btn-primary">Create workspace</button>
          </form>
        )}
        {step > 1 && (
          <div>
            <p style={{ color: 'var(--muted)' }}>
              {step === 2 && 'Invite teammates in Settings → Team. Passwords, model subscriptions and personal chats remain separate.'}
              {step === 3 && 'Connect your own MCP host in Settings → Connected agents, or skip and use SSOC manually in the browser.'}
              {step === 4 && 'Run a synthetic dry run in simulation mode before enabling any real channel.'}
            </p>
            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
              {step < 4 ? (
                <button className="btn btn-primary" onClick={() => setStep(step + 1)}>Continue</button>
              ) : (
                <button className="btn btn-primary" onClick={() => (safeNext ? window.location.assign(safeNext) : nav('/today'))}>
                  {safeNext ? 'Continue to authorization' : 'Open Today'}
                </button>
              )}
              <button className="btn" onClick={() => (safeNext ? window.location.assign(safeNext) : nav('/today'))}>
                {safeNext ? 'Skip to authorization' : 'Skip to workspace'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
