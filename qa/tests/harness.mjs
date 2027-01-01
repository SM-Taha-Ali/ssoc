import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { Storage } from '../../packages/storage/dist/index.js';
import { SsocServices } from '../../packages/services/dist/index.js';
import { createApp } from '../../apps/api/dist/app.js';

export const MONGO_URI_BASE = process.env.SSOC_TEST_MONGO_URI ?? 'mongodb://127.0.0.1:27099';

export async function createTestHarness(options = {}) {
  const dbName = `ssoc_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const uri = `${MONGO_URI_BASE}/${dbName}?replicaSet=rs0`;
  const storage = await Storage.connect(uri, dbName);
  await storage.ensureIndexes();

  let currentTime = options.initialTime ? new Date(options.initialTime) : new Date('2027-01-04T09:00:00Z');
  const clock = () => new Date(currentTime.getTime());
  const setTime = (isoOrDate) => { currentTime = new Date(isoOrDate); };
  const advanceMinutes = (m) => { currentTime = new Date(currentTime.getTime() + m * 60 * 1000); };

  const services = new SsocServices(storage, {
    baseUrl: 'http://127.0.0.1:0',
    mcpResourceUrl: 'http://127.0.0.1:0/mcp',
    cursorSecret: 'test-cursor-secret-value-123456',
    clock
  });

  const app = createApp(services, { allowedOrigins: ['http://127.0.0.1:5173'] });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  services.config.baseUrl = baseUrl;
  services.config.mcpResourceUrl = `${baseUrl}/mcp`;

  const close = async () => {
    await new Promise((resolve) => server.close(resolve));
    await storage.db.dropDatabase();
    await storage.close();
  };

  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers ?? {}) };
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.csrf) headers['x-csrf-token'] = opts.csrf;
    if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const setCookie = res.headers.getSetCookie?.() ?? [];
    const cookiePair = setCookie.find((c) => c.startsWith('ssoc_session='))?.split(';')[0];
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* html/text response */ }
    return { status: res.status, headers: res.headers, json, text, cookie: cookiePair };
  }

  async function registerAndLogin({ email, name, password = 'StrongPassword123!' }) {
    const reg = await api('/v2/auth/register', { method: 'POST', body: { email, name, password } });
    if (reg.status !== 201) throw new Error(`Register failed: ${reg.status} ${reg.text}`);
    const ver = await api('/v2/auth/verify', { method: 'POST', body: { token: reg.json.verifyToken } });
    if (ver.status !== 200) throw new Error(`Verify failed: ${ver.status} ${ver.text}`);
    const login = await api('/v2/auth/login', { method: 'POST', body: { email, password } });
    if (login.status !== 200) throw new Error(`Login failed: ${login.status} ${login.text}`);
    return {
      personId: login.json.person.id,
      email,
      name,
      cookie: login.cookie,
      csrf: login.json.csrfToken
    };
  }

  async function authorizeOAuthClient({ cookie, csrf, scopes, clientName = 'Test MCP Client' }) {
    const redirectUri = 'http://127.0.0.1:9999/cb';
    const reg = await api('/oauth/register', {
      method: 'POST',
      body: { client_name: clientName, redirect_uris: [redirectUri] }
    });
    const clientId = reg.json.client_id;
    const verifier = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const auth = await api('/oauth/authorize', {
      method: 'POST',
      cookie,
      csrf,
      body: {
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'st1',
        resource: `${baseUrl}/mcp`,
        scopes,
        decision: 'allow'
      }
    });
    if (auth.status !== 200) throw new Error(`Authorize failed: ${auth.status} ${auth.text}`);
    const tok = await api('/oauth/token', {
      method: 'POST',
      body: {
        grant_type: 'authorization_code',
        code: auth.json.code,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: `${baseUrl}/mcp`
      }
    });
    if (tok.status !== 200) throw new Error(`Token exchange failed: ${tok.status} ${tok.text}`);
    return { clientId, redirectUri, tokens: tok.json };
  }

  async function mcpCall(bearer, method, params, id = 1) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${bearer}`
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, headers: res.headers, json, text };
  }

  async function mcpTool(bearer, name, args) {
    const res = await mcpCall(bearer, 'tools/call', { name, arguments: args });
    const result = res.json?.result;
    if (result?.isError) {
      return { isError: true, error: JSON.parse(result.content[0].text), raw: res };
    }
    return { isError: false, data: result?.structuredContent, text: result?.content?.[0]?.text, raw: res };
  }

  async function approveBusinessContext(owner, positioning = 'Approved test workspace positioning.') {
    const r = await api('/v2/workspaces/policy', {
      method: 'PATCH',
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: { positioning, approveBusinessContext: true }
    });
    if (r.status !== 200) throw new Error(`approveBusinessContext failed: ${r.status} ${r.text}`);
    return r.json;
  }

  return {
    storage,
    services,
    baseUrl,
    api,
    clock,
    setTime,
    advanceMinutes,
    registerAndLogin,
    authorizeOAuthClient,
    approveBusinessContext,
    mcpCall,
    mcpTool,
    close
  };
}
