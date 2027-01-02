import test from 'node:test';
import assert from 'node:assert/strict';
import { formatInvoiceLegalDisplay } from '../../packages/services/dist/index.js';
import { createTestHarness } from './harness.mjs';

test('Commercial operations & security: prod token suppression, sender spoofing block, legal identity guard, effective-dated tax, invoice math, refunds, PDF, expenses, RBAC', async () => {
  const h = await createTestHarness({ initialTime: '2027-01-04T09:00:00Z' });
  const prevNodeEnv = process.env.NODE_ENV;
  const prevResendKey = process.env.RESEND_API_KEY;
  try {
    // 1. Setup owner + seller in dev mode first
    const owner = await h.registerAndLogin({ email: 'owner@comm.test', name: 'Owner' });
    const ws = await h.api('/v2/workspaces', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { name: 'QuminAI Private Limited', timezone: 'Asia/Karachi', simulationMode: true, permittedChannels: ['test'] }
    });
    assert.equal(ws.status, 201);
    const inv = await h.api('/v2/workspaces/invitations', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { email: 'seller@comm.test', role: 'seller' }
    });
    const seller = await h.registerAndLogin({ email: 'seller@comm.test', name: 'Seller' });
    await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST', cookie: seller.cookie, csrf: seller.csrf,
      body: { inviteToken: inv.json.inviteToken, zone: 'Asia/Karachi' }
    });

    // 2. Production-mode auth token suppression + email delivery audit + sender spoofing block
    delete process.env.RESEND_API_KEY;
    process.env.NODE_ENV = 'production';

    const prodReg = await h.api('/v2/auth/register', {
      method: 'POST',
      body: { email: 'produser@comm.test', name: 'Prod User', password: 'StrongPassword123!' }
    });
    assert.equal(prodReg.status, 201);
    assert.equal(prodReg.json.verifyToken, undefined);
    assert.equal(prodReg.json.verifyUrl, undefined);

    const prodReissue = await h.api('/v2/auth/resend-verify', {
      method: 'POST',
      body: { email: 'produser@comm.test', password: 'StrongPassword123!' }
    });
    assert.equal(prodReissue.status, 200);
    assert.equal(prodReissue.json.verifyToken, undefined);
    assert.equal(prodReissue.json.verifyUrl, undefined);

    const prodReset = await h.api('/v2/auth/recover', {
      method: 'POST',
      body: { email: 'produser@comm.test' }
    });
    assert.equal(prodReset.status, 200);
    assert.equal(prodReset.json.resetToken, undefined);

    const deliveries = await h.storage.emailDeliveries.find({ to: 'produser@comm.test' }).toArray();
    assert.ok(deliveries.length >= 3);
    assert.ok(deliveries.every((d) => d.status === 'unconfigured'));

    // Sender spoofing blocked in production
    const spoofSender = await h.api('/v2/workspaces/senders', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { channel: 'email', address: 'spoof@quminai.com', label: 'Spoof', verified: true }
    });
    assert.equal(spoofSender.status, 201);
    assert.equal(spoofSender.json.verified, false);

    // Restore NODE_ENV for remaining assertions
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;

    // 3. Non-owner RBAC: 403 on all legal & commercial finance endpoints
    const rbacChecks = [
      h.api('/v2/workspaces/legal-identity', { method: 'PATCH', cookie: seller.cookie, csrf: seller.csrf, body: { commercialBrand: 'Hack' } }),
      h.api('/v2/commercial/finance', { cookie: seller.cookie }),
      h.api('/v2/commercial/tax-rates', { method: 'POST', cookie: seller.cookie, csrf: seller.csrf, body: { name: 'T', basisPoints: 100, jurisdiction: 'US', effectiveFrom: '2027-01-01' } }),
      h.api('/v2/commercial/invoices', { method: 'POST', cookie: seller.cookie, csrf: seller.csrf, body: { customerName: 'X', currency: 'USD', lineItems: [{ description: 'A', quantity: 1, unitAmountMinor: 1000 }], dueDate: '2027-01-20', paymentProvider: 'payoneer_manual', paymentInstructions: 'Inst' } }),
      h.api('/v2/commercial/expenses', { method: 'POST', cookie: seller.cookie, csrf: seller.csrf, body: { category: 'ops', description: 'X', amount: { minor: 100, currency: 'USD' }, incurredAt: '2027-01-04' } })
    ];
    for (const res of await Promise.all(rbacChecks)) {
      assert.equal(res.status, 403);
    }

    // 4. Legal identity suffix guard: planned status must NOT display Private Limited / LLC / Inc.
    const plannedLegal = await h.api('/v2/workspaces/legal-identity', {
      method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      body: { commercialBrand: 'QuminAI Private Limited', legalStatus: 'planned', financialStatus: 'planned', defaultCurrency: 'USD', supportedCurrencies: ['USD', 'PKR'] }
    });
    assert.equal(plannedLegal.status, 200);
    const orgDocPlanned = await h.storage.organizations.findOne({ _id: ws.json.orgId });
    const displayPlanned = formatInvoiceLegalDisplay(orgDocPlanned);
    assert.equal(displayPlanned.displayName, 'QuminAI');
    assert.match(displayPlanned.legalNote, /not yet a verified registered entity/i);

    // Reject marking verified without registeredLegalName
    const badVerify = await h.api('/v2/workspaces/legal-identity', {
      method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      body: { legalStatus: 'verified' }
    });
    assert.equal(badVerify.status, 400);

    // 5. Effective-dated tax rates (never hardcoded)
    const futureTax = await h.api('/v2/commercial/tax-rates', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { name: 'Future VAT', basisPoints: 500, jurisdiction: 'UK', effectiveFrom: '2028-01-01' }
    });
    assert.equal(futureTax.status, 201);
    const rejectedFutureTaxInv = await h.api('/v2/commercial/invoices', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: {
        customerName: 'Acme Corp', currency: 'USD',
        lineItems: [{ description: 'Pilot', quantity: 1, unitAmountMinor: 100000 }],
        taxRateId: futureTax.json._id, dueDate: '2027-01-18',
        paymentProvider: 'payoneer_manual', paymentInstructions: 'Payoneer link'
      }
    });
    assert.equal(rejectedFutureTaxInv.status, 400);

    const activeTax = await h.api('/v2/commercial/tax-rates', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { name: 'Custom Export Tax', basisPoints: 175, jurisdiction: 'PK', effectiveFrom: '2027-01-01', effectiveTo: '2027-12-31' }
    });
    assert.equal(activeTax.status, 201);

    // 6. Invoice create -> approve -> issue -> partial payment -> overpayment rejected -> paid -> refund -> PDF
    const invRes = await h.api('/v2/commercial/invoices', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: {
        customerName: 'Northstar Agency',
        currency: 'USD',
        lineItems: [
          { description: 'AI Workflow Audit', quantity: 2, unitAmountMinor: 50000 }, // 100000
          { description: 'Automation Setup', quantity: 1, unitAmountMinor: 100000 } // 100000
        ],
        taxRateId: activeTax.json._id, // 1.75% of 200000 = 3500
        dueDate: '2027-01-01', // past due once issued
        paymentProvider: 'payoneer_manual',
        paymentInstructions: 'Use approved Payoneer receiving details.',
        paymentUrl: 'https://payoneer.com/example-approved-link'
      }
    });
    assert.equal(invRes.status, 201);
    const invId = invRes.json._id;
    assert.equal(invRes.json.subtotalMinor, 200000);
    assert.equal(invRes.json.taxMinor, 3500);
    assert.equal(invRes.json.totalMinor, 203500);
    assert.equal(invRes.json.balanceMinor, 203500);
    assert.equal(invRes.json.legalSnapshot.displayName, 'QuminAI');

    // Cannot pay draft
    const payDraft = await h.api(`/v2/commercial/invoices/${invId}/payments`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { provider: 'payoneer_manual', reference: 'REF-0', grossMinor: 10000 }
    });
    assert.equal(payDraft.status, 409);

    // Approve -> Issue
    const appRes = await h.api(`/v2/commercial/invoices/${invId}/approve`, { method: 'POST', cookie: owner.cookie, csrf: owner.csrf });
    assert.equal(appRes.status, 200);
    assert.equal(appRes.json.status, 'approved');
    const issRes = await h.api(`/v2/commercial/invoices/${invId}/issue`, { method: 'POST', cookie: owner.cookie, csrf: owner.csrf });
    assert.equal(issRes.status, 200);
    assert.equal(issRes.json.status, 'issued');

    // Partial payment: gross 100000, fee 3000, withholding 500 -> net 96500
    const p1 = await h.api(`/v2/commercial/invoices/${invId}/payments`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { provider: 'payoneer_manual', reference: 'PAY-1', grossMinor: 100000, processingFeeMinor: 3000, withholdingMinor: 500, evidenceRef: 'bank-stmt-1' }
    });
    assert.equal(p1.status, 200);
    assert.equal(p1.json.status, 'partially_paid');
    assert.equal(p1.json.paidMinor, 100000);
    assert.equal(p1.json.processingFeeMinor, 3000);
    assert.equal(p1.json.withholdingMinor, 500);
    assert.equal(p1.json.netReceivedMinor, 96500);
    assert.equal(p1.json.balanceMinor, 103500);

    // Overpayment rejected
    const over = await h.api(`/v2/commercial/invoices/${invId}/payments`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { provider: 'payoneer_manual', reference: 'PAY-OVER', grossMinor: 103501 }
    });
    assert.equal(over.status, 400);
    assert.equal(over.json.code, 'MONEY_MISMATCH');

    // Final payment -> paid
    const p2 = await h.api(`/v2/commercial/invoices/${invId}/payments`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { provider: 'bank_swift', reference: 'SWIFT-2', grossMinor: 103500, processingFeeMinor: 1500, withholdingMinor: 0 }
    });
    assert.equal(p2.status, 200);
    assert.equal(p2.json.status, 'paid');
    assert.equal(p2.json.balanceMinor, 0);
    assert.equal(p2.json.netReceivedMinor, 198500);

    // Excessive refund rejected
    const badRefund = await h.api(`/v2/commercial/invoices/${invId}/payments`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { provider: 'bank_swift', reference: 'REF-BAD', grossMinor: 203501, kind: 'refund' }
    });
    assert.equal(badRefund.status, 400);

    // Partial refund -> partially_paid
    const ref1 = await h.api(`/v2/commercial/invoices/${invId}/payments`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { provider: 'bank_swift', reference: 'REF-1', grossMinor: 50000, kind: 'refund' }
    });
    assert.equal(ref1.status, 200);
    assert.equal(ref1.json.status, 'partially_paid');
    assert.equal(ref1.json.paidMinor, 153500);
    assert.equal(ref1.json.balanceMinor, 50000);
    assert.equal(ref1.json.netReceivedMinor, 148500);

    // PDF download returns valid %PDF-1.4 bytes without unverified legal suffix
    const pdfRes = await fetch(`${h.baseUrl}/v2/commercial/invoices/${invId}/pdf`, {
      headers: { Cookie: owner.cookie }
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    const pdfStr = pdfBytes.toString('latin1');
    assert.ok(pdfStr.startsWith('%PDF-1.4'));
    assert.ok(pdfStr.includes(invRes.json.invoiceNumber));
    assert.ok(!pdfStr.includes('QuminAI Private Limited'));

    // 7. Expense + overdue flag in finance summary
    const exp = await h.api('/v2/commercial/expenses', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { category: 'tooling', description: 'Cloud hosting', amount: { minor: 2500, currency: 'USD' }, incurredAt: '2027-01-04' }
    });
    assert.equal(exp.status, 201);

    const fin = await h.api('/v2/commercial/finance', { cookie: owner.cookie });
    assert.equal(fin.status, 200);
    assert.equal(fin.json.invoices[0].overdue, true);
    assert.equal(fin.json.totals.netByCurrency[0].minor, 148500);
    assert.equal(fin.json.totals.outstandingByCurrency[0].minor, 50000);
    assert.equal(fin.json.totals.expensesByCurrency[0].minor, 2500);
    assert.equal(await h.api('/v2/commercial/invoices/' + invId + '/pdf', { cookie: seller.cookie }).then((r) => r.status), 403);
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevResendKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevResendKey;
    await h.close();
  }
});
