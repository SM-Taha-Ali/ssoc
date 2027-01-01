import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createTestHarness } from './harness.mjs';

test('Persistent Business Context: all 12 lifecycle, isolation, autonomy, and learning scenarios', async () => {
  const h = await createTestHarness();
  try {
    // --- ORG A: brand-new organization with no information ---
    const ownerA = await h.registerAndLogin({ email: 'bc-owner-a@example.test', name: 'Owner A', password: 'Password1234!' });
    const wsA = await h.api('/v2/workspaces', {
      method: 'POST', cookie: ownerA.cookie, csrf: ownerA.csrf,
      body: { name: 'Alpha Advisory', timezone: 'UTC', simulationMode: true, permittedChannels: ['test', 'manual'] }
    });
    assert.equal(wsA.status, 201);
    const orgA = wsA.json.orgId;

    const invA = await h.api('/v2/workspaces/invitations', {
      method: 'POST', cookie: ownerA.cookie, csrf: ownerA.csrf,
      body: { email: 'bc-seller-a@example.test', role: 'seller' }
    });
    const sellerA = await h.registerAndLogin({ email: 'bc-seller-a@example.test', name: 'Seller A', password: 'Password1234!' });
    await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST', cookie: sellerA.cookie, csrf: sellerA.csrf,
      body: { inviteToken: invA.json.inviteToken }
    });

    const host1 = await h.authorizeOAuthClient({
      cookie: ownerA.cookie, csrf: ownerA.csrf,
      scopes: ['read', 'work', 'research', 'dispatch', 'finance', 'team'],
      clientName: 'Host One'
    });
    const host2 = await h.authorizeOAuthClient({
      cookie: sellerA.cookie, csrf: sellerA.csrf,
      scopes: ['read', 'work'],
      clientName: 'Host Two'
    });

    // Scenario 1: brand-new org with no info
    const ctx0 = await h.mcpTool(host1.tokens.access_token, 'ssoc_context', {});
    assert.equal(ctx0.isError, false);
    assert.equal(ctx0.data.onboarding.complete, false);
    assert.equal(ctx0.data.onboarding.readiness.businessContext, 'not_started');
    assert.equal(ctx0.data.onboarding.readiness.campaignReadiness, 'missing');
    assert.equal(ctx0.data.businessContext.version, 0);
    assert.equal(ctx0.data.businessContext.hasDraft, false);

    // Scenario 2: organization with website but incomplete profile
    const wsUpd = await h.api('/v2/workspaces/policy', {
      method: 'PATCH', cookie: ownerA.cookie, csrf: ownerA.csrf,
      body: { website: 'https://alpha-advisory.example.test' }
    });
    assert.equal(wsUpd.status, 200);
    const ctxSite = await h.mcpTool(host1.tokens.access_token, 'ssoc_context', {});
    assert.equal(ctxSite.data.onboarding.complete, false);

    // Scenario 3: conversational onboarding interrupted (saved as draft) and resumed
    const draftSave = await h.mcpTool(host1.tokens.access_token, 'ssoc_config_propose', {
      requestKey: randomUUID(),
      expectedVersion: 0,
      mode: 'draft',
      summary: 'Partial interview notes',
      rationale: 'Owner paused before answering exclusions and proof.',
      questions: ['Any ethical or industry exclusions?'],
      sources: [],
      changes: {
        draftNotes: {
          answered: { focus: 'Supply-chain cost audits for mid-market manufacturers' },
          openQuestions: ['Any ethical or industry exclusions?']
        }
      }
    });
    assert.equal(draftSave.isError, false, JSON.stringify(draftSave.error));

    // Resume from fresh session / ssoc_business_context
    const resumedDraft = await h.mcpTool(host1.tokens.access_token, 'ssoc_business_context', { includeDraft: true });
    assert.equal(resumedDraft.isError, false);
    assert.equal(resumedDraft.data.status, 'draft');
    assert.equal(resumedDraft.data.readiness.businessContext, 'draft');
    assert.equal(resumedDraft.data.draftNotes.answered.focus, 'Supply-chain cost audits for mid-market manufacturers');

    // Scenario 10 & 11: explicitly no historical proof + explicitly no exclusions
    const prop = await h.mcpTool(host1.tokens.access_token, 'ssoc_config_propose', {
      requestKey: randomUUID(),
      expectedVersion: 0,
      mode: 'proposal',
      summary: 'Approve Alpha Advisory Business Context',
      rationale: 'Consolidated from interview and public site.',
      questions: [],
      sources: [{ url: 'https://alpha-advisory.example.test', title: 'Alpha site', accessed: '2027-01-01T12:00:00Z' }],
      changes: {
        executiveSummary: 'Supply-chain audit advisory helping mid-market manufacturers cut freight waste.',
        positioning: 'Independent audit team focused on measurable freight savings.',
        objectives: ['Book 4 paid diagnostic audits in Q1'],
        coreCapabilities: ['Freight invoice auditing', 'Carrier contract benchmarking'],
        services: [{ name: 'Freight Diagnostic', description: '2-week invoice & tariff audit with savings report' }],
        differentiation: 'Zero carrier commissions; fixed diagnostic fee.',
        icps: ['Mid-market manufacturers spending $500k+/yr on freight'],
        allowedTerritories: ['United Kingdom', 'Germany'],
        pricingNotes: 'Fixed diagnostic fee; custom implementation scope.',
        deliveryConstraints: 'Remote data review; max 2 active audits per month.',
        riskAppetite: 'conservative',
        salesPreferences: 'Concise diagnostic memos over cold pitches.',
        strategicPriorities: ['Build first verified diagnostic case study'],
        explicitlyNoExclusions: true,
        explicitlyNoProof: true,
        fieldMeta: {
          executiveSummary: { status: 'owner_confirmed' },
          positioning: { status: 'owner_confirmed' },
          allowedTerritories: { status: 'ai_recommended', note: 'Strong freight volume' }
        }
      }
    });
    assert.equal(prop.isError, false, JSON.stringify(prop.error));

    // Scenario 9: unauthorized seller cannot approve proposal OR edit policy (403)
    const sellerDenyProp = await h.api(`/v2/config-proposals/${prop.data.id}/decision`, {
      method: 'POST', cookie: sellerA.cookie, csrf: sellerA.csrf,
      body: { decision: 'approved', requestKey: randomUUID() }
    });
    assert.equal(sellerDenyProp.status, 403);
    const sellerDenyPatch = await h.api('/v2/workspaces/policy', {
      method: 'PATCH', cookie: sellerA.cookie, csrf: sellerA.csrf,
      body: { pricingNotes: 'Unauthorized override' }
    });
    assert.equal(sellerDenyPatch.status, 403);

    // Owner approves proposal
    const approve = await h.api(`/v2/config-proposals/${prop.data.id}/decision`, {
      method: 'POST', cookie: ownerA.cookie, csrf: ownerA.csrf,
      body: { decision: 'approved', requestKey: randomUUID() }
    });
    assert.equal(approve.status, 200, approve.text);
    const vApproved = approve.json.businessContextVersion;
    assert.ok(vApproved >= 1);

    // Scenario 4: approved organization with NO active campaign -> onboarding.complete === true!
    const ctxNoCamp = await h.mcpTool(host1.tokens.access_token, 'ssoc_context', {});
    assert.equal(ctxNoCamp.data.onboarding.complete, true);
    assert.equal(ctxNoCamp.data.onboarding.readiness.businessContext, 'approved');
    assert.equal(ctxNoCamp.data.onboarding.readiness.campaignReadiness, 'missing');
    assert.equal(ctxNoCamp.data.onboarding.readiness.prospectDiscovery, 'needs_campaign');
    assert.equal(ctxNoCamp.data.onboarding.readiness.dailyOperations, 'ready');

    // Scenario 10 & 11 check: neither exclusions nor proof flagged missing!
    const bcFull = await h.mcpTool(host1.tokens.access_token, 'ssoc_business_context', { includeLearnings: true });
    assert.equal(bcFull.data.missing.includes('ethical_and_industry_exclusions'), false);
    assert.equal(bcFull.data.missing.includes('credibility_and_proof'), false);
    assert.equal(bcFull.data.sections.exclusions.explicitlyNoExclusions, true);
    assert.equal(bcFull.data.sections.proof.explicitlyNoProof, true);
    assert.equal(bcFull.data.fieldMeta.allowedTerritories.status, 'ai_recommended');

    // Scenario 5: organization whose campaigns have ended -> stays approved, campaignReadiness === 'ended'
    const cmpRes = await h.api('/v2/workspaces/campaigns', {
      method: 'POST', cookie: ownerA.cookie, csrf: ownerA.csrf,
      body: {
        name: 'UK Freight Q1', market: 'United Kingdom', segment: 'Manufacturers',
        route: 'manual', buyerRole: 'Logistics Director', offer: 'Freight Diagnostic',
        sourcePermissions: ['permitted_public'], budgetMinutes: 60, stopRule: 'Pause after 10', active: false
      }
    });
    assert.equal(cmpRes.status, 201);
    const ctxEnded = await h.mcpTool(host1.tokens.access_token, 'ssoc_context', {});
    assert.equal(ctxEnded.data.onboarding.complete, true);
    assert.equal(ctxEnded.data.onboarding.readiness.businessContext, 'approved');
    assert.equal(ctxEnded.data.onboarding.readiness.campaignReadiness, 'ended');

    // Scenario 6 & 7: different AI host + returning member in fresh conversation sees identical approved context
    const bcHost2 = await h.mcpTool(host2.tokens.access_token, 'ssoc_business_context', { sections: ['identity', 'offers', 'exclusions'] });
    assert.equal(bcHost2.isError, false);
    assert.equal(bcHost2.data.version, vApproved);
    assert.equal(bcHost2.data.status, 'approved');
    assert.equal(bcHost2.data.sections.identity.positioning, 'Independent audit team focused on measurable freight savings.');
    assert.equal(bcHost2.data.sections.offers.services[0].name, 'Freight Diagnostic');

    // Scenario 8: owner updates Business Context -> version increments + history recorded
    const ownerUpd = await h.api('/v2/workspaces/policy', {
      method: 'PATCH', cookie: ownerA.cookie, csrf: ownerA.csrf,
      body: { pricingNotes: 'Updated floor: GBP 2,500 diagnostic.' }
    });
    assert.equal(ownerUpd.status, 200);
    assert.ok(ownerUpd.json.businessContextVersion > vApproved);

    const webCtx = await h.api('/v2/business-context', { cookie: ownerA.cookie });
    assert.equal(webCtx.status, 200);
    assert.ok(webCtx.json.versions.length >= 2);
    assert.equal(webCtx.json.organization.pricingNotes, 'Updated floor: GBP 2,500 diagnostic.');

    // Commercial learning stored separately from approved Business Context facts
    const lrn = await h.mcpTool(host1.tokens.access_token, 'ssoc_learning', {
      requestKey: randomUUID(),
      expectedVersion: 0,
      observation: 'Logistics Directors responded faster to tariff-error checklists.',
      impact: 'Test checklist opener in next campaign proposal.',
      recommendUpdate: true
    });
    assert.equal(lrn.isError, false);
    const bcWithLrn = await h.mcpTool(host1.tokens.access_token, 'ssoc_business_context', { includeLearnings: true });
    assert.equal(bcWithLrn.data.learnings.length, 1);
    assert.equal(bcWithLrn.data.sections.pricing.pricingNotes, 'Updated floor: GBP 2,500 diagnostic.');

    // --- Scenario 12: second org with completely different services (strict isolation!) ---
    const ownerB = await h.registerAndLogin({ email: 'bc-owner-b@example.test', name: 'Owner B', password: 'Password1234!' });
    const wsB = await h.api('/v2/workspaces', {
      method: 'POST', cookie: ownerB.cookie, csrf: ownerB.csrf,
      body: { name: 'Beta Dental Labs', timezone: 'UTC', simulationMode: true, permittedChannels: ['test', 'manual'] }
    });
    assert.equal(wsB.status, 201);
    await h.api('/v2/workspaces/policy', {
      method: 'PATCH', cookie: ownerB.cookie, csrf: ownerB.csrf,
      body: {
        executiveSummary: 'Precision CAD/CAM dental crowns for private orthodontic clinics.',
        services: [{ name: 'Zirconia Crown Batch', description: '48-hour digital lab turnaround' }],
        allowedTerritories: ['Canada']
      }
    });
    const hostB = await h.authorizeOAuthClient({
      cookie: ownerB.cookie, csrf: ownerB.csrf,
      scopes: ['read', 'work'],
      clientName: 'Host B'
    });
    const bcB = await h.mcpTool(hostB.tokens.access_token, 'ssoc_business_context', { includeLearnings: true });
    assert.equal(bcB.data.sections.offers.services[0].name, 'Zirconia Crown Batch');
    assert.deepEqual(bcB.data.sections.geography.allowedTerritories, ['Canada']);
    assert.equal(bcB.data.learnings.length, 0); // ZERO leak from Org A!
    assert.notEqual(bcB.data.summary, bcFull.data.summary);

    // Org A still untouched
    const bcAcheck = await h.mcpTool(host1.tokens.access_token, 'ssoc_business_context', { sections: ['offers'] });
    assert.equal(bcAcheck.data.sections.offers.services[0].name, 'Freight Diagnostic');
  } finally {
    await h.close();
  }
});
