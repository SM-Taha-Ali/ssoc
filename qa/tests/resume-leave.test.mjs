import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { runMaintenanceCycle } from '../../workers/maintenance/dist/index.js';
import { createTestHarness } from './harness.mjs';

test('Slice 07: missed-run recovery, leave with accepted cover, and aged attempt locked to unknown', async () => {
  const h = await createTestHarness({ initialTime: '2027-01-04T05:00:00Z' }); // 10:00 PKT Monday
  try {
    const taha = await h.registerAndLogin({ email: 'taha@ops.test', name: 'Taha' });
    const ws = await h.api('/v2/workspaces', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { name: 'QuminAI', timezone: 'Asia/Karachi', simulationMode: true, permittedChannels: ['test'] }
    });
    const inv = await h.api('/v2/workspaces/invitations', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { email: 'hassan@ops.test', role: 'seller' }
    });
    const hassan = await h.registerAndLogin({ email: 'hassan@ops.test', name: 'Hassan' });
    const hAcc = await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST', cookie: hassan.cookie, csrf: hassan.csrf,
      body: { inviteToken: inv.json.inviteToken, zone: 'Asia/Karachi' }
    });
    const tHost = await h.authorizeOAuthClient({
      cookie: taha.cookie, csrf: taha.csrf, scopes: ['read', 'work', 'research', 'dispatch', 'finance', 'team']
    });
    const hHost = await h.authorizeOAuthClient({
      cookie: hassan.cookie, csrf: hassan.csrf, scopes: ['read', 'work']
    });

    // Day 1 morning run starts & completes cleanly
    const r1 = await h.mcpTool(tHost.tokens.access_token, 'ssoc_run', {
      day: '2027-01-04', mode: 'start', step: 'reconcile', refs: [], notes: 'Day 1 start',
      requestKey: randomUUID(), expectedVersion: 0
    });
    assert.equal(r1.isError, false);
    const r1Done = await h.mcpTool(tHost.tokens.access_token, 'ssoc_run', {
      day: '2027-01-04', mode: 'complete', step: 'briefed', refs: [], notes: 'Day 1 done',
      requestKey: randomUUID(), expectedVersion: r1.data.version
    });
    assert.equal(r1Done.isError, false);

    // Day 2 morning run missed past 10:20 PKT (05:30Z Tuesday)
    h.setTime('2027-01-05T05:30:00Z');
    const maint = await runMaintenanceCycle(h.storage, { now: h.clock() });
    assert.ok(maint.missedRunsDetected >= 1);

    // Expired short-lived access token must be rejected until refreshed (proves TTL works!)
    const expiredBrief = await h.mcpCall(tHost.tokens.access_token, 'tools/call', { name: 'ssoc_brief', arguments: { day: '2027-01-05' } });
    assert.equal(expiredBrief.status, 401);

    // Rotate refresh tokens for Day 2
    const tRot = await h.api('/oauth/token', {
      method: 'POST', body: { grant_type: 'refresh_token', refresh_token: tHost.tokens.refresh_token, client_id: tHost.clientId }
    });
    const hRot = await h.api('/oauth/token', {
      method: 'POST', body: { grant_type: 'refresh_token', refresh_token: hHost.tokens.refresh_token, client_id: hHost.clientId }
    });
    tHost.tokens = tRot.json;
    hHost.tokens = hRot.json;

    // Recovery brief reports missing state clearly
    const brief = await h.mcpTool(tHost.tokens.access_token, 'ssoc_brief', { day: '2027-01-05' });
    assert.equal(brief.data.state, 'missing');

    // Taha creates deal & goes on leave nominating Hassan
    await h.approveBusinessContext(taha);
    const cmp = await h.api('/v2/workspaces/campaigns', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { name: 'C', market: 'US', segment: 'A', route: 'R', buyerRole: 'O', offer: 'P', sourcePermissions: ['p'], budgetMinutes: 45, stopRule: '0/10', active: true }
    });
    const cap = await h.mcpTool(tHost.tokens.access_token, 'ssoc_capture', {
      campaign: cmp.json.id, company: 'Cover Co', domain: 'coverco.example.invalid',
      source: 'https://coverco.example.invalid/rfp', sourceKey: 'cv1', title: 'Urgent call',
      buyerType: 'buyer', observed: '2027-01-05T05:30:00Z', requestKey: randomUUID(), expectedVersion: 0
    });
    await h.mcpTool(tHost.tokens.access_token, 'ssoc_action', {
      dealId: cap.data.deal.id, verb: 'create', kind: 'meeting', due: '2027-01-06T10:00:00Z',
      reason: 'Discovery call A', requestKey: randomUUID(), expectedVersion: 1
    });

    // Before coverage accepted, Hassan cannot see Cover Co deal
    const hBefore = await h.mcpTool(hHost.tokens.access_token, 'ssoc_queue', { day: '2027-01-06', view: 'coverage' });
    assert.equal(hBefore.data.items.length, 0);

    // Taha sets away window covering Jan 6
    const avail = await h.mcpTool(tHost.tokens.access_token, 'ssoc_availability', {
      start: '2027-01-06T00:00:00Z', end: '2027-01-07T00:00:00Z', mode: 'away', coverMember: hAcc.json.memberId,
      requestKey: randomUUID(), expectedVersion: 1
    });
    assert.equal(avail.data.affected, 1);

    // Hassan accepts cover
    const covDoc = await h.storage.coverages.findOne({ orgId: ws.json.orgId, toMemberId: hAcc.json.memberId });
    assert.ok(covDoc);
    const covAcc = await h.api(`/v2/coverage/${covDoc._id}/accept`, {
      method: 'POST', cookie: hassan.cookie, csrf: hassan.csrf,
      body: { decision: 'accepted', requestKey: randomUUID() }
    });
    assert.equal(covAcc.status, 200);

    h.setTime('2027-01-06T05:00:00Z');
    const hRot2 = await h.api('/oauth/token', {
      method: 'POST', body: { grant_type: 'refresh_token', refresh_token: hHost.tokens.refresh_token, client_id: hHost.clientId }
    });
    hHost.tokens = hRot2.json;
    const hAfter = await h.mcpTool(hHost.tokens.access_token, 'ssoc_queue', { day: '2027-01-06', view: 'coverage' });
    assert.equal(hAfter.data.items.length, 1);
    assert.equal(hAfter.data.items[0].id, cap.data.deal.id);

    // Aged reserved attempt is locked to UNKNOWN by maintenance worker (never auto-resends!)
    await h.storage.attempts.insertOne({
      _id: 'att_aged_1', orgId: ws.json.orgId, dealId: cap.data.deal.id, draftId: 'drf_x',
      draftVersion: 1, draftDigest: 'dig', sender: 'snd', channel: 'test', destination: 'x@coverco.example.invalid',
      purpose: 'first', mode: 'host', state: 'reserved', validUntil: new Date('2027-01-06T04:00:00Z'),
      createdByMemberId: ws.json.memberId, version: 1, createdAt: new Date('2027-01-06T03:58:00Z'), updatedAt: new Date('2027-01-06T03:58:00Z')
    });
    const m2 = await runMaintenanceCycle(h.storage, { now: h.clock() });
    assert.equal(m2.agedAttemptsLockedUnknown, 1);
    const locked = await h.storage.attempts.findOne({ _id: 'att_aged_1' });
    assert.equal(locked.state, 'unknown');
  } finally {
    await h.close();
  }
});
