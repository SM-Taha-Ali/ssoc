import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createTestHarness } from './harness.mjs';

test('Team sales operations: zero-campaign initiative, dependencies, artifact & reviewer gates, dedupe, capabilities, revenue privacy, campaign clone', async () => {
  const h = await createTestHarness();
  try {
    const owner = await h.registerAndLogin({ email: 'to-owner@example.test', name: 'Owner', password: 'Password1234!' });
    const ws = await h.api('/v2/workspaces', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { name: 'TeamOps Demo Co', timezone: 'UTC', simulationMode: true, permittedChannels: ['test', 'manual'] }
    });
    assert.equal(ws.status, 201);

    const inv1 = await h.api('/v2/workspaces/invitations', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { email: 'to-m1@example.test', role: 'seller' }
    });
    const m1 = await h.registerAndLogin({ email: 'to-m1@example.test', name: 'Member One', password: 'Password1234!' });
    const acc1 = await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST', cookie: m1.cookie, csrf: m1.csrf,
      body: { inviteToken: inv1.json.inviteToken }
    });
    const m1Id = acc1.json.memberId;

    const inv2 = await h.api('/v2/workspaces/invitations', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { email: 'to-m2@example.test', role: 'seller' }
    });
    const m2 = await h.registerAndLogin({ email: 'to-m2@example.test', name: 'Member Two', password: 'Password1234!' });
    const acc2 = await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST', cookie: m2.cookie, csrf: m2.csrf,
      body: { inviteToken: inv2.json.inviteToken }
    });
    const m2Id = acc2.json.memberId;

    const hostA = await h.authorizeOAuthClient({
      cookie: m1.cookie, csrf: m1.csrf,
      scopes: ['read', 'work'], clientName: 'Host A'
    });
    const hostB = await h.authorizeOAuthClient({
      cookie: m1.cookie, csrf: m1.csrf,
      scopes: ['read', 'work'], clientName: 'Host B'
    });

    // 1. Works with ZERO campaigns & ZERO leads! Owner creates internal launch initiative
    const ini = await h.api('/v2/initiatives', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { title: 'Internal Launch Prep', description: 'Deliverables before opening outreach' }
    });
    assert.equal(ini.status, 201, ini.text);
    const iniId = ini.json._id;

    // 2. Owner creates gated task t1 assigned to m1 + dependent task t2 assigned to m2
    const t1 = await h.api('/v2/work', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: {
        parentType: 'initiative', parentId: iniId,
        title: 'Prepare synthetic walkthrough', deliverable: 'Recorded walkthrough URL',
        ownerMemberId: m1Id, reviewRequired: true, requiresArtifact: true,
        estimatedMinutes: 60, dedupeKey: 'launch-walkthrough-1'
      }
    });
    assert.equal(t1.status, 201, t1.text);
    assert.equal(t1.json.status, 'ready');

    // Duplicate creation across two hosts returns the same record (dedupeKey)
    const dup = await h.mcpTool(hostB.tokens.access_token, 'ssoc_work_update', {
      requestKey: randomUUID(), expectedVersion: 0, action: 'create_work',
      parentType: 'initiative', parentId: iniId,
      title: 'Prepare synthetic walkthrough', deliverable: 'Duplicate attempt',
      dedupeKey: 'launch-walkthrough-1'
    });
    assert.equal(dup.isError, false);
    assert.equal(dup.data.id, t1.json._id);

    const t2 = await h.api('/v2/work', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: {
        parentType: 'initiative', parentId: iniId,
        title: 'Publish internal launch note', deliverable: 'Reviewed summary',
        ownerMemberId: m2Id, dependencies: [t1.json._id], reviewRequired: false
      }
    });
    assert.equal(t2.status, 201, t2.text);
    assert.equal(t2.json.status, 'waiting'); // blocked by t1!

    // 3. Second member (m2) sees only their authorized queue (does NOT see m1's task)
    const m2Board = await h.api('/v2/work?view=mine', { cookie: m2.cookie });
    assert.equal(m2Board.status, 200);
    assert.equal(m2Board.json.items.length, 1);
    assert.equal(m2Board.json.items[0]._id, t2.json._id);

    // 4. Move ready -> in_progress first, then verify artifact gate blocks in_review without artifact
    const startT1 = await h.mcpTool(hostA.tokens.access_token, 'ssoc_work_update', {
      requestKey: randomUUID(), expectedVersion: t1.json.version,
      action: 'transition', workId: t1.json._id, status: 'in_progress'
    });
    assert.equal(startT1.isError, false, JSON.stringify(startT1.error));

    const noArt = await h.mcpTool(hostA.tokens.access_token, 'ssoc_work_update', {
      requestKey: randomUUID(), expectedVersion: startT1.data.version,
      action: 'transition', workId: t1.json._id, status: 'in_review'
    });
    assert.equal(noArt.isError, true);
    assert.equal(noArt.error.code, 'EVIDENCE_REQUIRED');

    // Attach durable artifact & move to in_review
    const art = await h.mcpTool(hostA.tokens.access_token, 'ssoc_work_update', {
      requestKey: randomUUID(), expectedVersion: startT1.data.version,
      action: 'add_artifact', workId: t1.json._id,
      label: 'Walkthrough v1', locator: 'https://demo.example.invalid/walkthrough-v1', kind: 'link'
    });
    assert.equal(art.isError, false, JSON.stringify(art.error));

    const toReview = await h.mcpTool(hostA.tokens.access_token, 'ssoc_work_update', {
      requestKey: randomUUID(), expectedVersion: art.data.version,
      action: 'transition', workId: t1.json._id, status: 'in_review'
    });
    assert.equal(toReview.isError, false, JSON.stringify(toReview.error));
    assert.equal(toReview.data.status, 'in_review');

    // Self-approval blocked for MCP assistant!
    const selfApprove = await h.mcpTool(hostA.tokens.access_token, 'ssoc_work_update', {
      requestKey: randomUUID(), expectedVersion: toReview.data.version,
      action: 'transition', workId: t1.json._id, status: 'completed'
    });
    assert.equal(selfApprove.isError, true);
    assert.equal(selfApprove.error.code, 'FORBIDDEN');

    // Stale move rejected
    const stale = await h.api(`/v2/work/${t1.json._id}/transition`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { expectedVersion: 1, status: 'in_progress' }
    });
    assert.equal(stale.status, 409);

    // 5. Human reviewer requests revision -> in_progress; resubmit -> approve -> UNBLOCKS t2!
    const revReq = await h.api(`/v2/work/${t1.json._id}/review`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { expectedVersion: toReview.data.version, decision: 'revision_requested', note: 'Add edge case check' }
    });
    assert.equal(revReq.status, 200, revReq.text);
    assert.equal(revReq.json.item.status, 'in_progress');

    const resubmit = await h.api(`/v2/work/${t1.json._id}/transition`, {
      method: 'POST', cookie: m1.cookie, csrf: m1.csrf,
      body: { expectedVersion: revReq.json.item.version, status: 'in_review' }
    });
    assert.equal(resubmit.status, 200);

    const approve = await h.api(`/v2/work/${t1.json._id}/review`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { expectedVersion: resubmit.json.item.version, decision: 'approved', note: 'Looks solid' }
    });
    assert.equal(approve.status, 200, approve.text);
    assert.equal(approve.json.item.status, 'completed');
    assert.deepEqual(approve.json.unblockedIds, [t2.json._id]);

    // Verify Today and Work agree!
    const today = await h.api('/v2/today', { cookie: owner.cookie });
    assert.equal(today.status, 200);
    assert.equal(today.json.workSummary.inReview, 0);
    assert.equal(today.json.workSummary.blocked, 0);

    // 6. Team capability profile (separate from permissions)
    const capUpd = await h.api(`/v2/team/${m1Id}/capability`, {
      method: 'PATCH', cookie: m1.cookie, csrf: m1.csrf,
      body: { preferredRole: 'Demos', strengths: ['Integrations'], supervision: 'independent', reviewerEligible: false }
    });
    assert.equal(capUpd.status, 200);
    const teamMcp = await h.mcpTool(hostA.tokens.access_token, 'ssoc_team', {});
    assert.equal(teamMcp.isError, false);
    assert.ok(teamMcp.data.members.some((x) => x.id === m1Id && x.capabilityProfile?.preferredRole === 'Demos'));

    // 7. Campaign clone creates paused draft copy preserving original
    await h.approveBusinessContext(owner);
    const cmp = await h.api('/v2/workspaces/campaigns', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: {
        name: 'UK Pilot', market: 'United Kingdom', segment: 'Agencies', route: 'manual',
        buyerRole: 'Ops', offer: 'Pilot', sourcePermissions: ['public'], budgetMinutes: 60, stopRule: '0/15', active: true
      }
    });
    const cloned = await h.api(`/v2/workspaces/campaigns/${cmp.json.id}/clone`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf, body: {}
    });
    assert.equal(cloned.status, 201);
    assert.equal(cloned.json.active, false);
    assert.equal(cloned.json.clonedFromId, cmp.json.id);

    // 8. Revenue privacy: private attribution notes never leak across members
    const deal = await h.mcpTool(
      (await h.authorizeOAuthClient({ cookie: owner.cookie, csrf: owner.csrf, scopes: ['read', 'work', 'research'] })).tokens.access_token,
      'ssoc_capture',
      {
        campaign: cmp.json.id, company: 'Rev Priv Co', domain: 'revpriv.example.invalid',
        source: 'https://revpriv.example.invalid/rfp', sourceKey: 'rp1', title: 'Rev Priv Deal',
        buyerType: 'buyer', observed: '2027-01-04T09:00:00Z', requestKey: randomUUID(), expectedVersion: 0
      }
    );
    assert.equal(deal.isError, false);
    await h.api('/v2/revenue/attributions', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { dealId: deal.data.deal.id, memberId: m1Id, role: 'originator', sourcedBy: 'member', optInAgreement: true, entitlementNote: 'SECRET-M1-TERM' }
    });
    const revM2 = await h.api('/v2/revenue', { cookie: m2.cookie });
    assert.equal(revM2.status, 200);
    assert.equal(revM2.json.scope, 'personal');
    assert.equal(revM2.json.attributions.length, 0); // ZERO leak to m2!
    assert.equal(revM2.json.collectedByCurrency.length, 0); // No org totals!
  } finally {
    await h.close();
  }
});
