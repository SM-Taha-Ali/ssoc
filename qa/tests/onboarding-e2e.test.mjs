import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createTestHarness } from './harness.mjs';

test('Fresh-org E2E onboarding, config proposal review, international campaign, simulation run, and resume', async () => {
  const h = await createTestHarness();
  try {
    // 1. Register fresh owner + verify + create empty workspace in simulation mode
    const owner = await h.registerAndLogin({
      email: 'fresh-owner@example.test',
      name: 'Fresh Owner',
      password: 'Password1234!'
    });
    const ws = await h.api('/v2/workspaces', {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: { name: 'Northstar Ops', timezone: 'UTC', simulationMode: true, permittedChannels: ['test', 'manual'] }
    });
    assert.equal(ws.status, 201, ws.text);
    const orgId = ws.json.orgId;

    // Invite seller
    const inv = await h.api('/v2/workspaces/invitations', {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: { email: 'fresh-seller@example.test', role: 'seller' }
    });
    assert.equal(inv.status, 201, inv.text);
    const seller = await h.registerAndLogin({
      email: 'fresh-seller@example.test',
      name: 'Fresh Seller',
      password: 'Password1234!'
    });
    const acc = await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST',
      cookie: seller.cookie,
      csrf: seller.csrf,
      body: { inviteToken: inv.json.inviteToken }
    });
    assert.equal(acc.status, 200, acc.text);

    // 2. Connect assistant via OAuth PKCE S256
    const oauth = await h.authorizeOAuthClient({
      cookie: owner.cookie,
      csrf: owner.csrf,
      scopes: ['read', 'work', 'research', 'dispatch', 'finance', 'team'],
      clientName: 'E2E Assistant'
    });
    const accessToken = oauth.tokens.access_token;

    // 3. Detect incomplete org configuration through ssoc_context
    const ctx1 = await h.mcpTool(accessToken, 'ssoc_context', {});
    assert.equal(ctx1.isError, false, ctx1.text);
    const onboarding1 = ctx1.data.onboarding;
    assert.equal(onboarding1.complete, false);
    assert.equal(onboarding1.status, 'in_progress'); // agent connected
    assert.ok(onboarding1.missing.includes('identity_and_positioning'));
    assert.ok(onboarding1.missing.includes('services_and_offers'));
    assert.ok(onboarding1.missing.includes('active_campaign'));
    assert.equal(onboarding1.steps.find((s) => s.id === 'connect_agent').done, true);
    assert.equal(onboarding1.steps.find((s) => s.id === 'org_profile').done, false);

    // 4. AI cannot disable simulation mode or alter permissions via ssoc_config_propose
    const badProp = await h.mcpTool(accessToken, 'ssoc_config_propose', {
      requestKey: randomUUID(),
      expectedVersion: 0,
      summary: 'Attempt bypass',
      rationale: 'Should be blocked',
      questions: [],
      sources: [],
      changes: { simulationMode: false }
    });
    assert.equal(badProp.isError, true);

    // 5. Propose valid organization strategy (must remain pending until owner approves)
    const prop = await h.mcpTool(accessToken, 'ssoc_config_propose', {
      requestKey: randomUUID(),
      expectedVersion: 0,
      summary: 'Establish Northstar Ops commercial profile',
      rationale: 'Based on stated capabilities and public agency market evidence.',
      questions: ['What is your minimum fixed-fee pilot floor in USD?'],
      sources: [{ url: 'https://northstar.example.test', title: 'Northstar Ops site', accessed: '2027-01-01T12:00:00Z' }],
      playbookVersion: 'daily-operations@1.1.0',
      changes: {
        website: 'https://northstar.example.test',
        positioning: 'We help B2B digital agencies automate CRM handoffs without full-time engineering hires.',
        services: [
          {
            name: 'CRM Handoff Pilot',
            description: 'Reviewed 10-hour intake-to-project automation pilot with synthetic acceptance test.',
            pricingGuidance: 'Fixed fee pending owner floor confirmation',
            typicalHours: 10,
            exclusions: 'No live migration without written sign-off'
          }
        ],
        allowedSectors: ['Digital agencies', 'B2B RevOps consultancies'],
        icps: ['15–80 person US/UK agencies handling recurring client onboarding'],
        allowedTerritories: ['United States', 'United Kingdom', 'Canada'],
        prohibitedIndustries: ['Gambling', 'Interest-only lending'],
        proofLibrary: ['Synthetic CRM handoff prototype (verified locally)'],
        dailyCapacityMinutes: 90
      }
    });
    assert.equal(prop.isError, false, prop.text);
    const propId = prop.data.id;

    // Org must NOT be mutated before owner approval
    const orgBefore = await h.storage.organizations.findOne({ _id: orgId });
    assert.equal(orgBefore.services, undefined);
    assert.equal(orgBefore.simulationMode, true);

    // 6. Seller cannot approve configuration proposal (403); Owner partially approves
    const denied = await h.api(`/v2/config-proposals/${propId}/decision`, {
      method: 'POST',
      cookie: seller.cookie,
      csrf: seller.csrf,
      body: { decision: 'approved', requestKey: randomUUID() }
    });
    assert.equal(denied.status, 403);

    const approved = await h.api(`/v2/config-proposals/${propId}/decision`, {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: {
        decision: 'approved',
        selectedKeys: ['website', 'positioning', 'services', 'allowedSectors', 'icps', 'allowedTerritories', 'prohibitedIndustries', 'proofLibrary'],
        requestKey: randomUUID()
      }
    });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.status, 'partially_approved');
    assert.ok(approved.json.appliedKeys.includes('services'));

    const orgAfter = await h.storage.organizations.findOne({ _id: orgId });
    assert.equal(orgAfter.services.length, 1);
    assert.deepEqual(orgAfter.allowedTerritories, ['United States', 'United Kingdom', 'Canada']);
    assert.equal(orgAfter.simulationMode, true);

    // 7. Generate international research study + propose campaign with full 10-point reasoning
    const study = await h.mcpTool(accessToken, 'ssoc_study', {
      requestKey: randomUUID(),
      expectedVersion: 0,
      campaign: 'cmp_discovery',
      question: 'Do US/UK 15-80 person digital agencies explicitly hire external automation teams for CRM handoffs?',
      date: '2027-01-01',
      queries: ['"CRM handoff" agency partner UK US'],
      sampling: '10 consecutive public agency briefs',
      results: [{ market: 'US/UK', channel: 'public_rfp', problem: 'CRM handoff delays', sample: 10, eligible: 3, unknown: 2, buyerSignals: 3, costMinutes: 40, recommendation: 'probe' }],
      sources: [{ source: 'https://research.example.test/us-uk-agencies', accessed: '2027-01-01T12:00:00Z', claim: '3/10 briefs invited external teams', kind: 'observed', limitation: 'Small directional sample' }],
      contrary: 'Several agencies prefer internal no-code Ops hires over external partners.',
      decision: 'test_small_pilot',
      revisit: '2027-01-31'
    });
    assert.equal(study.isError, false, JSON.stringify(study.error));

    const plan = await h.mcpTool(accessToken, 'ssoc_campaign_plan', {
      requestKey: randomUUID(),
      expectedVersion: 0,
      market: 'United States & United Kingdom',
      segment: '15–80 person B2B digital agencies',
      offer: 'CRM Handoff Pilot',
      route: 'manual',
      budgetMinutes: 60,
      stopRule: 'Pause after 15 verified contacts with 0 positive replies',
      study: study.data.id,
      reasoning: {
        whyMarket: 'Mature agency budgets and explicit RFP language for external workflow specialists.',
        whySegment: 'Mid-sized agencies feel handoff bottlenecks before hiring full-time RevOps.',
        buyingSignals: 'Public project briefs mentioning CRM-to-PM onboarding delays.',
        commercialOpportunity: 'Fixed-fee pilot converting to recurring automation retainers.',
        competitiveEnvironment: 'Crowded low-end freelancers; fewer reviewed test-first specialists.',
        recommendedOffer: 'CRM Handoff Pilot',
        acquisitionChannels: ['manual', 'email'],
        risksAndAssumptions: 'Small initial sample (10 briefs); validate reply quality before scaling.',
        sources: ['https://research.example.test/us-uk-agencies'],
        evaluationCriteria: 'At least 2 qualified conversations per 15 verified contacts.'
      }
    });
    assert.equal(plan.isError, false, plan.text);

    // Owner activates campaign plan
    const act = await h.api(`/v2/campaign-plans/${plan.data.id}/decision`, {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: { decision: 'activated', requestKey: randomUUID() }
    });
    assert.equal(act.status, 200, act.text);
    const campaignId = act.json.campaignId;
    assert.ok(campaignId);

    // ssoc_context now reports onboarding complete!
    const ctx2 = await h.mcpTool(accessToken, 'ssoc_context', {});
    assert.equal(ctx2.isError, false);
    assert.equal(ctx2.data.onboarding.complete, true);
    assert.equal(ctx2.data.onboarding.status, 'ready');

    // 8. Start daily run, capture & semantically qualify a synthetic US/UK opportunity
    const runStart = await h.mcpTool(accessToken, 'ssoc_run', {
      requestKey: randomUUID(),
      expectedVersion: 0,
      day: '2027-01-01',
      mode: 'start',
      step: 'discovery',
      refs: [],
      notes: 'Starting fresh-org simulation run.'
    });
    assert.equal(runStart.isError, false, runStart.text);
    const runId = runStart.data.id;

    const cap = await h.mcpTool(accessToken, 'ssoc_capture', {
      requestKey: randomUUID(),
      expectedVersion: 0,
      campaign: campaignId,
      company: 'Harbor Digital UK',
      domain: 'harbordigital.example.invalid',
      source: 'https://harbordigital.example.invalid/rfp',
      sourceKey: 'rfp-uk-001',
      title: 'External partner for HubSpot-to-ClickUp onboarding pilot',
      buyerType: 'buyer',
      contact: { name: 'Claire Reid', role: 'Ops Director', source: 'https://harbordigital.example.invalid/rfp' },
      observed: '2027-01-01T10:00:00Z'
    });
    assert.equal(cap.isError, false, JSON.stringify(cap.error));
    const dealId = cap.data.deal.id;

    const resObs = await h.mcpTool(accessToken, 'ssoc_research', {
      requestKey: randomUUID(),
      expectedVersion: cap.data.deal.version,
      dealId,
      facts: [{ source: 'https://harbordigital.example.invalid/rfp', accessed: '2027-01-01T10:05:00Z', claim: 'Explicitly invites remote external team for 10h pilot.', kind: 'observed', limitation: 'Synthetic test fixture' }],
      counter: 'May have an incumbent freelancer for maintenance.',
      hypothesis: 'Manual project kickoff delays client onboarding.',
      question: 'Would a reviewed synthetic pilot satisfy your security requirements?',
      contacts: [{ name: 'Claire Reid', role: 'Ops Director', source: 'https://harbordigital.example.invalid/rfp' }]
    });
    assert.equal(resObs.isError, false, JSON.stringify(resObs.error));

    const qual = await h.mcpTool(accessToken, 'ssoc_qualify', {
      requestKey: randomUUID(),
      expectedVersion: resObs.data.version,
      dealId,
      engagement: 'agency',
      eligibility: 'yes',
      geography: 'yes',
      intent: 'explicit',
      ethics: 'pass',
      hours: 10,
      route: 'manual',
      transaction: 'Harbor Digital UK pays Northstar Ops for a fixed 10h CRM-to-ClickUp pilot.',
      alternative: 'Could assign internally if RevOps engineer becomes available.',
      reversal: 'If internal policy bans external automation partners.',
      evidenceIds: resObs.data.evidenceIds,
      decision: 'qualify',
      reason: 'Explicit external pilot invitation within capacity and geography.'
    });
    assert.equal(qual.isError, false, JSON.stringify(qual.error));
    assert.equal(qual.data.result, 'qualified');

    // Bind a verified synthetic sender for simulation-mode drafting
    const snd = await h.api('/v2/workspaces/senders', {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: { channel: 'test', address: 'sim@northstar.example.invalid', label: 'Sim Sender', verified: true }
    });
    assert.equal(snd.status, 201, snd.text);

    // 9. Prepare outreach draft in simulation mode & verify review approval flow
    const draft = await h.mcpTool(accessToken, 'ssoc_draft', {
      requestKey: randomUUID(),
      expectedVersion: qual.data.version,
      dealId,
      purpose: 'first',
      sender: snd.json.id ?? snd.json.senderId,
      channel: 'test',
      destination: 'ops@harbordigital.example.invalid',
      subject: 'Synthetic test: CRM handoff pilot',
      body: 'Hi Claire — we reviewed your brief and prepared a synthetic walkthrough idea.',
      assets: []
    });
    assert.equal(draft.isError, false, JSON.stringify(draft.error));

    const revBefore = await h.mcpTool(accessToken, 'ssoc_review', { draftId: draft.data.id });
    assert.equal(revBefore.data.state, 'pending');

    const approveDraft = await h.api(`/v2/reviews/${draft.data.id}/decision`, {
      method: 'POST',
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: { decision: 'approve', revision: revBefore.data.version, digest: revBefore.data.digest, requestKey: randomUUID() }
    });
    assert.equal(approveDraft.status, 200, approveDraft.text);

    // 10. Persist checkpoint and resume from a fresh session
    const chk = await h.mcpTool(accessToken, 'ssoc_run', {
      requestKey: randomUUID(),
      expectedVersion: runStart.data.version,
      runId,
      day: '2027-01-01',
      mode: 'checkpoint',
      step: 'draft_ready',
      refs: [{ id: dealId, version: draft.data.version }],
      notes: 'Draft prepared and approved in simulation mode.'
    });
    assert.equal(chk.isError, false, chk.text);

    const resumed = await h.mcpTool(accessToken, 'ssoc_run', {
      requestKey: randomUUID(),
      expectedVersion: chk.data.version,
      runId,
      day: '2027-01-01',
      mode: 'resume',
      step: 'briefing',
      refs: [{ id: dealId, version: draft.data.version }],
      notes: 'Resumed from fresh session.'
    });
    assert.equal(resumed.isError, false, resumed.text);
    assert.equal(resumed.data.id, runId);
  } finally {
    await h.close();
  }
});
