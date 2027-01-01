import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestHarness } from './harness.mjs';

test('Slice 06: meeting conflicts, scope versions, payment verification/split/currency/refund, partial Slack+ClickUp handoff', async () => {
  const h = await createTestHarness();
  try {
    const taha = await h.registerAndLogin({ email: 'taha@lc.test', name: 'Taha' });
    await h.api('/v2/workspaces', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { name: 'QuminAI', timezone: 'Asia/Karachi', simulationMode: true, permittedChannels: ['test'] }
    });
    const sender = await h.api('/v2/workspaces/senders', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { channel: 'test', address: 'taha@lc.test', label: 'T', verified: true }
    });
    await h.approveBusinessContext(taha);
    const cmp = await h.api('/v2/workspaces/campaigns', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { name: 'C', market: 'US', segment: 'A', route: 'R', buyerRole: 'Ops', offer: 'Pilot', sourcePermissions: ['p'], budgetMinutes: 45, stopRule: '0/10', active: true }
    });
    const host = await h.authorizeOAuthClient({
      cookie: taha.cookie, csrf: taha.csrf, scopes: ['read', 'work', 'research', 'dispatch', 'finance', 'team']
    });
    const tok = host.tokens.access_token;

    const cap = await h.mcpTool(tok, 'ssoc_capture', {
      campaign: cmp.json.id, company: 'Moss Works', domain: 'mossworks.example.invalid',
      source: 'https://mossworks.example.invalid/rfp', sourceKey: 'mw1', title: 'Pilot handoff',
      buyerType: 'buyer', observed: '2027-01-04T09:00:00Z', requestKey: randomUUID(), expectedVersion: 0
    });
    const dealId = cap.data.deal.id;

    // 1. Confirmed meeting + overlapping conflict detection
    const evCal = await h.api('/v2/evidence', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { dealId, kind: 'calendar', source: 'https://mossworks.example.invalid/rfp', claim: 'Confirmed call', provenance: 'independently_verified', providerEvent: 'cal1' }
    });
    const mtg1 = await h.mcpTool(tok, 'ssoc_meeting', {
      dealId, start: '2027-01-05T10:00:00Z', end: '2027-01-05T10:30:00Z', zone: 'Asia/Karachi',
      status: 'confirmed', evidenceId: evCal.json.evidenceId, notes: 'Discovery', requestKey: randomUUID(), expectedVersion: 1
    });
    assert.equal(mtg1.isError, false);

    // Overlapping confirmed meeting rejected with CONFLICT
    const mtgConflict = await h.mcpTool(tok, 'ssoc_meeting', {
      dealId, start: '2027-01-05T10:15:00Z', end: '2027-01-05T10:45:00Z', zone: 'Asia/Karachi',
      status: 'confirmed', evidenceId: evCal.json.evidenceId, notes: 'Overlap', requestKey: randomUUID(), expectedVersion: mtg1.data.version
    });
    assert.equal(mtgConflict.isError, true);
    assert.equal(mtgConflict.error.code, 'CONFLICT');

    // 2. Scope v1 -> draft -> supersede with v2 accepted -> draft v1 invalidated!
    const t1 = await h.mcpTool(tok, 'ssoc_terms', {
      dealId, mode: 'pilot', scope: 'v1', exclusions: 'Prod', steps: [{ title: 'M1', acceptance: 'Pass', cost: { minor: 50000, currency: 'USD' }, hours: 8 }],
      expiry: '2027-01-20', state: 'draft', requestKey: randomUUID(), expectedVersion: mtg1.data.version
    });
    const drfT1 = await h.mcpTool(tok, 'ssoc_draft', {
      dealId, purpose: 'proposal', sender: sender.json.id, channel: 'test', destination: 'buyer@mossworks.example.invalid',
      body: 'Proposal v1', assets: [], termsId: t1.data.id, requestKey: randomUUID(), expectedVersion: t1.data.version
    });
    const evAcc = await h.api('/v2/evidence', {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { dealId, kind: 'acceptance', source: 'https://mossworks.example.invalid/rfp', claim: 'Written acceptance of v2', provenance: 'independently_verified', providerEvent: 'acc1' }
    });
    const t2 = await h.mcpTool(tok, 'ssoc_terms', {
      dealId, previous: t1.data.id, mode: 'milestone', scope: 'v2 accepted', exclusions: 'Prod',
      steps: [{ title: 'M1', acceptance: 'Pass', cost: { minor: 50000, currency: 'USD' }, hours: 8 }],
      expiry: '2027-01-25', state: 'accepted', evidenceId: evAcc.json.evidenceId, requestKey: randomUUID(), expectedVersion: drfT1.data.version ? t1.data.version + 1 : 0
    });
    assert.equal(t2.isError, false);
    assert.deepEqual(t2.data.firstDue, { minor: 50000, currency: 'USD' });

    const revOld = await h.mcpTool(tok, 'ssoc_review', { draftId: drfT1.data.id });
    assert.equal(revOld.data.state, 'invalidated');

    // 3. Payment verification: wrong currency rejected, partial $200 stays pending, remaining $300 -> ONE Won, duplicate idempotent
    const badCur = await h.mcpTool(tok, 'ssoc_payment_report', {
      dealId, termsId: t2.data.id, amount: { minor: 50000, currency: 'GBP' }, provider: 'wire', reference: 'tx_gbp',
      paidAt: '2027-01-06T09:00:00Z', proofRef: evAcc.json.evidenceId, requestKey: randomUUID(), expectedVersion: t2.data.version
    });
    assert.equal(badCur.isError, true);
    assert.equal(badCur.error.code, 'MONEY_MISMATCH');

    const p1 = await h.mcpTool(tok, 'ssoc_payment_report', {
      dealId, termsId: t2.data.id, amount: { minor: 20000, currency: 'USD' }, provider: 'wire', reference: 'tx_1',
      paidAt: '2027-01-06T09:00:00Z', proofRef: evAcc.json.evidenceId, requestKey: randomUUID(), expectedVersion: t2.data.version
    });
    assert.equal(p1.data.verification, 'pending');
    const v1 = await h.api(`/v2/payments/${p1.data.id}/verify`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { receiptRef: 'rcpt_1', amount: { minor: 20000, currency: 'USD' }, verifiedAt: '2027-01-06T10:00:00Z', requestKey: randomUUID() }
    });
    assert.equal(v1.json.dealWon, false); // $200 < $500 stays payment_pending!

    // Duplicate transaction reference does NOT double-count
    const dup = await h.mcpTool(tok, 'ssoc_payment_report', {
      dealId, termsId: t2.data.id, amount: { minor: 20000, currency: 'USD' }, provider: 'wire', reference: 'tx_1',
      paidAt: '2027-01-06T09:00:00Z', proofRef: evAcc.json.evidenceId, requestKey: randomUUID(), expectedVersion: t2.data.version
    });
    assert.equal(dup.data.verification, 'previously_verified');

    const p2 = await h.mcpTool(tok, 'ssoc_payment_report', {
      dealId, termsId: t2.data.id, amount: { minor: 30000, currency: 'USD' }, provider: 'wire', reference: 'tx_2',
      paidAt: '2027-01-06T11:00:00Z', proofRef: evAcc.json.evidenceId, requestKey: randomUUID(), expectedVersion: t2.data.version
    });
    const v2 = await h.api(`/v2/payments/${p2.data.id}/verify`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { receiptRef: 'rcpt_2', amount: { minor: 30000, currency: 'USD' }, verifiedAt: '2027-01-06T12:00:00Z', requestKey: randomUUID() }
    });
    assert.equal(v2.json.dealWon, true);
    assert.equal(v2.json.clearedMinor, 50000);

    // 4. Handoff: Slack succeeds, ClickUp fails -> partial; retry ClickUp only + delivery owner ack -> handed_over
    const hnd1 = await h.mcpTool(tok, 'ssoc_handoff', {
      dealId, deliveryOwner: 'Hassan', termsId: t2.data.id, slackRef: 'slack://C12345',
      evidenceIds: [evAcc.json.evidenceId], risks: ['ClickUp failed'], state: 'partial',
      requestKey: randomUUID(), expectedVersion: t2.data.version + 1
    });
    assert.ok(hnd1.data.missing.includes('clickupRef'));
    assert.ok(hnd1.data.missing.includes('deliveryOwnerAck'));

    const ack = await h.api(`/v2/handoffs/${hnd1.data.id}/ack`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { deliveryOwner: 'Hassan', refs: { clickupRef: 'clickup://list/999' }, requestKey: randomUUID() }
    });
    assert.equal(ack.json.state, 'complete');
    const dealDone = await h.api(`/v2/deals/${dealId}`, { cookie: taha.cookie });
    assert.equal(dealDone.json.deal.stage, 'handed_over');

    // 5. Refund reversal emits finance alert
    const rev = await h.api(`/v2/payments/${p2.data.id}/reverse`, {
      method: 'POST', cookie: taha.cookie, csrf: taha.csrf,
      body: { reason: 'Customer bank chargeback', requestKey: randomUUID() }
    });
    assert.equal(rev.json.status, 'reversed');
    assert.equal(rev.json.alertEmitted, true);
  } finally {
    await h.close();
  }
});
