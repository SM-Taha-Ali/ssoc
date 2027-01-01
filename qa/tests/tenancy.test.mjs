import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestHarness } from './harness.mjs';

test('Slice 01: multi-tenant onboarding, invitations, cross-tenant NOT_FOUND, role & owner guards', async () => {
  const h = await createTestHarness();
  try {
    // Org 1: QuminAI (Taha owner, Hassan seller)
    const taha = await h.registerAndLogin({ email: 'taha@quminai.test', name: 'Taha' });
    const ws1 = await h.api('/v2/workspaces', {
      method: 'POST',
      cookie: taha.cookie,
      csrf: taha.csrf,
      body: { name: 'QuminAI', domain: 'quminai.test', timezone: 'Asia/Karachi', simulationMode: true, permittedChannels: ['test', 'manual'] }
    });
    assert.equal(ws1.status, 201);
    const org1 = ws1.json.orgId;

    // Invite Hassan as seller
    const inv = await h.api('/v2/workspaces/invitations', {
      method: 'POST',
      cookie: taha.cookie,
      csrf: taha.csrf,
      body: { email: 'hassan@quminai.test', role: 'seller' }
    });
    assert.equal(inv.status, 201);

    // Wrong email cannot redeem invitation
    const intruder = await h.registerAndLogin({ email: 'wrong@quminai.test', name: 'Wrong' });
    const badAccept = await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST',
      cookie: intruder.cookie,
      csrf: intruder.csrf,
      body: { inviteToken: inv.json.inviteToken }
    });
    assert.equal(badAccept.status, 403);

    // Hassan redeems invitation
    const hassan = await h.registerAndLogin({ email: 'hassan@quminai.test', name: 'Hassan' });
    const okAccept = await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST',
      cookie: hassan.cookie,
      csrf: hassan.csrf,
      body: { inviteToken: inv.json.inviteToken, zone: 'Asia/Karachi' }
    });
    assert.equal(okAccept.status, 200);
    assert.equal(okAccept.json.role, 'seller');

    // Replay of used invite fails
    const replay = await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST',
      cookie: hassan.cookie,
      csrf: hassan.csrf,
      body: { inviteToken: inv.json.inviteToken }
    });
    assert.equal(replay.status, 409);

    // Revoked invite fails
    const inv2 = await h.api('/v2/workspaces/invitations', {
      method: 'POST',
      cookie: taha.cookie,
      csrf: taha.csrf,
      body: { email: 'revoked@quminai.test', role: 'seller' }
    });
    await h.api(`/v2/workspaces/invitations/${inv2.json.inviteId}`, { method: 'DELETE', cookie: taha.cookie, csrf: taha.csrf });
    const revokedUser = await h.registerAndLogin({ email: 'revoked@quminai.test', name: 'Revoked' });
    const revAccept = await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST',
      cookie: revokedUser.cookie,
      csrf: revokedUser.csrf,
      body: { inviteToken: inv2.json.inviteToken }
    });
    assert.equal(revAccept.status, 403);

    // Seller cannot escalate own role or invite owner or update org policy
    const escRole = await h.api(`/v2/workspaces/members/${okAccept.json.memberId}/role`, {
      method: 'PATCH',
      cookie: hassan.cookie,
      csrf: hassan.csrf,
      body: { role: 'owner' }
    });
    assert.equal(escRole.status, 403);
    const escPolicy = await h.api('/v2/workspaces/policy', {
      method: 'PATCH',
      cookie: hassan.cookie,
      csrf: hassan.csrf,
      body: { maxProjectHours: 999 }
    });
    assert.equal(escPolicy.status, 403);

    // Last owner cannot remove self or demote self
    const demoteSelf = await h.api(`/v2/workspaces/members/${ws1.json.memberId}/role`, {
      method: 'PATCH',
      cookie: taha.cookie,
      csrf: taha.csrf,
      body: { role: 'seller' }
    });
    assert.equal(demoteSelf.status, 409);
    const removeSelf = await h.api(`/v2/workspaces/members/${ws1.json.memberId}`, {
      method: 'DELETE',
      cookie: taha.cookie,
      csrf: taha.csrf
    });
    assert.equal(removeSelf.status, 409);

    // Org 2: Second tenant (Carol) with identical buyer domain
    const carol = await h.registerAndLogin({ email: 'carol@other.test', name: 'Carol' });
    const ws2 = await h.api('/v2/workspaces', {
      method: 'POST',
      cookie: carol.cookie,
      csrf: carol.csrf,
      body: { name: 'Other Agency', domain: 'other.test', timezone: 'UTC' }
    });
    assert.equal(ws2.status, 201);
    assert.notEqual(ws2.json.orgId, org1);

    await h.approveBusinessContext(taha);
    await h.approveBusinessContext(carol);
    const cmp1 = await h.api('/v2/workspaces/campaigns', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { name: 'C1', market: 'US', segment: 'Agency', route: 'Intake', buyerRole: 'Ops', offer: 'Pilot', sourcePermissions: ['public'], budgetMinutes: 45, stopRule: '0/10', active: true }
    });
    const cap1 = await h.api('/v2/tools/ssoc_capture', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: {
        campaign: cmp1.json.id, company: 'Shared Buyer', domain: 'sharedbuyer.example.invalid',
        source: 'https://sharedbuyer.example.invalid/rfp/1', sourceKey: 'rfp1', title: 'Org1 Deal',
        buyerType: 'buyer', observed: '2027-01-04T09:00:00Z', requestKey: randomUUID(), expectedVersion: 0
      }
    });
    assert.equal(cap1.status, 200);

    // Org 2 captures exact same domain — ZERO collision across tenants!
    const cmp2 = await h.api('/v2/workspaces/campaigns', {
      method: 'POST', cookie: carol.cookie, csrf: carol.csrf,
      body: { name: 'C2', market: 'US', segment: 'Agency', route: 'Intake', buyerRole: 'Ops', offer: 'Pilot', sourcePermissions: ['public'], budgetMinutes: 45, stopRule: '0/10', active: true }
    });
    const cap2 = await h.api('/v2/tools/ssoc_capture', {
      method: 'POST', cookie: carol.cookie, csrf: carol.csrf,
      body: {
        campaign: cmp2.json.id, company: 'Shared Buyer', domain: 'sharedbuyer.example.invalid',
        source: 'https://sharedbuyer.example.invalid/rfp/1', sourceKey: 'rfp1', title: 'Org2 Deal',
        buyerType: 'buyer', observed: '2027-01-04T09:00:00Z', requestKey: randomUUID(), expectedVersion: 0
      }
    });
    assert.equal(cap2.status, 200);
    assert.notEqual(cap2.json.deal.id, cap1.json.deal.id);

    // Cross-tenant ID returns indistinguishable NOT_FOUND
    const crossDeal = await h.api(`/v2/deals/${cap1.json.deal.id}`, { cookie: carol.cookie });
    const fakeDeal = await h.api('/v2/deals/deal_nonexistent', { cookie: carol.cookie });
    assert.equal(crossDeal.status, 404);
    assert.equal(fakeDeal.status, 404);
    assert.equal(crossDeal.json.code, 'NOT_FOUND');
    assert.equal(fakeDeal.json.code, 'NOT_FOUND');

    // Member removal revokes OAuth tokens immediately
    const grant = await h.authorizeOAuthClient({ cookie: hassan.cookie, csrf: hassan.csrf, scopes: ['read'] });
    const okCtx = await h.mcpTool(grant.tokens.access_token, 'ssoc_context', {});
    assert.equal(okCtx.isError, false);
    await h.api(`/v2/workspaces/members/${okAccept.json.memberId}`, { method: 'DELETE', cookie: taha.cookie, csrf: taha.csrf });
    const revokedCtx = await h.mcpCall(grant.tokens.access_token, 'tools/call', { name: 'ssoc_context', arguments: {} });
    assert.equal(revokedCtx.status, 401);
  } finally {
    await h.close();
  }
});
