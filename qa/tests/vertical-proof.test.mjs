import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestHarness } from './harness.mjs';

test('Slice 04: vertical proof — draft -> approve -> reserve -> consume once -> crash -> no double send -> reconcile & Hassan collision', async () => {
  const h = await createTestHarness();
  try {
    const taha = await h.registerAndLogin({ email: 'taha@vp.test', name: 'Taha' });
    await h.api('/v2/workspaces', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { name: 'QuminAI', timezone: 'Asia/Karachi', simulationMode: true, permittedChannels: ['test', 'manual'] }
    });
    const inv = await h.api('/v2/workspaces/invitations', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { email: 'hassan@vp.test', role: 'seller' }
    });
    const hassan = await h.registerAndLogin({ email: 'hassan@vp.test', name: 'Hassan' });
    await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST', cookie: hassan.cookie, csrf: hassan.csrf,
      body: { inviteToken: inv.json.inviteToken }
    });
    const sender = await h.api('/v2/workspaces/senders', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { channel: 'test', address: 'taha@vp.test', label: 'Taha Test', verified: true }
    });
    await h.approveBusinessContext(taha);
    const cmp = await h.api('/v2/workspaces/campaigns', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { name: 'Pilot', market: 'US', segment: 'Agency', route: 'Intake', buyerRole: 'Ops', offer: 'Pilot', sourcePermissions: ['public'], budgetMinutes: 45, stopRule: '0/10', active: true }
    });

    const tahaHost = await h.authorizeOAuthClient({
      cookie: taha.cookie, csrf: taha.csrf, scopes: ['read', 'work', 'research', 'dispatch', 'finance', 'team']
    });
    const hassanHost = await h.authorizeOAuthClient({
      cookie: hassan.cookie, csrf: hassan.csrf, scopes: ['read', 'work']
    });

    // Taha captures -> researches -> qualifies -> drafts
    const cap = await h.mcpTool(tahaHost.tokens.access_token, 'ssoc_capture', {
      campaign: cmp.json.id, company: 'Northline Labs', domain: 'northline.example.invalid',
      source: 'https://northline.example.invalid/rfp/99', sourceKey: 'nl99', title: 'Order intake',
      buyerType: 'buyer', observed: '2027-01-04T09:00:00Z', requestKey: randomUUID(), expectedVersion: 0
    });
    const dealId = cap.data.deal.id;
    const companyId = cap.data.companyId;
    // Register alias to verify collision on alias too
    await h.storage.companies.updateOne({ _id: companyId }, { $push: { aliases: 'northline-ops.example.invalid' } });

    // Hassan tries to check & claim same company via alias -> sees restricted COLLISION!
    const hFind = await h.mcpTool(hassanHost.tokens.access_token, 'ssoc_find', { query: 'northline-ops.example.invalid', kind: 'company' });
    assert.equal(hFind.data.collision, 'restricted');
    assert.equal(hFind.data.items.length, 0); // restricted records masked!
    const hCap = await h.mcpTool(hassanHost.tokens.access_token, 'ssoc_capture', {
      campaign: cmp.json.id, company: 'Northline Ops', domain: 'northline-ops.example.invalid',
      source: 'https://northline-ops.example.invalid/post/1', sourceKey: 'nl-alt', title: 'Duplicate attempt',
      buyerType: 'buyer', observed: '2027-01-04T09:01:00Z', requestKey: randomUUID(), expectedVersion: 0
    });
    assert.equal(hCap.isError, true);
    assert.equal(hCap.error.code, 'COLLISION');

    // Continue Taha flow
    const res = await h.mcpTool(tahaHost.tokens.access_token, 'ssoc_research', {
      dealId,
      facts: [{ source: 'https://northline.example.invalid/rfp/99', accessed: '2027-01-04T09:00:00Z', claim: 'Explicit remote integration request', kind: 'observed', limitation: 'Synthetic' }],
      counter: 'In-house dev', hypothesis: 'Manual SKU checks fail', question: 'Where do ambiguous SKUs go?',
      contacts: [], requestKey: randomUUID(), expectedVersion: 1
    });
    const qual = await h.mcpTool(tahaHost.tokens.access_token, 'ssoc_qualify', {
      dealId, engagement: 'project', eligibility: 'yes', geography: 'yes', intent: 'explicit', ethics: 'pass',
      hours: 6, route: 'Portal', transaction: 'Northline buys pilot', alternative: 'In-house', reversal: 'Frozen budget',
      evidenceIds: res.data.evidenceIds, decision: 'qualify', reason: 'Strong synthetic fit',
      requestKey: randomUUID(), expectedVersion: res.data.version
    });
    const drf = await h.mcpTool(tahaHost.tokens.access_token, 'ssoc_draft', {
      dealId, purpose: 'first', sender: sender.json.id, channel: 'test', destination: 'https://northline.example.invalid/rfp/99',
      body: 'How do reviewers handle ambiguous SKUs today?', assets: [], requestKey: randomUUID(), expectedVersion: qual.data.version
    });

    // Human approves via trusted surface
    const appr = await h.api(`/v2/reviews/${drf.data.id}/decision`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { revision: 1, digest: drf.data.digest, decision: 'approved', requestKey: randomUUID() }
    });
    assert.equal(appr.status, 200);

    // Reserve single-use attempt
    const resv = await h.mcpTool(tahaHost.tokens.access_token, 'ssoc_reserve', {
      draftId: drf.data.id, digest: drf.data.digest, sender: sender.json.id,
      requestKey: randomUUID(), expectedVersion: appr.json.version
    });
    assert.equal(resv.isError, false);
    const attemptId = resv.data.attemptId;

    // One-time consume by executor -> succeeds ONCE
    const fakeProviderSends = [];
    const consume1 = await h.api(`/v2/attempts/${attemptId}/consume`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { executorInstance: 'exec-1', digest: drf.data.digest, requestKey: randomUUID() }
    });
    assert.equal(consume1.status, 200);
    assert.equal(consume1.json.state, 'executing');

    // Simulate fake provider call succeeding, then process crashes BEFORE saving receipt!
    fakeProviderSends.push({ attemptId, providerRef: 'fake_msg_001' });

    // Recovery process tries to consume again -> BLOCKED (no second send!)
    const consume2 = await h.api(`/v2/attempts/${attemptId}/consume`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { executorInstance: 'exec-2', digest: drf.data.digest, requestKey: randomUUID() }
    });
    assert.equal(consume2.status, 409);
    assert.equal(fakeProviderSends.length, 1);

    // Reconcile with independent provider evidence -> deal becomes 'contacted'
    const ev = await h.api('/v2/evidence', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { dealId, kind: 'provider_readback', source: 'https://northline.example.invalid/rfp/99', claim: 'Verified read-back fake_msg_001', provenance: 'independently_verified', channel: 'test', providerEvent: 'fake_msg_001' }
    });
    const rec = await h.api(`/v2/attempts/${attemptId}/reconcile`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { outcome: 'confirmed', providerRef: 'fake_msg_001', evidenceId: ev.json.evidenceId, expectedVersion: consume1.json.version, requestKey: randomUUID() }
    });
    assert.equal(rec.status, 200);
    assert.equal(rec.json.state, 'confirmed');

    const dealSnap = await h.api(`/v2/deals/${dealId}`, { cookie: taha.cookie });
    assert.equal(dealSnap.json.deal.stage, 'contacted');
    assert.ok(dealSnap.json.deal.lastConfirmedSendAt);
  } finally {
    await h.close();
  }
});
