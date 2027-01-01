import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  addMoney,
  assertSafeHttpsUrl,
  assertStageTransition,
  calculateCapacity,
  computeCadenceSchedule,
  computeDraftDigest,
  computePayloadFingerprint,
  computePriceFloorMinor,
  evaluateCompanyCollision,
  evaluateQualificationGate,
  formatDateInZone,
  isSharedDomain,
  localDateTimeToUtc,
  normalizeDomain,
  signCursor,
  stripTrackingParams,
  sumMoneyByCurrency,
  sumStepsTotal,
  verifyCursor,
  verifyPkceS256
} from '../../packages/domain/dist/index.js';

test('money enforces integer minor units and currency isolation', () => {
  assert.deepEqual(addMoney({ minor: 20000, currency: 'USD' }, { minor: 30000, currency: 'USD' }), {
    minor: 50000,
    currency: 'USD'
  });
  assert.throws(() => addMoney({ minor: 100, currency: 'USD' }, { minor: 100, currency: 'GBP' }), /mismatched currencies/);
  assert.throws(() => addMoney({ minor: 10.5, currency: 'USD' }, { minor: 100, currency: 'USD' }), /safe integer/);
  assert.deepEqual(
    sumMoneyByCurrency([
      { minor: 35000, currency: 'USD' },
      { minor: 50000, currency: 'USD' },
      { minor: 10000, currency: 'GBP' }
    ]),
    [
      { minor: 10000, currency: 'GBP' },
      { minor: 85000, currency: 'USD' }
    ]
  );
  assert.deepEqual(sumStepsTotal([{ cost: { minor: 35000, currency: 'USD' } }, { cost: { minor: 15000, currency: 'USD' } }]), {
    total: { minor: 50000, currency: 'USD' },
    firstDue: { minor: 35000, currency: 'USD' }
  });
  // $210 cost, 40% margin, 0% fee => $350 floor
  assert.equal(computePriceFloorMinor({ economicCostMinor: 21000, targetMarginRate: 0.4, feeRate: 0 }), 35000);
  // 21000 / (1 - 0.4 - 0.1) = 42000
  assert.equal(computePriceFloorMinor({ economicCostMinor: 21000, targetMarginRate: 0.4, feeRate: 0.1 }), 42000);
  assert.throws(() => computePriceFloorMinor({ economicCostMinor: 21000, targetMarginRate: 0.6, feeRate: 0.5 }));
});

test('capacity matches runbook formula and freezes admission on leave/stale/overdue', () => {
  // 30m meeting, 10m replies, 6m follow-ups, 15m proposal => 29m left, admit floor(29/8)=3
  const cap = calculateCapacity({
    dailyMinutes: 90,
    maxActiveDeals: 30,
    maxNewDecisions: 5,
    maxOutboundReviews: 8,
    activeDeals: 10,
    meetingMinutes: 30,
    replyMinutes: 10,
    followupMinutes: 6,
    proposalMinutes: 15,
    outboundReviewsUsed: 2,
    overdueHighPriorityCount: 0,
    inboxStale: false,
    onLeave: false
  });
  assert.equal(cap.minutes, 29);
  assert.equal(cap.admit, 3);
  assert.equal(cap.blocked, false);

  const stale = calculateCapacity({ ...cap, dailyMinutes: 90, maxActiveDeals: 30, maxNewDecisions: 5, maxOutboundReviews: 8, activeDeals: 0, meetingMinutes: 0, replyMinutes: 0, followupMinutes: 0, proposalMinutes: 0, outboundReviewsUsed: 0, overdueHighPriorityCount: 0, inboxStale: true, onLeave: false });
  assert.equal(stale.admit, 0);
  assert.equal(stale.blocked, true);

  const away = calculateCapacity({ dailyMinutes: 90, maxActiveDeals: 30, maxNewDecisions: 5, maxOutboundReviews: 8, activeDeals: 0, meetingMinutes: 0, replyMinutes: 0, followupMinutes: 0, proposalMinutes: 0, outboundReviewsUsed: 0, overdueHighPriorityCount: 0, inboxStale: false, onLeave: true });
  assert.equal(away.minutes, 0);
  assert.equal(away.admit, 0);
});

test('time, DST, business days, and cadence schedule avoid weekend bunching', () => {
  // Friday Jan 8 2027 10:00 PKT -> +3 business days = Wed Jan 13 2027
  const sendAt = localDateTimeToUtc('2027-01-08', '10:00', 'Asia/Karachi');
  assert.equal(formatDateInZone(sendAt, 'Asia/Karachi'), '2027-01-08');
  const cadence = computeCadenceSchedule({ firstConfirmedSendAt: sendAt, zone: 'Asia/Karachi' });
  assert.equal(cadence[0].step, 'd4');
  assert.equal(cadence[0].localDate, '2027-01-13');
  assert.equal(cadence[3].step, 'd16_dormant');
  // DST check: 14:00 PKT in January is 04:00 Toronto; in July it is 05:00 Toronto
  const janUtc = localDateTimeToUtc('2027-01-04', '14:00', 'Asia/Karachi');
  const julUtc = localDateTimeToUtc('2027-07-04', '14:00', 'Asia/Karachi');
  const fmt = (d, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).format(d);
  assert.equal(fmt(janUtc, 'America/Toronto'), '04');
  assert.equal(fmt(julUtc, 'America/Toronto'), '05');
});

test('URL safety rejects non-HTTPS, private hosts, credentials, and strips tracking params', () => {
  assert.ok(assertSafeHttpsUrl('https://buyer.example.invalid/rfp/1'));
  assert.throws(() => assertSafeHttpsUrl('http://buyer.example/rfp/1'));
  assert.throws(() => assertSafeHttpsUrl('javascript:alert(1)'));
  assert.throws(() => assertSafeHttpsUrl('https://user:pass@buyer.example/'));
  assert.throws(() => assertSafeHttpsUrl('https://127.0.0.1/admin'));
  assert.throws(() => assertSafeHttpsUrl('https://192.168.1.1/internal'));
  assert.throws(() => assertSafeHttpsUrl('https://localhost/secret'));
  const clean = stripTrackingParams('https://buyer.example/post?id=42&utm_source=x&fbclid=y');
  assert.equal(clean, 'https://buyer.example/post?id=42');
});

test('domain collision never collapses shared domains and protects other owners', () => {
  assert.equal(normalizeDomain('https://www.AtlasFreight.com/jobs'), 'atlasfreight.com');
  assert.equal(isSharedDomain('gmail.com'), true);
  assert.equal(isSharedDomain('upwork.com'), true);
  assert.equal(isSharedDomain('atlasfreight.com'), false);

  const existing = [{
    id: 'cmp1',
    canonicalDomain: 'atlasfreight.com',
    aliases: ['atlas-ops.com'],
    normalizedName: 'atlas freight',
    ownerMemberId: 'taha'
  }];
  assert.equal(
    evaluateCompanyCollision({ domain: 'atlas-ops.com', companyName: 'Atlas Alias', existing, actorMemberId: 'hassan', canViewAll: false }).state,
    'restricted'
  );
  assert.equal(
    evaluateCompanyCollision({ domain: 'atlas-ops.com', companyName: 'Atlas Alias', existing, actorMemberId: 'taha', canViewAll: false }).state,
    'owned'
  );
  assert.equal(
    evaluateCompanyCollision({ domain: 'gmail.com', companyName: 'Unrelated Person', existing, actorMemberId: 'hassan', canViewAll: false }).state,
    'clear'
  );
});

test('qualification gate enforces structured facts only (no keyword lists)', () => {
  assert.throws(() =>
    evaluateQualificationGate({
      engagement: 'project', eligibility: 'yes', geography: 'yes', intent: 'explicit', ethics: 'pass',
      decision: 'qualify', evidenceIds: [], suppressed: false, hasCapacity: true
    })
  );
  assert.equal(
    evaluateQualificationGate({
      engagement: 'project', eligibility: 'no', geography: 'yes', intent: 'explicit', ethics: 'pass',
      decision: 'qualify', evidenceIds: ['ev1'], suppressed: false, hasCapacity: true
    }).result,
    'disqualified'
  );
  assert.equal(
    evaluateQualificationGate({
      engagement: 'project', eligibility: 'unknown', geography: 'yes', intent: 'explicit', ethics: 'pass',
      decision: 'qualify', evidenceIds: ['ev1'], suppressed: false, hasCapacity: true
    }).result,
    'hold'
  );
  // 40-hour opportunity held when maxProjectHours is 20
  assert.equal(
    evaluateQualificationGate({
      engagement: 'project', eligibility: 'yes', geography: 'yes', intent: 'explicit', ethics: 'pass',
      decision: 'qualify', evidenceIds: ['ev1'], suppressed: false, hasCapacity: true, maxProjectHours: 20, hours: 40
    }).result,
    'hold'
  );
  assert.throws(() =>
    evaluateQualificationGate({
      engagement: 'project', eligibility: 'yes', geography: 'yes', intent: 'explicit', ethics: 'pass',
      decision: 'qualify', evidenceIds: ['ev1'], suppressed: true, hasCapacity: true
    })
  );
});

test('PKCE S256, signed cursor binding, digest, and stage machine', () => {
  const verifier = 'a'.repeat(50);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  assert.equal(verifyPkceS256(verifier, challenge), true);
  assert.equal(verifyPkceS256('b'.repeat(50), challenge), false);

  const cursor = signCursor({ offset: 25, queryHash: 'qh1', memberId: 'm1', orgId: 'o1' }, 'secret');
  assert.equal(verifyCursor(cursor, { queryHash: 'qh1', memberId: 'm1', orgId: 'o1' }, 'secret'), 25);
  assert.throws(() => verifyCursor(cursor, { queryHash: 'qh1', memberId: 'm2', orgId: 'o1' }, 'secret'));
  assert.throws(() => verifyCursor(cursor, { queryHash: 'qh2', memberId: 'm1', orgId: 'o1' }, 'secret'));

  const d1 = computeDraftDigest({ orgId: 'o', dealId: 'd', purpose: 'first', sender: 's', channel: 'test', destination: 'x', body: 'hi', assets: [{ id: 'a1', version: 1 }] });
  const d2 = computeDraftDigest({ orgId: 'o', dealId: 'd', purpose: 'first', sender: 's', channel: 'test', destination: 'x', body: 'hi', assets: [{ id: 'a1', version: 2 }] });
  assert.notEqual(d1, d2);

  assert.equal(computePayloadFingerprint({ b: 2, a: 1 }), computePayloadFingerprint({ a: 1, b: 2 }));

  assertStageTransition('discovered', 'researched');
  assertStageTransition('won', 'handed_over');
  assert.throws(() => assertStageTransition('suppressed', 'engaged'));
  assert.throws(() => assertStageTransition('handed_over', 'contacted'));
});
