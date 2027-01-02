import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { ALL_SCOPES, compareSemver, intelligenceBundle, type ToolScope } from '@ssoc/contracts';
import { DomainError, formatDateInZone, sumMoneyByCurrency } from '@ssoc/domain';
import {
  buildBusinessContextSummary,
  computeBusinessContextMissing,
  computeOAuthConnectionStats,
  computeOnboardingReadiness,
  extractBusinessContextSections,
  newId,
  type SsocServices,
  type WebSessionPrincipal,
  type Principal
} from '@ssoc/services';
import { handleMcpHttpRequest } from '@ssoc/mcp';

const SESSION_COOKIE = 'ssoc_session';
const CSRF_HEADER = 'x-csrf-token';

function sendError(res: Response, err: unknown) {
  const traceId = newId('tr');
  if (err instanceof DomainError) {
    res.status(err.httpStatus).json(err.toEnvelope(traceId));
    return;
  }
  const message = err instanceof Error ? err.message : 'Internal server error';
  res.status(500).json({
    code: 'INTERNAL',
    message,
    retryable: false,
    traceId
  });
}

function asyncRoute(fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch((err) => sendError(res, err));
  };
}

function extractSessionToken(req: Request): string {
  const cookie = req.cookies?.[SESSION_COOKIE];
  if (typeof cookie === 'string' && cookie) return cookie;
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Session ')) return auth.slice(8).trim();
  return '';
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function createApp(services: SsocServices, options?: { allowedOrigins?: string[] }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const allowedOrigins = new Set(
    options?.allowedOrigins ?? [
      services.config.baseUrl,
      'http://127.0.0.1:5173',
      'http://localhost:5173',
      'http://127.0.0.1:4100',
      'http://localhost:4100'
    ]
  );

  const isAllowedOrigin = (origin: string | undefined, req: Request): boolean => {
    if (!origin) return true;
    if (allowedOrigins.has(origin) || origin === services.config.baseUrl) return true;
    // Allow exact same-origin requests behind reverse proxies (e.g. Vercel custom domain / preview URL)
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    if (host) {
      try {
        const o = new URL(origin);
        if (o.host === String(host).split(',')[0].trim()) return true;
      } catch {
        return false;
      }
    }
    return false;
  };

  app.use((req, res, next) => {
    cors({
      origin: (origin, cb) => cb(null, isAllowedOrigin(origin, req)),
      credentials: true
    })(req, res, next);
  });
  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  // Lightweight sliding-window auth rate limiter (active in production)
  const authHits = new Map<string, number[]>();
  const authRateLimit = (req: Request, res: Response, next: NextFunction) => {
    if (process.env.NODE_ENV !== 'production') { next(); return; }
    const key = `${req.ip ?? 'ip'}:${req.path}`;
    const now = Date.now();
    const windowMs = 15 * 60 * 1000;
    const recent = (authHits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= 20) {
      res.status(429).json({ code: 'RATE_LIMITED', message: 'Too many authentication attempts. Try again shortly.', retryable: true });
      return;
    }
    recent.push(now);
    authHits.set(key, recent);
    next();
  };

  const requireSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const token = extractSessionToken(req);
      const principal = await services.auth.authenticateSession(token);
      (req as Request & { webPrincipal: WebSessionPrincipal }).webPrincipal = principal;
      next();
    } catch (err) {
      sendError(res, err);
    }
  };

  const requireCsrf = (req: Request, res: Response, next: NextFunction) => {
    const p = (req as Request & { webPrincipal: WebSessionPrincipal }).webPrincipal;
    const header = req.headers[CSRF_HEADER];
    if (typeof header !== 'string' || header !== p.csrfToken) {
      sendError(res, new DomainError('FORBIDDEN', 'Invalid or missing CSRF token'));
      return;
    }
    const origin = req.headers.origin;
    if (origin && !isAllowedOrigin(origin, req)) {
      sendError(res, new DomainError('FORBIDDEN', 'Origin mismatch'));
      return;
    }
    next();
  };

  const getWebPrincipal = (req: Request): WebSessionPrincipal =>
    (req as Request & { webPrincipal: WebSessionPrincipal }).webPrincipal;

  const toMcpStylePrincipal = (p: WebSessionPrincipal): Principal => {
    if (!p.activeOrgId || !p.memberId || !p.role || !p.zone) {
      throw new DomainError('FORBIDDEN', 'Select an active workspace first');
    }
    return {
      personId: p.personId,
      email: p.email,
      name: p.name,
      orgId: p.activeOrgId,
      memberId: p.memberId,
      role: p.role,
      zone: p.zone,
      scopes: [...ALL_SCOPES],
      source: 'web',
      dispatchEnabled: true
    };
  };

  // --- Health ---
  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      product: 'SSOC v2',
      version: '2.0.0',
      timestamp: new Date().toISOString()
    });
  });

  // --- OAuth 2.1 Discovery Metadata ---
  app.get('/.well-known/oauth-protected-resource', (_req, res) => {
    res.json(services.oauth.getProtectedResourceMetadata());
  });
  app.get('/.well-known/oauth-protected-resource/mcp', (_req, res) => {
    res.json(services.oauth.getProtectedResourceMetadata());
  });
  app.get('/.well-known/oauth-authorization-server', (_req, res) => {
    res.json(services.oauth.getAuthorizationServerMetadata());
  });

  // --- OAuth Endpoints ---
  app.post(
    '/oauth/register',
    asyncRoute(async (req, res) => {
      const registered = await services.oauth.registerClient(req.body);
      res.status(201).json(registered);
    })
  );

  app.get(
    '/oauth/authorize',
    asyncRoute(async (req, res) => {
      const clientId = String(req.query.client_id ?? '');
      const redirectUri = String(req.query.redirect_uri ?? '');
      const codeChallenge = String(req.query.code_challenge ?? '');
      const codeChallengeMethod = String(req.query.code_challenge_method ?? '');
      const state = String(req.query.state ?? '');
      const scopeRaw = String(req.query.scope ?? 'read');
      const resource = String(req.query.resource ?? services.config.mcpResourceUrl);

      const client = await services.storage.oauthClients.findOne({ _id: clientId });
      if (!client || !client.redirectUris.includes(redirectUri)) {
        res.status(400).send('Invalid client_id or redirect_uri');
        return;
      }

      let webPrincipal: WebSessionPrincipal | null = null;
      try {
        webPrincipal = await services.auth.authenticateSession(extractSessionToken(req));
      } catch {
        webPrincipal = null;
      }
      if (!webPrincipal || !webPrincipal.activeOrgId) {
        const nextUrl = encodeURIComponent(req.originalUrl);
        const clientParam = encodeURIComponent(client.clientName);
        const dest = webPrincipal
          ? `/setup?next=${nextUrl}&client=${clientParam}`
          : `/join?next=${nextUrl}&client=${clientParam}`;
        res.redirect(302, `${services.config.baseUrl}${dest}`);
        return;
      }

      const org = await services.storage.organizations.findOne({ _id: webPrincipal.activeOrgId });
      const scopes = scopeRaw.split(/\s+/).filter((s) => (ALL_SCOPES as readonly string[]).includes(s));

      res.send(
        `<!doctype html><html lang="en"><meta charset="utf-8"><title>Authorize MCP Host · SSOC</title>` +
          `<body style="font:14px/1.5 system-ui;padding:40px;max-width:520px;margin:auto;background:#F5F7FB;color:#161925">` +
          `<div style="background:#fff;border:1px solid #E2E6EE;border-radius:10px;padding:28px">` +
          `<h1 style="font-size:20px;margin:0 0 8px">Authorize ${escapeHtml(client.clientName)}</h1>` +
          `<p style="color:#535D70;margin:0 0 16px">Signed in as <b>${escapeHtml(webPrincipal.name)}</b> (${escapeHtml(webPrincipal.email)}) in workspace <b>${escapeHtml(org?.name ?? webPrincipal.activeOrgId)}</b>.</p>` +
          `<form method="POST" action="/oauth/authorize">` +
          `<input type="hidden" name="client_id" value="${escapeHtml(clientId)}"/>` +
          `<input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}"/>` +
          `<input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}"/>` +
          `<input type="hidden" name="code_challenge_method" value="${escapeHtml(codeChallengeMethod)}"/>` +
          `<input type="hidden" name="state" value="${escapeHtml(state)}"/>` +
          `<input type="hidden" name="resource" value="${escapeHtml(resource)}"/>` +
          `<input type="hidden" name="csrf_token" value="${escapeHtml(webPrincipal.csrfToken)}"/>` +
          `<p><b>Requested scopes:</b></p>` +
          scopes.map((s) => `<label style="display:block;margin:6px 0"><input type="checkbox" name="scopes" value="${escapeHtml(s)}" checked/> ${escapeHtml(s)}</label>`).join('') +
          `<div style="margin-top:20px;display:flex;gap:10px">` +
          `<button type="submit" name="decision" value="allow" style="background:#4938D4;color:#fff;border:0;padding:10px 18px;border-radius:6px;font-weight:600;cursor:pointer">Approve host</button>` +
          `<button type="submit" name="decision" value="deny" style="background:#fff;border:1px solid #E2E6EE;padding:10px 18px;border-radius:6px;cursor:pointer">Deny</button>` +
          `</div></form></div></body></html>`
      );
    })
  );

  app.post(
    '/oauth/authorize',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = getWebPrincipal(req);
      const isJson = req.is('application/json');
      const csrf = isJson ? req.headers[CSRF_HEADER] : req.body.csrf_token;
      if (csrf !== p.csrfToken) {
        throw new DomainError('FORBIDDEN', 'Invalid CSRF token');
      }
      const redirectUri = String(req.body.redirect_uri ?? '');
      const state = String(req.body.state ?? '');
      if (req.body.decision === 'deny') {
        const u = new URL(redirectUri);
        u.searchParams.set('error', 'access_denied');
        if (state) u.searchParams.set('state', state);
        if (isJson) {
          res.json({ redirectTo: u.toString() });
        } else {
          res.redirect(303, u.toString());
        }
        return;
      }

      const rawScopes = req.body.scopes;
      const scopes: string[] = Array.isArray(rawScopes)
        ? rawScopes.map(String)
        : typeof rawScopes === 'string'
          ? rawScopes.split(/\s+/).filter(Boolean)
          : ['read'];

      const { code } = await services.oauth.issueAuthorizationCode(p, {
        clientId: String(req.body.client_id ?? ''),
        redirectUri,
        codeChallenge: String(req.body.code_challenge ?? ''),
        codeChallengeMethod: String(req.body.code_challenge_method ?? 'S256'),
        resource: req.body.resource ? String(req.body.resource) : undefined,
        scopes
      });

      const u = new URL(redirectUri);
      u.searchParams.set('code', code);
      if (state) u.searchParams.set('state', state);
      if (isJson) {
        res.json({ code, state, redirectTo: u.toString() });
      } else {
        res.redirect(303, u.toString());
      }
    })
  );

  app.post(
    '/oauth/token',
    asyncRoute(async (req, res) => {
      const grantType = String(req.body.grant_type ?? '');
      if (grantType === 'authorization_code') {
        const tokens = await services.oauth.exchangeAuthorizationCode({
          code: String(req.body.code ?? ''),
          clientId: String(req.body.client_id ?? ''),
          redirectUri: String(req.body.redirect_uri ?? ''),
          codeVerifier: String(req.body.code_verifier ?? ''),
          resource: req.body.resource ? String(req.body.resource) : undefined
        });
        res.json(tokens);
        return;
      }
      if (grantType === 'refresh_token') {
        const tokens = await services.oauth.refreshAccessToken({
          refreshToken: String(req.body.refresh_token ?? ''),
          clientId: String(req.body.client_id ?? ''),
          resource: req.body.resource ? String(req.body.resource) : undefined
        });
        res.json(tokens);
        return;
      }
      res.status(400).json({ error: 'unsupported_grant_type' });
    })
  );

  app.post(
    '/oauth/revoke',
    asyncRoute(async (req, res) => {
      const token = String(req.body.token ?? '');
      await services.oauth.revokeToken(token);
      res.json({ revoked: true });
    })
  );

  // --- MCP Streamable HTTP Endpoint (/mcp) ---
  app.all(
    '/mcp',
    asyncRoute(async (req, res) => {
      const authHeader = req.headers.authorization;
      const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!bearer) {
        res.setHeader(
          'WWW-Authenticate',
          `Bearer resource_metadata="${services.config.baseUrl}/.well-known/oauth-protected-resource", scope="${ALL_SCOPES.join(' ')}"`
        );
        res.status(401).json({
          code: 'UNAUTHENTICATED',
          message: 'OAuth Bearer token required for /mcp',
          retryable: false,
          traceId: newId('tr')
        });
        return;
      }

      let principal: Principal;
      try {
        principal = await services.oauth.authenticateBearerToken(bearer);
      } catch (err) {
        res.setHeader(
          'WWW-Authenticate',
          `Bearer error="invalid_token", resource_metadata="${services.config.baseUrl}/.well-known/oauth-protected-resource"`
        );
        sendError(res, err);
        return;
      }

      if (req.method === 'POST') {
        const clientVer = typeof req.headers['x-ssoc-plugin-version'] === 'string'
          ? req.headers['x-ssoc-plugin-version']
          : undefined;
        if (principal.tokenId) {
          void services.oauth.touchTokenActivity(principal.tokenId, clientVer);
        }
        await handleMcpHttpRequest(services, principal, req, res, req.body);
        return;
      }
      res.status(405).json({ error: 'Stateless MCP endpoint accepts POST JSON-RPC requests' });
    })
  );

  // --- Auth Routes ---
  app.post(
    '/v2/auth/register',
    authRateLimit,
    asyncRoute(async (req, res) => {
      const result = await services.auth.register(req.body);
      res.status(201).json(result);
    })
  );
  app.post(
    '/v2/auth/verify',
    authRateLimit,
    asyncRoute(async (req, res) => {
      const result = await services.auth.verifyEmail(String(req.body.token ?? ''));
      res.json(result);
    })
  );
  app.post(
    '/v2/auth/resend-verify',
    authRateLimit,
    asyncRoute(async (req, res) => {
      const result = await services.auth.reissueVerification({
        email: String(req.body.email ?? ''),
        password: String(req.body.password ?? '')
      });
      res.json(result);
    })
  );
  app.post(
    '/v2/auth/recover',
    authRateLimit,
    asyncRoute(async (req, res) => {
      const result = await services.auth.requestPasswordReset(String(req.body.email ?? ''));
      res.json(result);
    })
  );
  app.post(
    '/v2/auth/reset',
    authRateLimit,
    asyncRoute(async (req, res) => {
      const result = await services.auth.resetPassword(String(req.body.token ?? ''), String(req.body.password ?? ''));
      res.json(result);
    })
  );
  app.post(
    '/v2/auth/login',
    asyncRoute(async (req, res) => {
      const result = await services.auth.login(req.body);
      res.cookie(SESSION_COOKIE, result.sessionToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: services.config.baseUrl.startsWith('https://'),
        maxAge: services.config.sessionTtlSeconds * 1000
      });
      res.json({
        csrfToken: result.csrfToken,
        person: result.person,
        activeOrgId: result.activeOrgId,
        memberships: result.memberships
      });
    })
  );
  app.post(
    '/v2/auth/change-password',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.changePassword(getWebPrincipal(req), {
        currentPassword: String(req.body.currentPassword ?? ''),
        newPassword: String(req.body.newPassword ?? '')
      });
      res.json(result);
    })
  );
  app.post(
    '/v2/auth/logout',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      await services.auth.logout(extractSessionToken(req));
      res.clearCookie(SESSION_COOKIE);
      res.json({ loggedOut: true });
    })
  );
  app.get(
    '/v2/auth/me',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = getWebPrincipal(req);
      const memberships = await services.storage.memberships
        .find({ personId: p.personId, status: 'active' })
        .toArray();
      const orgIds = memberships.map((m) => m.orgId);
      const orgs = orgIds.length
        ? await services.storage.organizations.find({ _id: { $in: orgIds } }).toArray()
        : [];
      const orgMap = new Map(orgs.map((o) => [o._id, o]));
      res.json({
        csrfToken: p.csrfToken,
        person: {
          id: p.personId,
          email: p.email,
          name: p.name,
          emailVerified: Boolean(p.emailVerified),
          adminApproved: Boolean(p.adminApproved),
          mustChangePassword: Boolean(p.mustChangePassword)
        },
        activeOrgId: p.activeOrgId,
        memberId: p.memberId,
        role: p.role,
        zone: p.zone,
        memberships: memberships.map((m) => ({
          orgId: m.orgId,
          orgName: orgMap.get(m.orgId)?.name ?? m.orgId,
          slug: orgMap.get(m.orgId)?.slug ?? m.orgId,
          memberId: m._id,
          role: m.role,
          zone: m.zone
        }))
      });
    })
  );

  // --- Workspace / Tenancy ---
  app.post(
    '/v2/workspaces',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.createWorkspace(getWebPrincipal(req), req.body);
      res.status(201).json(result);
    })
  );
  app.post(
    '/v2/workspaces/switch',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.switchWorkspace(getWebPrincipal(req), String(req.body.orgId ?? ''));
      res.json(result);
    })
  );
  app.post(
    '/v2/workspaces/verify-domain',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.verifyDomainChallenge(getWebPrincipal(req), String(req.body.challenge ?? ''));
      res.json(result);
    })
  );
  app.patch(
    '/v2/workspaces/policy',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.updateOrgPolicy(getWebPrincipal(req), req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/workspaces/invitations',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.createInvitation(getWebPrincipal(req), req.body);
      res.status(201).json(result);
    })
  );
  app.post(
    '/v2/workspaces/invitations/accept',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.acceptInvitation(
        getWebPrincipal(req),
        String(req.body.inviteToken ?? ''),
        req.body.zone ? String(req.body.zone) : undefined
      );
      res.json(result);
    })
  );
  app.delete(
    '/v2/workspaces/invitations/:id',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.revokeInvitation(getWebPrincipal(req), req.params.id);
      res.json(result);
    })
  );
  app.patch(
    '/v2/workspaces/members/:id/role',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.updateMemberRole(getWebPrincipal(req), req.params.id, req.body.role);
      res.json(result);
    })
  );
  app.delete(
    '/v2/workspaces/members/:id',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.removeMember(getWebPrincipal(req), req.params.id);
      res.json(result);
    })
  );
  app.post(
    '/v2/workspaces/senders',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.bindSender(getWebPrincipal(req), req.body);
      res.status(201).json(result);
    })
  );
  app.post(
    '/v2/workspaces/campaigns',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.createCampaign(getWebPrincipal(req), req.body);
      res.status(201).json(result);
    })
  );
  app.patch(
    '/v2/workspaces/campaigns/:id',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.updateCampaign(getWebPrincipal(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/workspaces/campaigns/:id/transition',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.transitionCampaign(
        getWebPrincipal(req),
        req.params.id,
        req.body.action,
        req.body.note
      );
      res.json(result);
    })
  );
  app.get(
    '/v2/workspaces/campaigns/:id/history',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const c = await services.storage.campaigns.findOne({ _id: req.params.id, orgId: p.orgId }, { projection: { history: 1, version: 1, status: 1, name: 1 } });
      if (!c) throw new DomainError('NOT_FOUND', 'Campaign not found');
      res.json({ id: c._id, name: c.name, version: c.version, status: c.status, history: c.history ?? [] });
    })
  );
  app.post(
    '/v2/workspaces/campaigns/:id/clone',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      if (p.role !== 'owner') throw new DomainError('FORBIDDEN', 'Only owners can clone campaigns');
      const src = await services.storage.campaigns.findOne({ _id: req.params.id, orgId: p.orgId });
      if (!src) throw new DomainError('NOT_FOUND', 'Campaign not found');
      const now = new Date();
      const id = newId('cmp');
      const clone = {
        ...src,
        _id: id,
        name: `${src.name} (Copy)`,
        active: false,
        status: 'draft' as const,
        clonedFromId: src._id,
        version: 1,
        createdAt: now,
        updatedAt: now
      };
      await services.storage.campaigns.insertOne(clone);
      res.status(201).json(clone);
    })
  );
  app.post(
    '/v2/config-proposals/:id/decision',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.human.decideConfigProposal(getWebPrincipal(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.delete(
    '/v2/workspaces/grants/:id',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.oauth.revokeGrantById(getWebPrincipal(req), req.params.id);
      res.json(result);
    })
  );
  app.patch(
    '/v2/workspaces/grants/:id/dispatch',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.oauth.setDispatchEnabled(
        getWebPrincipal(req),
        req.params.id,
        Boolean(req.body.enabled)
      );
      res.json(result);
    })
  );
  app.post(
    '/v2/workspaces/host-capabilities',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.recordHostCapability(getWebPrincipal(req), req.body);
      res.json(result);
    })
  );
  app.get(
    '/v2/workspaces/export',
    requireSession,
    asyncRoute(async (req, res) => {
      const data = await services.human.exportTenantData(getWebPrincipal(req));
      res.json(data);
    })
  );

  // --- Shared Tool Route for Web UI (same domain service as MCP!) ---
  app.post(
    '/v2/tools/:name',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const { structuredContent } = await services.tools.call(p, req.params.name, req.body);
      res.json(structuredContent);
    })
  );

  // --- Trusted Human-Only Web Routes ---
  app.get(
    '/v2/reviews/:id',
    requireSession,
    asyncRoute(async (req, res) => {
      const snap = await services.human.getReviewSnapshot(getWebPrincipal(req), req.params.id);
      res.json(snap);
    })
  );
  app.post(
    '/v2/reviews/:id/decision',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.human.decideReview(getWebPrincipal(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/attempts/:id/consume',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.human.consumeAttempt(getWebPrincipal(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/attempts/:id/reconcile',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.human.reconcileAttempt(getWebPrincipal(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/evidence',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.human.recordEvidence(getWebPrincipal(req), req.body);
      res.status(201).json(result);
    })
  );
  app.post(
    '/v2/payments/:id/verify',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.human.verifyPayment(getWebPrincipal(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/payments/:id/reverse',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.human.reversePayment(getWebPrincipal(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/handoffs/:id/ack',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.human.ackHandoff(getWebPrincipal(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/coverage/:id/accept',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.human.decideCoverage(getWebPrincipal(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/campaign-plans/:id/decision',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.human.decideCampaignPlan(getWebPrincipal(req), req.params.id, req.body);
      res.json(result);
    })
  );

  // --- Read Collections for Web UI (SSOC-Design aligned) ---
  app.get(
    '/v2/today',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const now = services.config.clock ? services.config.clock() : new Date();
      const day = String(req.query.day ?? formatDateInZone(now, p.zone));
      const view = req.query.view === 'team' ? 'team' : 'mine';
      const [brief, queue, meetings, payments, handoffs, events, freshness] = await Promise.all([
        services.tools.call(p, 'ssoc_brief', { day }),
        services.tools.call<{ items: Array<{ id: string; [k: string]: unknown }> }>(p, 'ssoc_queue', { day, view }),
        services.storage.meetings
          .find({
            orgId: p.orgId,
            ...(view === 'team' && (p.role === 'owner' || p.role === 'manager') ? {} : { ownerMemberId: p.memberId }),
            status: { $in: ['confirmed', 'proposed'] }
          })
          .sort({ start: 1 })
          .limit(10)
          .toArray(),
        services.storage.payments.find({ orgId: p.orgId, status: 'pending' }).limit(10).toArray(),
        services.storage.handoffs
          .find({ orgId: p.orgId, state: { $in: ['prepare', 'partial', 'request_completion'] } })
          .limit(10)
          .toArray(),
        services.storage.events.find({ orgId: p.orgId }).sort({ at: -1 }).limit(12).toArray(),
        services.storage.freshness.find({ orgId: p.orgId }).toArray()
      ]);
      const intel = services.config.intelligenceProvider ? services.config.intelligenceProvider() : intelligenceBundle;
      const [org, connStats, studiesCount, activeCampaigns, totalCampaigns, pendingConfigProposals, pendingCampaignPlans, runsCount, activeRunToday, workReviewCount, workBlockedCount] = await Promise.all([
        services.storage.organizations.findOne({ _id: p.orgId }),
        computeOAuthConnectionStats(services.storage, p.orgId, intel.minPluginVersion, now),
        services.storage.studies.countDocuments({ orgId: p.orgId }),
        services.storage.campaigns.countDocuments({ orgId: p.orgId, active: true }),
        services.storage.campaigns.countDocuments({ orgId: p.orgId }),
        services.storage.configProposals.countDocuments({ orgId: p.orgId, status: 'pending_owner_review' }),
        services.storage.campaignPlans.countDocuments({ orgId: p.orgId, status: 'pending_owner_review' }),
        services.storage.runs.countDocuments({ orgId: p.orgId }),
        services.storage.runs.findOne({ orgId: p.orgId, memberId: p.memberId, day }),
        services.storage.workItems.countDocuments({ orgId: p.orgId, status: 'in_review' }),
        services.storage.workItems.countDocuments({ orgId: p.orgId, status: 'waiting' })
      ]);
      const onboarding = org
        ? computeOnboardingReadiness(org, {
            connectedAgents: connStats.activeConnections,
            studies: studiesCount,
            activeCampaigns,
            totalCampaigns,
            pendingConfigProposals,
            pendingCampaignPlans,
            runs: runsCount,
            activeRunToday: Boolean(activeRunToday && activeRunToday.status === 'running')
          })
        : undefined;
      const dealIds = [
        ...new Set([
          ...meetings.map((m) => m.dealId),
          ...payments.map((x) => x.dealId),
          ...handoffs.map((h) => h.dealId),
          ...queue.structuredContent.items.map((q) => q.id)
        ])
      ];
      const deals = dealIds.length
        ? await services.storage.deals.find({ _id: { $in: dealIds }, orgId: p.orgId }).toArray()
        : [];
      const companyIds = [...new Set(deals.map((d) => d.companyId))];
      const companies = companyIds.length
        ? await services.storage.companies.find({ _id: { $in: companyIds }, orgId: p.orgId }).toArray()
        : [];
      const dealMap = new Map(deals.map((d) => [d._id, d]));
      const compMap = new Map(companies.map((c) => [c._id, c]));

      res.json({
        asOf: now.toISOString(),
        day,
        zone: p.zone,
        brief: brief.structuredContent,
        queue: {
          ...queue.structuredContent,
          items: queue.structuredContent.items.map((q) => ({
            ...q,
            companyName: compMap.get(dealMap.get(q.id)?.companyId ?? '')?.name ?? ''
          }))
        },
        meetings: meetings.map((m) => ({
          ...m,
          dealTitle: dealMap.get(m.dealId)?.title ?? m.dealId,
          companyName: compMap.get(dealMap.get(m.dealId)?.companyId ?? '')?.name ?? ''
        })),
        waiting: [
          ...payments.map((pay) => ({
            kind: 'payment_pending',
            id: pay._id,
            dealId: pay.dealId,
            companyName: compMap.get(dealMap.get(pay.dealId)?.companyId ?? '')?.name ?? pay.dealId,
            label: 'First payment pending verification',
            amount: pay.amount,
            at: pay.createdAt
          })),
          ...handoffs.map((h) => ({
            kind: 'handoff_pending',
            id: h._id,
            dealId: h.dealId,
            companyName: compMap.get(dealMap.get(h.dealId)?.companyId ?? '')?.name ?? h.dealId,
            label: `Handoff ${h.state}`,
            missing: h.missing,
            at: h.updatedAt
          }))
        ],
        activity: events,
        freshness,
        onboarding,
        workSummary: { inReview: workReviewCount, blocked: workBlockedCount }
      });
    })
  );

  app.get(
    '/v2/inbox',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const drafts = await services.storage.drafts
        .find({ orgId: p.orgId, reviewState: { $in: ['pending', 'approved', 'invalidated'] } })
        .sort({ updatedAt: -1 })
        .limit(50)
        .toArray();
      const dealIds = [...new Set(drafts.map((d) => d.dealId))];
      const [deals, members] = await Promise.all([
        dealIds.length ? services.storage.deals.find({ _id: { $in: dealIds }, orgId: p.orgId }).toArray() : [],
        services.storage.memberships.find({ orgId: p.orgId }).toArray()
      ]);
      const senderMap = new Map<string, string>();
      for (const m of members) {
        for (const s of m.senderBindings) {
          senderMap.set(s.id, `${m.name} <${s.address}>`);
        }
      }
      const compIds = [...new Set(deals.map((d) => d.companyId))];
      const companies = compIds.length
        ? await services.storage.companies.find({ _id: { $in: compIds }, orgId: p.orgId }).toArray()
        : [];
      const inbounds = dealIds.length
        ? await services.storage.inbound.find({ orgId: p.orgId, dealId: { $in: dealIds } }).sort({ at: -1 }).toArray()
        : [];
      const attempts = dealIds.length
        ? await services.storage.attempts.find({ orgId: p.orgId, dealId: { $in: dealIds } }).sort({ createdAt: -1 }).toArray()
        : [];
      const dealMap = new Map(deals.map((d) => [d._id, d]));
      const compMap = new Map(companies.map((c) => [c._id, c]));

      res.json({
        items: drafts.map((d) => {
          const deal = dealMap.get(d.dealId);
          const company = deal ? compMap.get(deal.companyId) : undefined;
          const latestInbound = inbounds.find((i) => i.dealId === d.dealId) ?? null;
          const latestAttempt = attempts.find((a) => a.draftId === d._id) ?? null;
          return {
            ...d,
            senderDisplay: senderMap.get(d.sender) ?? d.sender,
            dealTitle: deal?.title ?? d.dealId,
            stage: deal?.stage ?? 'outreach_prepared',
            companyName: company?.name ?? '',
            companyDomain: company?.canonicalDomain ?? '',
            latestInbound,
            latestAttempt,
            hasNewerInbound: Boolean(deal && deal.threadWatermark !== d.threadWatermark)
          };
        })
      });
    })
  );

  app.get(
    '/v2/pipeline',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const canAll = p.role === 'owner' || p.role === 'manager';
      const filter: Record<string, unknown> = { orgId: p.orgId };
      if (!canAll || req.query.scope === 'mine') {
        filter.ownerMemberId = p.memberId;
      }
      if (req.query.stage && typeof req.query.stage === 'string') {
        filter.stage = req.query.stage;
      }
      const deals = await services.storage.deals.find(filter).sort({ dueAt: 1, updatedAt: -1 }).limit(200).toArray();
      const compIds = [...new Set(deals.map((d) => d.companyId))];
      const ownerIds = [...new Set(deals.map((d) => d.ownerMemberId))];
      const [companies, members] = await Promise.all([
        compIds.length ? services.storage.companies.find({ _id: { $in: compIds }, orgId: p.orgId }).toArray() : [],
        ownerIds.length ? services.storage.memberships.find({ _id: { $in: ownerIds }, orgId: p.orgId }).toArray() : []
      ]);
      const compMap = new Map(companies.map((c) => [c._id, c]));
      const memMap = new Map(members.map((m) => [m._id, m]));
      res.json({
        items: deals.map((d) => ({
          ...d,
          companyName: compMap.get(d.companyId)?.name ?? d.companyId,
          companyDomain: compMap.get(d.companyId)?.canonicalDomain,
          ownerName: memMap.get(d.ownerMemberId)?.name ?? d.ownerMemberId
        }))
      });
    })
  );

  app.get(
    '/v2/deals/:id',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const deal = await services.storage.deals.findOne({ _id: req.params.id, orgId: p.orgId });
      if (!deal) throw new DomainError('NOT_FOUND', 'Deal not found');
      if (deal.ownerMemberId !== p.memberId && p.role === 'seller') {
        throw new DomainError('NOT_FOUND', 'Deal not found');
      }
      const [company, contacts, evidence, inbound, drafts, attempts, assets, terms, payments, handoff, meetings, events] =
        await Promise.all([
          services.storage.companies.findOne({ _id: deal.companyId, orgId: p.orgId }),
          services.storage.contacts.find({ orgId: p.orgId, companyId: deal.companyId }).toArray(),
          services.storage.evidence.find({ orgId: p.orgId, dealId: deal._id }).sort({ createdAt: 1 }).toArray(),
          services.storage.inbound.find({ orgId: p.orgId, dealId: deal._id }).sort({ at: 1 }).toArray(),
          services.storage.drafts.find({ orgId: p.orgId, dealId: deal._id }).sort({ createdAt: -1 }).toArray(),
          services.storage.attempts.find({ orgId: p.orgId, dealId: deal._id }).sort({ createdAt: -1 }).toArray(),
          services.storage.assets.find({ orgId: p.orgId, dealId: deal._id }).sort({ createdAt: -1 }).toArray(),
          services.storage.terms.find({ orgId: p.orgId, dealId: deal._id }).sort({ createdAt: -1 }).toArray(),
          services.storage.payments.find({ orgId: p.orgId, dealId: deal._id }).sort({ createdAt: -1 }).toArray(),
          services.storage.handoffs.findOne({ orgId: p.orgId, dealId: deal._id }),
          services.storage.meetings.find({ orgId: p.orgId, dealId: deal._id }).sort({ start: 1 }).toArray(),
          services.storage.events.find({ orgId: p.orgId, dealId: deal._id }).sort({ at: -1 }).limit(50).toArray()
        ]);
      res.json({
        deal,
        company,
        contacts,
        evidence,
        inbound,
        drafts,
        attempts,
        assets,
        terms,
        payments,
        handoff,
        meetings,
        events
      });
    })
  );

  app.get(
    '/v2/deals/:id/events',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const deal = await services.storage.deals.findOne({ _id: req.params.id, orgId: p.orgId });
      if (!deal) throw new DomainError('NOT_FOUND', 'Deal not found');
      const events = await services.storage.events
        .find({ orgId: p.orgId, dealId: deal._id })
        .sort({ at: 1 })
        .toArray();
      res.json({ dealId: deal._id, events });
    })
  );

  app.get(
    '/v2/companies/:id',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const company = await services.storage.companies.findOne({ _id: req.params.id, orgId: p.orgId });
      if (!company) throw new DomainError('NOT_FOUND', 'Company not found');
      const [contacts, deals] = await Promise.all([
        services.storage.contacts.find({ orgId: p.orgId, companyId: company._id }).toArray(),
        services.storage.deals.find({ orgId: p.orgId, companyId: company._id }).toArray()
      ]);
      res.json({ company, contacts, deals });
    })
  );

  app.get(
    '/v2/research',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const [studies, plans, campaigns] = await Promise.all([
        services.storage.studies.find({ orgId: p.orgId }).sort({ createdAt: -1 }).toArray(),
        services.storage.campaignPlans.find({ orgId: p.orgId }).sort({ createdAt: -1 }).toArray(),
        services.storage.campaigns.find({ orgId: p.orgId }).sort({ createdAt: -1 }).toArray()
      ]);
      res.json({ studies, plans, campaigns });
    })
  );

  app.get(
    '/v2/calendar',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const [meetings, members, freshness] = await Promise.all([
        services.storage.meetings.find({ orgId: p.orgId }).sort({ start: 1 }).toArray(),
        services.storage.memberships.find({ orgId: p.orgId, status: 'active' }).toArray(),
        services.storage.freshness.find({ orgId: p.orgId, source: 'calendar' }).toArray()
      ]);
      const dealIds = [...new Set(meetings.map((m) => m.dealId))];
      const deals = dealIds.length
        ? await services.storage.deals.find({ _id: { $in: dealIds }, orgId: p.orgId }).toArray()
        : [];
      const dealMap = new Map(deals.map((d) => [d._id, d]));
      res.json({
        meetings: meetings.map((m) => ({ ...m, dealTitle: dealMap.get(m.dealId)?.title ?? m.dealId })),
        members: members.map((m) => ({ id: m._id, name: m.name, zone: m.zone, leaveWindows: m.leaveWindows })),
        providerFreshness: freshness[0] ?? { source: 'calendar', status: 'disconnected' }
      });
    })
  );

  app.get(
    '/v2/reports',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const intel = services.config.intelligenceProvider ? services.config.intelligenceProvider() : intelligenceBundle;
      const [deals, payments, connStats] = await Promise.all([
        services.storage.deals.find({ orgId: p.orgId }).toArray(),
        services.storage.payments.find({ orgId: p.orgId }).toArray(),
        computeOAuthConnectionStats(services.storage, p.orgId, intel.minPluginVersion)
      ]);
      const verified = payments.filter((x) => x.status === 'verified');
      const pending = payments.filter((x) => x.status === 'pending');
      const reversed = payments.filter((x) => x.status === 'reversed');
      const stages: Record<string, number> = {};
      const byPlaybookVersion: Record<string, { qualified: number; hold: number; disqualified: number; won: number; note: string }> = {};
      for (const d of deals) {
        stages[d.stage] = (stages[d.stage] ?? 0) + 1;
        const pv = d.qualification?.playbookVersion ?? 'unpinned';
        const bucket = (byPlaybookVersion[pv] ??= {
          qualified: 0,
          hold: 0,
          disqualified: 0,
          won: 0,
          note: 'Compare only at equal cohort maturity; small samples are directional only.'
        });
        if (d.qualification?.result === 'qualified') bucket.qualified += 1;
        if (d.qualification?.result === 'hold') bucket.hold += 1;
        if (d.qualification?.result === 'disqualified') bucket.disqualified += 1;
        if (d.stage === 'won' || d.stage === 'handed_over') bucket.won += 1;
      }
      res.json({
        totalDeals: deals.length,
        stages,
        byPlaybookVersion,
        collectedByCurrency: sumMoneyByCurrency(verified.map((x) => x.amount)),
        pendingByCurrency: sumMoneyByCurrency(pending.map((x) => x.amount)),
        reversedByCurrency: sumMoneyByCurrency(reversed.map((x) => x.amount)),
        connectionStats: {
          historicalGrants: connStats.historicalGrants,
          activeConnections: connStats.activeConnections,
          verifiedConnections: connStats.verifiedConnections,
          expiredConnections: connStats.expiredConnections,
          revokedConnections: connStats.revokedConnections,
          uniqueConnectedMembers: connStats.uniqueConnectedMembers
        },
        limitations: [
          'Currencies are reported separately and never summed without an explicit dated exchange rate.',
          'Only independently verified cleared payments count as collected revenue.',
          'Playbook version comparisons require sufficient sample size and equal cohort age.'
        ]
      });
    })
  );

  app.get(
    '/v2/activity',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const [events, runs, unknownAttempts, freshness] = await Promise.all([
        services.storage.events.find({ orgId: p.orgId }).sort({ at: -1 }).limit(100).toArray(),
        services.storage.runs.find({ orgId: p.orgId }).sort({ day: -1 }).limit(20).toArray(),
        services.storage.attempts.find({ orgId: p.orgId, state: 'unknown' }).toArray(),
        services.storage.freshness.find({ orgId: p.orgId }).toArray()
      ]);
      res.json({ events, runs, unknownAttempts, freshness });
    })
  );

  app.get(
    '/v2/settings',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const intel = services.config.intelligenceProvider ? services.config.intelligenceProvider() : intelligenceBundle;
      const [org, members, invitations, connStats, clients, capabilities, coverages, configProposals, studiesCount, activeCampaigns, totalCampaigns, pendingCampaignPlans, runsCount] = await Promise.all([
        services.storage.organizations.findOne({ _id: p.orgId }),
        services.storage.memberships.find({ orgId: p.orgId }).toArray(),
        services.storage.invitations.find({ orgId: p.orgId }).sort({ createdAt: -1 }).toArray(),
        computeOAuthConnectionStats(services.storage, p.orgId, intel.minPluginVersion),
        services.storage.oauthClients.find({}).toArray(),
        services.storage.hostCapabilities.find({ orgId: p.orgId }).toArray(),
        services.storage.coverages.find({ orgId: p.orgId }).sort({ createdAt: -1 }).toArray(),
        services.storage.configProposals.find({ orgId: p.orgId }).sort({ createdAt: -1 }).limit(30).toArray(),
        services.storage.studies.countDocuments({ orgId: p.orgId }),
        services.storage.campaigns.countDocuments({ orgId: p.orgId, active: true }),
        services.storage.campaigns.countDocuments({ orgId: p.orgId }),
        services.storage.campaignPlans.countDocuments({ orgId: p.orgId, status: 'pending_owner_review' }),
        services.storage.runs.countDocuments({ orgId: p.orgId })
      ]);
      const pendingConfigProposals = configProposals.filter((cp) => cp.status === 'pending_owner_review').length;
      const onboarding = org
        ? computeOnboardingReadiness(org, {
            connectedAgents: connStats.activeConnections,
            studies: studiesCount,
            activeCampaigns,
            totalCampaigns,
            pendingConfigProposals,
            pendingCampaignPlans,
            runs: runsCount
          })
        : undefined;
      const clientMap = new Map(clients.map((c) => [c._id, c.clientName]));
      const memberMap = new Map(members.map((m) => [m._id, m]));
      const grants = connStats.activeTokens.slice(0, 50).map((t) => {
        const mem = memberMap.get(t.memberId);
        return {
          id: t._id,
          clientId: t.clientId,
          clientName: clientMap.get(t.clientId) ?? t.clientId,
          memberId: t.memberId,
          memberName: mem?.name ?? t.memberId,
          memberEmail: mem?.email ?? '',
          scopes: t.scopes,
          dispatchEnabled: t.dispatchEnabled,
          accessExpiresAt: t.accessExpiresAt,
          revokedAt: t.revokedAt,
          lastMcpActivityAt: t.lastMcpActivityAt,
          lastClientVersion: t.lastClientVersion,
          connectionState: t.connectionState
        };
      });
      res.json({
        organization: org,
        currentUserRole: p.role,
        onboarding,
        connectionStats: {
          historicalGrants: connStats.historicalGrants,
          activeConnections: connStats.activeConnections,
          verifiedConnections: connStats.verifiedConnections,
          expiredConnections: connStats.expiredConnections,
          revokedConnections: connStats.revokedConnections,
          uniqueConnectedMembers: connStats.uniqueConnectedMembers
        },
        configProposals,
        mcpEndpoint: services.config.mcpResourceUrl,
        intelligence: {
          release: intel.release,
          pluginVersion: intel.pluginVersion,
          minPluginVersion: intel.minPluginVersion,
          digest: intel.digest,
          playbookCount: intel.playbooks.length
        },
        pluginDownloads: {
          codex: '/plugins/ssoc-codex.zip',
          claude: '/plugins/ssoc-claude.zip',
          antigravity: '/plugins/ssoc-antigravity.zip',
          skillsOnly: '/plugins/ssoc-skills-bundle.zip'
        },
        members: members.map((m) => ({
          id: m._id,
          name: m.name,
          email: m.email,
          role: m.role,
          status: m.status,
          zone: m.zone,
          dailyMinutes: m.dailyMinutes,
          maxActiveDeals: m.maxActiveDeals,
          leaveWindows: m.leaveWindows,
          senderBindings: m.senderBindings,
          version: m.version
        })),
        invitations: invitations.map((i) => ({
          id: i._id,
          email: i.email,
          role: i.role,
          expiresAt: i.expiresAt,
          revokedAt: i.revokedAt,
          acceptedAt: i.acceptedAt
        })),
        grants,
        capabilities,
        coverages
      });
    })
  );

  app.get(
    '/v2/business-context',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const day = formatDateInZone(new Date(), p.zone);
      const intel = services.config.intelligenceProvider ? services.config.intelligenceProvider() : intelligenceBundle;
      const [org, proposals, versions, comments, learnings, connStats, studiesCount, activeCampaigns, totalCampaigns, pendingCampaignPlans, runsCount, activeRun] = await Promise.all([
        services.storage.organizations.findOne({ _id: p.orgId }),
        services.storage.configProposals.find({ orgId: p.orgId }).sort({ createdAt: -1 }).limit(30).toArray(),
        services.storage.businessContextVersions.find({ orgId: p.orgId }).sort({ version: -1 }).limit(25).toArray(),
        services.storage.businessContextComments.find({ orgId: p.orgId }).sort({ createdAt: -1 }).limit(50).toArray(),
        services.storage.commercialLearnings.find({ orgId: p.orgId }).sort({ createdAt: -1 }).limit(30).toArray(),
        computeOAuthConnectionStats(services.storage, p.orgId, intel.minPluginVersion),
        services.storage.studies.countDocuments({ orgId: p.orgId }),
        services.storage.campaigns.countDocuments({ orgId: p.orgId, active: true }),
        services.storage.campaigns.countDocuments({ orgId: p.orgId }),
        services.storage.campaignPlans.countDocuments({ orgId: p.orgId, status: 'pending_owner_review' }),
        services.storage.runs.countDocuments({ orgId: p.orgId }),
        services.storage.runs.findOne({ orgId: p.orgId, memberId: p.memberId, day })
      ]);
      if (!org) throw new DomainError('NOT_FOUND', 'Workspace not found');
      const pendingConfigProposals = proposals.filter((x) => x.status === 'pending_owner_review').length;
      const summary = buildBusinessContextSummary(org, learnings.length, pendingConfigProposals);
      const onboarding = computeOnboardingReadiness(org, {
        connectedAgents: connStats.activeConnections,
        studies: studiesCount,
        activeCampaigns,
        totalCampaigns,
        pendingConfigProposals,
        pendingCampaignPlans,
        runs: runsCount,
        learnings: learnings.length,
        activeRunToday: Boolean(activeRun && activeRun.status === 'running')
      });
      res.json({
        organization: org,
        currentUserRole: p.role,
        summary,
        readiness: onboarding.readiness,
        connectionStats: {
          historicalGrants: connStats.historicalGrants,
          activeConnections: connStats.activeConnections,
          verifiedConnections: connStats.verifiedConnections,
          expiredConnections: connStats.expiredConnections,
          revokedConnections: connStats.revokedConnections,
          uniqueConnectedMembers: connStats.uniqueConnectedMembers
        },
        missing: computeBusinessContextMissing(org),
        sections: extractBusinessContextSections(org),
        fieldMeta: org.businessContext?.fieldMeta ?? {},
        draftNotes: org.businessContext?.draftNotes ?? null,
        proposals,
        versions,
        comments,
        learnings
      });
    })
  );

  app.post(
    '/v2/business-context/comments',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.auth.addBusinessContextComment(getWebPrincipal(req), req.body);
      res.status(201).json(doc);
    })
  );

  app.get(
    '/v2/settings/email',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      if (p.role !== 'owner') throw new DomainError('FORBIDDEN', 'Only owners can view email delivery configuration');
      const email = services.auth.getEmailService();
      const deliveries = await email.listDeliveries(p.orgId, 40);
      res.json({ config: email.getConfigStatus(), deliveries });
    })
  );
  app.post(
    '/v2/settings/email/test',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const wp = getWebPrincipal(req);
      if (wp.role !== 'owner' || !wp.activeOrgId) throw new DomainError('FORBIDDEN', 'Only owners can run email verification tests');
      const to = String(req.body.to ?? wp.email).trim() || wp.email;
      const result = await services.auth.getEmailService().sendTestEmail(wp.activeOrgId, to);
      res.json(result);
    })
  );
  app.post(
    '/v2/settings/email/deliveries/:id/retry',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const wp = getWebPrincipal(req);
      if (wp.role !== 'owner' || !wp.activeOrgId) throw new DomainError('FORBIDDEN', 'Only owners can retry email deliveries');
      const result = await services.auth.getEmailService().retryDelivery(wp.activeOrgId, req.params.id);
      res.json(result);
    })
  );

  app.post(
    '/v2/business-context/migrate-legacy',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.auth.migrateLegacyBusinessContext(getWebPrincipal(req));
      res.json(result);
    })
  );

  // --- Team Sales Operations: Work, Team, Revenue ---
  const toWorkActor = (req: Request) => {
    const p = toMcpStylePrincipal(getWebPrincipal(req));
    return { orgId: p.orgId, memberId: p.memberId, role: p.role, zone: p.zone, source: 'web' as const };
  };

  app.get(
    '/v2/work',
    requireSession,
    asyncRoute(async (req, res) => {
      const data = await services.work.listWorkBoard(toWorkActor(req), {
        view: req.query.view === 'mine' ? 'mine' : req.query.view === 'team' ? 'team' : undefined,
        status: req.query.status ? String(req.query.status) : undefined,
        parentType: req.query.parentType ? String(req.query.parentType) : undefined,
        parentId: req.query.parentId ? String(req.query.parentId) : undefined,
        ownerMemberId: req.query.ownerMemberId ? String(req.query.ownerMemberId) : undefined,
        blockedOnly: req.query.blocked === 'true',
        reviewOnly: req.query.review === 'true'
      });
      res.json(data);
    })
  );
  app.post(
    '/v2/initiatives',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.work.createInitiative(toWorkActor(req), req.body);
      res.status(201).json(doc);
    })
  );
  app.patch(
    '/v2/initiatives/:id',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.work.updateInitiative(toWorkActor(req), req.params.id, req.body);
      res.json(doc);
    })
  );
  app.post(
    '/v2/work',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.work.createWorkItem(toWorkActor(req), req.body);
      res.status(201).json(doc);
    })
  );
  app.patch(
    '/v2/work/:id',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.work.updateWorkItem(toWorkActor(req), req.params.id, req.body);
      res.json(doc);
    })
  );
  app.post(
    '/v2/work/:id/artifacts',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.work.addArtifact(toWorkActor(req), req.params.id, req.body);
      res.json(doc);
    })
  );
  app.post(
    '/v2/work/:id/transition',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.work.transitionWorkItem(toWorkActor(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/work/:id/review',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const result = await services.work.reviewWorkItem(toWorkActor(req), req.params.id, req.body);
      res.json(result);
    })
  );
  app.post(
    '/v2/work/:id/comments',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.work.addComment(toWorkActor(req), req.params.id, String(req.body.text ?? ''));
      res.json(doc);
    })
  );
  app.get(
    '/v2/team',
    requireSession,
    asyncRoute(async (req, res) => {
      const data = await services.work.getTeamDirectory(toWorkActor(req));
      res.json(data);
    })
  );
  app.patch(
    '/v2/team/:memberId/capability',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.work.updateMemberCapability(toWorkActor(req), req.params.memberId, req.body);
      res.json(doc);
    })
  );
  app.post(
    '/v2/team/planned',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.work.createPlannedContributor(toWorkActor(req), req.body);
      res.status(201).json(doc);
    })
  );
  app.post(
    '/v2/team/planned/:id/map',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.work.mapPlannedContributorToMember(toWorkActor(req), req.params.id, String(req.body.memberId ?? ''));
      res.json(doc);
    })
  );
  app.get(
    '/v2/revenue',
    requireSession,
    asyncRoute(async (req, res) => {
      const data = await services.work.getRevenueOverview(toWorkActor(req));
      res.json(data);
    })
  );
  app.post(
    '/v2/revenue/attributions',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.work.recordAttribution(toWorkActor(req), req.body);
      res.status(201).json(doc);
    })
  );

  // --- Commercial Operations: Legal Identity, Tax Rates, Invoices, Expenses, PDF ---
  const toCommercialActor = (req: Request) => {
    const p = toMcpStylePrincipal(getWebPrincipal(req));
    return { orgId: p.orgId, memberId: p.memberId, role: p.role, source: 'web' as const };
  };

  app.patch(
    '/v2/workspaces/legal-identity',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.commercial.updateLegalIdentity(toCommercialActor(req), req.body);
      res.json(doc);
    })
  );
  app.get(
    '/v2/commercial/finance',
    requireSession,
    asyncRoute(async (req, res) => {
      const data = await services.commercial.listCommercialFinance(toCommercialActor(req));
      res.json(data);
    })
  );
  app.post(
    '/v2/commercial/tax-rates',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.commercial.createTaxRate(toCommercialActor(req), req.body);
      res.status(201).json(doc);
    })
  );
  app.post(
    '/v2/commercial/invoices',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.commercial.createInvoice(toCommercialActor(req), req.body);
      res.status(201).json(doc);
    })
  );
  app.post(
    '/v2/commercial/invoices/:id/approve',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.commercial.approveInvoice(toCommercialActor(req), req.params.id);
      res.json(doc);
    })
  );
  app.post(
    '/v2/commercial/invoices/:id/issue',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.commercial.issueInvoice(toCommercialActor(req), req.params.id);
      res.json(doc);
    })
  );
  app.post(
    '/v2/commercial/invoices/:id/payments',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.commercial.recordInvoicePayment(toCommercialActor(req), req.params.id, req.body);
      res.json(doc);
    })
  );
  app.get(
    '/v2/commercial/invoices/:id/pdf',
    requireSession,
    asyncRoute(async (req, res) => {
      const { filename, buffer } = await services.commercial.renderInvoicePdf(toCommercialActor(req), req.params.id);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(buffer);
    })
  );
  app.post(
    '/v2/commercial/expenses',
    requireSession,
    requireCsrf,
    asyncRoute(async (req, res) => {
      const doc = await services.commercial.createExpense(toCommercialActor(req), req.body);
      res.status(201).json(doc);
    })
  );

  app.get(
    '/v2/search',
    requireSession,
    asyncRoute(async (req, res) => {
      const p = toMcpStylePrincipal(getWebPrincipal(req));
      const q = String(req.query.q ?? '').trim();
      if (!q) {
        res.json({ companies: [], deals: [], drafts: [], assets: [] });
        return;
      }
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const canAll = p.role === 'owner' || p.role === 'manager';
      const [companies, deals, drafts, assets] = await Promise.all([
        services.storage.companies.find({ orgId: p.orgId, $or: [{ name: rx }, { canonicalDomain: rx }] }).limit(8).toArray(),
        services.storage.deals
          .find({ orgId: p.orgId, title: rx, ...(canAll ? {} : { ownerMemberId: p.memberId }) })
          .limit(8)
          .toArray(),
        services.storage.drafts
          .find({ orgId: p.orgId, $or: [{ body: rx }, { destination: rx }], ...(canAll ? {} : { createdByMemberId: p.memberId }) })
          .limit(8)
          .toArray(),
        services.storage.assets.find({ orgId: p.orgId, title: rx }).limit(8).toArray()
      ]);
      res.json({ companies, deals, drafts, assets });
    })
  );

  return app;
}
