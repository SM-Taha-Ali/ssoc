import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestHarness } from './harness.mjs';

test('Slice 02: OAuth 2.1 discovery, PKCE S256, token rotation, reuse revocation, scope isolation & MCP HTTP', async () => {
  const h = await createTestHarness();
  try {
    // Anonymous /mcp returns 401 with WWW-Authenticate Bearer resource_metadata & scope
    const anon = await fetch(`${h.baseUrl}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(anon.status, 401);
    const wwwAuth = anon.headers.get('www-authenticate') ?? '';
    assert.match(wwwAuth, /resource_metadata=/);
    assert.match(wwwAuth, /scope=/);

    // Discovery metadata
    const prm = await h.api('/.well-known/oauth-protected-resource');
    assert.equal(prm.status, 200);
    assert.equal(prm.json.resource, `${h.baseUrl}/mcp`);

    const asm = await h.api('/.well-known/oauth-authorization-server');
    assert.equal(asm.status, 200);
    assert.deepEqual(asm.json.code_challenge_methods_supported, ['S256']);

    const taha = await h.registerAndLogin({ email: 'taha@mcp.test', name: 'Taha' });
    await h.api('/v2/workspaces', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { name: 'QuminAI', timezone: 'Asia/Karachi' }
    });

    // Link two separate MCP clients with different scopes
    const readClient = await h.authorizeOAuthClient({
      cookie: taha.cookie, csrf: taha.csrf, scopes: ['read'], clientName: 'Read-Only Host'
    });
    const fullClient = await h.authorizeOAuthClient({
      cookie: taha.cookie, csrf: taha.csrf, scopes: ['read', 'work', 'research', 'dispatch', 'finance', 'team'], clientName: 'Primary Host'
    });

    // Read-only client sees ONLY read tools
    const readList = await h.mcpCall(readClient.tokens.access_token, 'tools/list', {});
    assert.equal(readList.status, 200);
    const readNames = readList.json.result.tools.map((t) => t.name);
    assert.ok(readNames.includes('ssoc_context'));
    assert.ok(!readNames.includes('ssoc_reserve'));

    // Read-only client blocked if attempting out-of-scope tool call
    const forbidden = await h.mcpTool(readClient.tokens.access_token, 'ssoc_reserve', {
      draftId: 'd1', digest: 'x', sender: 's1', requestKey: 'k1', expectedVersion: 1
    });
    assert.equal(forbidden.isError, true);
    assert.equal(forbidden.error.code, 'FORBIDDEN');

    // Primary client sees all 28 tools and gets structuredContent + matching TextContent
    const fullList = await h.mcpCall(fullClient.tokens.access_token, 'tools/list', {});
    assert.equal(fullList.json.result.tools.length, 28);
    const ctxRes = await h.mcpTool(fullClient.tokens.access_token, 'ssoc_context', {});
    assert.equal(ctxRes.isError, false);
    assert.deepEqual(JSON.parse(ctxRes.text), ctxRes.data);
    assert.equal(ctxRes.data.role, 'owner');

    // Refresh token rotation
    const rotated = await h.api('/oauth/token', {
      method: 'POST',
      body: { grant_type: 'refresh_token', refresh_token: readClient.tokens.refresh_token, client_id: readClient.clientId }
    });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.json.access_token, readClient.tokens.access_token);

    // Reusing old rotated refresh token revokes entire family!
    const reuse = await h.api('/oauth/token', {
      method: 'POST',
      body: { grant_type: 'refresh_token', refresh_token: readClient.tokens.refresh_token, client_id: readClient.clientId }
    });
    assert.equal(reuse.status, 401);
    const afterFamilyRevoke = await h.mcpCall(rotated.json.access_token, 'tools/list', {});
    assert.equal(afterFamilyRevoke.status, 401);

    // Primary client remains unaffected
    const stillOk = await h.mcpTool(fullClient.tokens.access_token, 'ssoc_brief', { day: '2027-01-04' });
    assert.equal(stillOk.isError, false);
    assert.equal(stillOk.data.state, 'missing');

    // Explicit revoke endpoint invalidates grant
    await h.api('/oauth/revoke', { method: 'POST', body: { token: fullClient.tokens.access_token } });
    const afterRevoke = await h.mcpCall(fullClient.tokens.access_token, 'tools/list', {});
    assert.equal(afterRevoke.status, 401);
  } finally {
    await h.close();
  }
});
