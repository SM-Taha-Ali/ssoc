import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword } from '../../packages/domain/dist/index.js';
import { createTestHarness } from './harness.mjs';

test('Admin-approved founding member: distinct from emailVerified, unapproved blocked, forced password change gates OAuth until changed', async () => {
  const h = await createTestHarness();
  try {
    const owner = await h.registerAndLogin({ email: 'owner@fnd.test', name: 'Owner' });
    const ws = await h.api('/v2/workspaces', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { name: 'Founding Org', timezone: 'Asia/Karachi', simulationMode: true, permittedChannels: ['test'] }
    });

    // Unverified AND NOT adminApproved cannot log in
    await h.api('/v2/auth/register', {
      method: 'POST', body: { email: 'random@fnd.test', name: 'Random', password: 'StrongPassword123!' }
    });
    const blockedLogin = await h.api('/v2/auth/login', {
      method: 'POST', body: { email: 'random@fnd.test', password: 'StrongPassword123!' }
    });
    assert.equal(blockedLogin.status, 403);

    // Admin-approved founding account with emailVerified=false & mustChangePassword=true
    const tempPw = 'TempSecure#987654!';
    const perId = 'per_founding_test_1';
    await h.storage.persons.insertOne({
      _id: perId,
      email: 'ali@fnd.test',
      name: 'Ali',
      passwordHash: hashPassword(tempPw),
      emailVerified: false,
      adminApproved: true,
      adminApprovedAt: new Date(),
      mustChangePassword: true,
      createdAt: new Date(),
      updatedAt: new Date()
    });
    await h.storage.memberships.insertOne({
      _id: 'mem_founding_test_1',
      orgId: ws.json.orgId,
      personId: perId,
      email: 'ali@fnd.test',
      name: 'Ali',
      role: 'seller',
      status: 'active',
      zone: 'Asia/Karachi',
      dailyMinutes: 90, maxActiveDeals: 30, maxNewDecisions: 5, maxOutboundReviews: 8,
      leaveWindows: [], delegatedScope: [], senderBindings: [],
      version: 1, createdAt: new Date(), updatedAt: new Date()
    });

    // Can sign in, gets emailVerified: false, adminApproved: true, mustChangePassword: true
    const aliLogin = await h.api('/v2/auth/login', {
      method: 'POST', body: { email: 'ali@fnd.test', password: tempPw }
    });
    assert.equal(aliLogin.status, 200);
    assert.equal(aliLogin.json.person.emailVerified, false);
    assert.equal(aliLogin.json.person.adminApproved, true);
    assert.equal(aliLogin.json.person.mustChangePassword, true);

    // OAuth authorize blocked while mustChangePassword is true
    const reg = await h.api('/oauth/register', {
      method: 'POST', body: { client_name: 'Blocked Agent', redirect_uris: ['http://127.0.0.1:9999/cb'] }
    });
    const oauthBlocked = await h.api('/oauth/authorize', {
      method: 'POST', cookie: aliLogin.cookie, csrf: aliLogin.json.csrfToken,
      body: {
        client_id: reg.json.client_id, redirect_uri: 'http://127.0.0.1:9999/cb',
        code_challenge: 'a'.repeat(43), code_challenge_method: 'S256',
        state: 's', resource: `${h.baseUrl}/mcp`, scopes: ['read'], decision: 'allow'
      }
    });
    assert.equal(oauthBlocked.status, 403);

    // Reject reusing temp password
    const samePw = await h.api('/v2/auth/change-password', {
      method: 'POST', cookie: aliLogin.cookie, csrf: aliLogin.json.csrfToken,
      body: { currentPassword: tempPw, newPassword: tempPw }
    });
    assert.equal(samePw.status, 400);

    // Change password cleanly clears mustChangePassword while KEEPING emailVerified=false
    const newPw = 'RealPrivatePass#2027!';
    const chg = await h.api('/v2/auth/change-password', {
      method: 'POST', cookie: aliLogin.cookie, csrf: aliLogin.json.csrfToken,
      body: { currentPassword: tempPw, newPassword: newPw }
    });
    assert.equal(chg.status, 200);
    assert.equal(chg.json.mustChangePassword, false);

    // Old temp password no longer works
    assert.equal((await h.api('/v2/auth/login', { method: 'POST', body: { email: 'ali@fnd.test', password: tempPw } })).status, 401);

    // New password works, OAuth now allowed, emailVerified STILL false (never falsely marked verified!)
    const aliNew = await h.api('/v2/auth/login', { method: 'POST', body: { email: 'ali@fnd.test', password: newPw } });
    assert.equal(aliNew.status, 200);
    assert.equal(aliNew.json.person.mustChangePassword, false);
    assert.equal(aliNew.json.person.emailVerified, false);
    const host = await h.authorizeOAuthClient({ cookie: aliNew.cookie, csrf: aliNew.json.csrfToken, scopes: ['read'], clientName: 'Ali Agent' });
    const ctx = await h.mcpTool(host.tokens.access_token, 'ssoc_context', {});
    assert.equal(ctx.isError, false);

    // Team directory distinguishes emailVerified vs adminApproved
    const team = await h.api('/v2/team', { cookie: owner.cookie });
    const aliRow = team.json.members.find((m) => m.email === 'ali@fnd.test');
    assert.equal(aliRow.emailVerified, false);
    assert.equal(aliRow.adminApproved, true);
    assert.equal(aliRow.mustChangePassword, false);
  } finally {
    await h.close();
  }
});
