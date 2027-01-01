import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestHarness } from './harness.mjs';

test('Slice 03: idempotency KEY_REUSE, stale CAS, inbound pauses draft, stop suppresses, unknown locks retry, receipt proof gate', async () => {
  const h = await createTestHarness();
  try {
    const taha = await h.registerAndLogin({ email: 'taha@dom.test', name: 'Taha' });
    const ws = await h.api('/v2/workspaces', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { name: 'QuminAI', timezone: 'Asia/Karachi', simulationMode: true, permittedChannels: ['test', 'manual'] }
    });
    const sender = await h.api('/v2/workspaces/senders', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { channel: 'test', address: 'taha@dom.test', label: 'Test', verified: true }
    });
    await h.approveBusinessContext(taha);
    const cmp = await h.api('/v2/workspaces/campaigns', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { name: 'C1', market: 'US', segment: 'Agency', route: 'Intake', buyerRole: 'Ops', offer: 'Pilot', sourcePermissions: ['public'], budgetMinutes: 45, stopRule: '0/10', active: true }
    });
    const host = await h.authorizeOAuthClient({
      cookie: taha.cookie, csrf: taha.csrf, scopes: ['read', 'work', 'research', 'dispatch', 'finance', 'team']
    });
    const token = host.tokens.access_token;

    // 1. Capture + idempotent replay + KEY_REUSE
    const capKey = randomUUID();
    const capArgs = {
      campaign: cmp.json.id, company: 'Cobalt Ops', domain: 'cobaltops.example.invalid',
      source: 'https://cobaltops.example.invalid/rfp/1', sourceKey: 'cb1', title: 'Inbox intake',
      buyerType: 'buyer', observed: '2027-01-04T09:00:00Z', requestKey: capKey, expectedVersion: 0
    };
    const cap1 = await h.mcpTool(token, 'ssoc_capture', capArgs);
    assert.equal(cap1.isError, false);
    const dealId = cap1.data.deal.id;

    // Replay identical request -> returns original result
    const capReplay = await h.mcpTool(token, 'ssoc_capture', capArgs);
    assert.equal(capReplay.isError, false);
    assert.equal(capReplay.data.deal.id, dealId);

    // Same key with changed payload -> KEY_REUSE
    const keyReuse = await h.mcpTool(token, 'ssoc_capture', { ...capArgs, title: 'Altered title' });
    assert.equal(keyReuse.isError, true);
    assert.equal(keyReuse.error.code, 'KEY_REUSE');

    // 2. Research -> stale CAS rejected
    const staleRes = await h.mcpTool(token, 'ssoc_research', {
      dealId,
      facts: [{ source: 'https://cobaltops.example.invalid/rfp/1', accessed: '2027-01-04T09:00:00Z', claim: 'Buyer needs review', kind: 'observed', limitation: 'Test' }],
      counter: 'Incumbent', hypothesis: 'Manual bottleneck', question: 'How matched?', contacts: [],
      requestKey: randomUUID(), expectedVersion: 99
    });
    assert.equal(staleRes.isError, true);
    assert.equal(staleRes.error.code, 'STALE');
    assert.equal(staleRes.error.currentVersion, 1);

    const res1 = await h.mcpTool(token, 'ssoc_research', {
      dealId,
      facts: [{ source: 'https://cobaltops.example.invalid/rfp/1', accessed: '2027-01-04T09:00:00Z', claim: 'Buyer needs review', kind: 'observed', limitation: 'Test' }],
      counter: 'Incumbent', hypothesis: 'Manual bottleneck', question: 'How matched?', contacts: [],
      requestKey: randomUUID(), expectedVersion: 1
    });
    assert.equal(res1.isError, false);

    // Qualify rejects foreign/missing evidence
    const badQual = await h.mcpTool(token, 'ssoc_qualify', {
      dealId, engagement: 'project', eligibility: 'yes', geography: 'yes', intent: 'explicit', ethics: 'pass',
      route: 'Intake', transaction: 'Pilot', alternative: 'Native', reversal: 'Lock-in',
      evidenceIds: ['ev_fake'], decision: 'qualify', reason: 'Test',
      requestKey: randomUUID(), expectedVersion: res1.data.version
    });
    assert.equal(badQual.isError, true);
    assert.equal(badQual.error.code, 'EVIDENCE_REQUIRED');

    const qual = await h.mcpTool(token, 'ssoc_qualify', {
      dealId, engagement: 'project', eligibility: 'yes', geography: 'yes', intent: 'explicit', ethics: 'pass',
      hours: 6, route: 'Intake', transaction: 'Pilot', alternative: 'Native', reversal: 'Lock-in',
      evidenceIds: res1.data.evidenceIds, decision: 'qualify', reason: 'Documented project',
      requestKey: randomUUID(), expectedVersion: res1.data.version
    });
    assert.equal(qual.data.result, 'qualified');

    // 3. Draft -> inbound arrives -> prior draft immediately invalidated!
    const drf1 = await h.mcpTool(token, 'ssoc_draft', {
      dealId, purpose: 'first', sender: sender.json.id, channel: 'test', destination: 'ops@cobaltops.example.invalid',
      body: 'How do you handle duplicate orders?', assets: [], requestKey: randomUUID(), expectedVersion: qual.data.version
    });
    assert.equal(drf1.isError, false);
    // Human approves draft 1
    const appr1 = await h.api(`/v2/reviews/${drf1.data.id}/decision`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { revision: 1, digest: drf1.data.digest, decision: 'approved', requestKey: randomUUID() }
    });
    assert.equal(appr1.status, 200);

    // Inbound arrives before reserve!
    const inb = await h.mcpTool(token, 'ssoc_inbound', {
      dealId, channel: 'test', externalId: 'in1', at: '2027-01-04T09:05:00Z',
      from: 'ops@cobaltops.example.invalid', body: 'Can we talk Tuesday?', category: 'interest',
      requestKey: randomUUID(), expectedVersion: qual.data.version + 1
    });
    assert.equal(inb.data.paused, true);

    // Attempting to reserve draft 1 now fails (invalidated)
    const rev1 = await h.mcpTool(token, 'ssoc_review', { draftId: drf1.data.id });
    assert.equal(rev1.data.state, 'invalidated');
    const badReserve = await h.mcpTool(token, 'ssoc_reserve', {
      draftId: drf1.data.id, digest: drf1.data.digest, sender: sender.json.id,
      requestKey: randomUUID(), expectedVersion: rev1.data.version
    });
    assert.equal(badReserve.isError, true);

    // 4. New reply draft -> approve -> reserve -> receipt 'confirmed' without verified evidence downgrades to 'reported'
    const drf2 = await h.mcpTool(token, 'ssoc_draft', {
      dealId, purpose: 'reply', sender: sender.json.id, channel: 'test', destination: 'ops@cobaltops.example.invalid',
      body: 'Yes, Tuesday works. Two slots?', assets: [], requestKey: randomUUID(), expectedVersion: inb.data.version
    });
    const appr2 = await h.api(`/v2/reviews/${drf2.data.id}/decision`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { revision: 1, digest: drf2.data.digest, decision: 'approved', requestKey: randomUUID() }
    });
    const resv2 = await h.mcpTool(token, 'ssoc_reserve', {
      draftId: drf2.data.id, digest: drf2.data.digest, sender: sender.json.id,
      requestKey: randomUUID(), expectedVersion: appr2.json.version
    });
    assert.equal(resv2.isError, false);

    // Model claims confirmed without independently verified proof -> stays 'reported'
    const rcptReported = await h.mcpTool(token, 'ssoc_receipt', {
      attemptId: resv2.data.attemptId, state: 'confirmed', at: '2027-01-04T09:10:00Z',
      detail: 'No proof attached', requestKey: randomUUID(), expectedVersion: 1
    });
    assert.equal(rcptReported.data.status, 'reported');

    // Mark unknown -> locks destination + purpose!
    const rcptUnk = await h.mcpTool(token, 'ssoc_receipt', {
      attemptId: resv2.data.attemptId, state: 'unknown', at: '2027-01-04T09:11:00Z',
      detail: 'Timeout during provider send', requestKey: randomUUID(), expectedVersion: rcptReported.data.version
    });
    assert.equal(rcptUnk.data.status, 'unknown');

    // New reply draft to same destination+purpose blocked on reserve due to UNKNOWN lock
    const drf3 = await h.mcpTool(token, 'ssoc_draft', {
      dealId, purpose: 'reply', sender: sender.json.id, channel: 'test', destination: 'ops@cobaltops.example.invalid',
      body: 'Retry attempt', assets: [], requestKey: randomUUID(), expectedVersion: inb.data.version + 1
    });
    const appr3 = await h.api(`/v2/reviews/${drf3.data.id}/decision`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { revision: 1, digest: drf3.data.digest, decision: 'approved', requestKey: randomUUID() }
    });
    const lockedReserve = await h.mcpTool(token, 'ssoc_reserve', {
      draftId: drf3.data.id, digest: drf3.data.digest, sender: sender.json.id,
      requestKey: randomUUID(), expectedVersion: appr3.json.version
    });
    assert.equal(lockedReserve.isError, true);
    assert.equal(lockedReserve.error.code, 'UNKNOWN');

    // 5. Inbound 'stop' suppresses permanently
    const stop = await h.mcpTool(token, 'ssoc_inbound', {
      dealId, channel: 'test', externalId: 'stop1', at: '2027-01-04T09:15:00Z',
      from: 'ops@cobaltops.example.invalid', body: 'Please unsubscribe us.', category: 'stop',
      requestKey: randomUUID(), expectedVersion: inb.data.version + 2
    });
    assert.equal(stop.data.suppressed, true);

    // Cannot reopen suppressed deal
    const reopen = await h.mcpTool(token, 'ssoc_disposition', {
      dealId, state: 'reopen', reason: 'Try reopen', evidenceId: res1.data.evidenceIds[0],
      requestKey: randomUUID(), expectedVersion: stop.data.version
    });
    assert.equal(reopen.isError, true);
    assert.equal(reopen.error.code, 'SUPPRESSED');
  } finally {
    await h.close();
  }
});
