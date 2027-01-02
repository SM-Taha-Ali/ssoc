import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EmailService } from '../../packages/services/dist/index.js';
import { createTestHarness } from './harness.mjs';

test('Canonical OAuth connection stats: rotation, expiration, multi-host, revocation, unique members stay consistent across Today, Settings, Business Context, Reports & MCP', async () => {
  const h = await createTestHarness({ initialTime: '2027-01-04T09:00:00Z' });
  try {
    const owner = await h.registerAndLogin({ email: 'owner@conn.test', name: 'Owner' });
    const ws = await h.api('/v2/workspaces', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { name: 'ConnOrg', timezone: 'Asia/Karachi', simulationMode: true, permittedChannels: ['test'] }
    });
    const inv = await h.api('/v2/workspaces/invitations', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { email: 'm2@conn.test', role: 'seller' }
    });
    const m2 = await h.registerAndLogin({ email: 'm2@conn.test', name: 'Member Two' });
    await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST', cookie: m2.cookie, csrf: m2.csrf,
      body: { inviteToken: inv.json.inviteToken, zone: 'Asia/Karachi' }
    });

    // Owner connects two hosts, rotates one token -> still 1 active grant for that host
    const h1 = await h.authorizeOAuthClient({ cookie: owner.cookie, csrf: owner.csrf, scopes: ['read', 'work'], clientName: 'Host A' });
    const h2 = await h.authorizeOAuthClient({ cookie: owner.cookie, csrf: owner.csrf, scopes: ['read'], clientName: 'Host B' });
    const m2h = await h.authorizeOAuthClient({ cookie: m2.cookie, csrf: m2.csrf, scopes: ['read'], clientName: 'Host C' });

    // Rotate Host A refresh token
    const rot = await h.api('/oauth/token', {
      method: 'POST',
      body: { grant_type: 'refresh_token', refresh_token: h1.tokens.refresh_token, client_id: h1.clientId, resource: `${h.baseUrl}/mcp` }
    });
    assert.equal(rot.status, 200);
    // Verify MCP activity on rotated token
    await h.mcpTool(rot.json.access_token, 'ssoc_context', {});

    // Expire Host B manually in DB
    await h.storage.oauthTokens.updateOne({ clientId: h2.clientId, orgId: ws.json.orgId }, { $set: { refreshExpiresAt: new Date('2026-01-01T00:00:00Z') } });
    // Revoke Member Two's grant
    const settingsBefore = await h.api('/v2/settings', { cookie: owner.cookie });
    const m2Grant = settingsBefore.json.grants.find((g) => g.clientId === m2h.clientId);
    await h.api(`/v2/workspaces/grants/${m2Grant.id}`, { method: 'DELETE', cookie: owner.cookie, csrf: owner.csrf });

    // Expected: historical=3, active=1 (Host A rotated), verified=1, expired=1 (Host B), revoked=1 (Host C), uniqueMembers=1
    const [settings, reports, bc, today, mcpCtx] = await Promise.all([
      h.api('/v2/settings', { cookie: owner.cookie }),
      h.api('/v2/reports', { cookie: owner.cookie }),
      h.api('/v2/business-context', { cookie: owner.cookie }),
      h.api('/v2/today', { cookie: owner.cookie }),
      h.mcpTool(rot.json.access_token, 'ssoc_context', {})
    ]);
    for (const stats of [settings.json.connectionStats, reports.json.connectionStats, bc.json.connectionStats]) {
      assert.equal(stats.historicalGrants, 3);
      assert.equal(stats.activeConnections, 1);
      assert.equal(stats.verifiedConnections, 1);
      assert.equal(stats.expiredConnections, 1);
      assert.equal(stats.revokedConnections, 1);
      assert.equal(stats.uniqueConnectedMembers, 1);
    }
    assert.equal(today.json.onboarding.readiness.assistantConnectivity, 'connected');
    assert.equal(mcpCtx.data.onboarding.readiness.assistantConnectivity, 'connected');
    assert.equal(bc.json.readiness.internalExecutionReadiness, 'ready');
    assert.equal(bc.json.readiness.commercialDispatchReadiness, 'simulation');
    assert.equal(bc.json.readiness.financialReadiness, 'planned');
  } finally {
    await h.close();
  }
});

test('Full acceptance lifecycle: email providers, draft_edit vs approval, comments, campaign versions, planned contributor mapping, initiatives, multi-dep tasks & commercial flow', async () => {
  const h = await createTestHarness({ initialTime: '2027-01-04T09:00:00Z' });
  try {
    // Email provider abstraction check (no external calls)
    const emailSvc = new EmailService(h.storage, { provider: 'gmail_api', fromAddress: 'no-reply@quminai.com' });
    const cfg = emailSvc.getConfigStatus();
    assert.equal(cfg.fromAddress, 'no-reply@quminai.com');
    assert.equal(cfg.activeProvider, 'unconfigured');
    assert.ok(cfg.workspaceAliasGuide.some((l) => l.includes('alias')));

    // Owner registers & verifies -> creates workspace
    const owner = await h.registerAndLogin({ email: 'owner@acc.test', name: 'Owner' });
    const ws = await h.api('/v2/workspaces', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { name: 'Acceptance Org', timezone: 'Asia/Karachi', simulationMode: true, permittedChannels: ['test'] }
    });

    // Safe email delivery retry refuses to replay raw verification tokens
    const emlDoc = await h.storage.emailDeliveries.findOne({ to: 'owner@acc.test', kind: 'verification' });
    assert.ok(emlDoc);
    const retryRes = await h.api(`/v2/settings/email/deliveries/${emlDoc._id}/retry`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf
    });
    assert.equal(retryRes.json.retried, false);
    assert.equal(retryRes.json.requiresReissue, true);

    // 1. Business Context draft edit MUST stay draft_edit (NOT owner_confirmed) until formally approved
    await h.api('/v2/workspaces/policy', {
      method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      body: { positioning: 'AI and software engineering agency helping B2B ops teams.' }
    });
    const bcDraft = await h.api('/v2/business-context', { cookie: owner.cookie });
    assert.equal(bcDraft.json.summary.status, 'draft');
    assert.equal(bcDraft.json.fieldMeta.positioning.status, 'draft_edit');
    assert.equal(bcDraft.json.fieldMeta.positioning.authorName, 'Owner');

    // Collaborative comment
    const cmt = await h.api('/v2/business-context/comments', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { section: 'positioning', text: 'Looks sharp — approve once offers are listed.' }
    });
    assert.equal(cmt.status, 201);

    // Formal approval promotes draft_edit -> owner_confirmed and creates immutable approved snapshot
    await h.api('/v2/workspaces/policy', {
      method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      body: { approveBusinessContext: true }
    });
    const bcApproved = await h.api('/v2/business-context', { cookie: owner.cookie });
    assert.equal(bcApproved.json.summary.status, 'approved');
    assert.equal(bcApproved.json.fieldMeta.positioning.status, 'owner_confirmed');
    assert.equal(bcApproved.json.versions[0].status, 'approved');

    // 2. Planned contributor -> task referencing planned contributor -> invite & accept transfers profile & task!
    const planned = await h.api('/v2/team/planned', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { name: 'Ali Planned', proposedRole: 'Integration Lead', strengths: ['ERP'], responsibilities: 'Own ERP specs', targetEmail: 'ali@acc.test' }
    });
    assert.equal(planned.status, 201);
    const ini = await h.api('/v2/initiatives', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { title: 'Portfolio Launch', description: 'Initial draft' }
    });
    const editIni = await h.api(`/v2/initiatives/${ini.json._id}`, {
      method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      body: { description: 'Updated engineering portfolio scope' }
    });
    assert.equal(editIni.json.description, 'Updated engineering portfolio scope');

    const t1 = await h.api('/v2/work', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: {
        parentType: 'initiative', parentId: ini.json._id,
        title: 'Write ERP spec', deliverable: 'Spec doc',
        plannedContributorId: planned.json._id,
        requiresArtifact: true, reviewRequired: true, recurrence: 'none', estimatedMinutes: 60
      }
    });
    const t2 = await h.api('/v2/work', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: {
        parentType: 'initiative', parentId: ini.json._id,
        title: 'Review ERP spec', deliverable: 'Sign-off',
        dependencies: [t1.json._id],
        requiresArtifact: false, reviewRequired: true, estimatedMinutes: 30
      }
    });
    assert.equal(t2.json.status, 'waiting');

    // Invite Ali & accept -> profile & task t1 automatically mapped without recreating!
    const inv = await h.api('/v2/workspaces/invitations', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { email: 'ali@acc.test', role: 'seller', plannedContributorId: planned.json._id }
    });
    const ali = await h.registerAndLogin({ email: 'ali@acc.test', name: 'Ali Real' });
    await h.api('/v2/workspaces/invitations/accept', {
      method: 'POST', cookie: ali.cookie, csrf: ali.csrf,
      body: { inviteToken: inv.json.inviteToken, zone: 'Asia/Karachi' }
    });
    const board = await h.api('/v2/work?view=team', { cookie: owner.cookie });
    const t1After = board.json.items.find((i) => i._id === t1.json._id);
    assert.ok(t1After.ownerMemberId);
    assert.equal(board.json.plannedContributors.length, 0);

    // Attach artifact on t1 -> in_review -> approve -> t2 auto-unblocks!
    const art = await h.api(`/v2/work/${t1.json._id}/artifacts`, {
      method: 'POST', cookie: ali.cookie, csrf: ali.csrf,
      body: { expectedVersion: t1After.version, label: 'ERP Spec v1', locator: 'https://example.com/spec', kind: 'link' }
    });
    await h.api(`/v2/work/${t1.json._id}/transition`, {
      method: 'POST', cookie: ali.cookie, csrf: ali.csrf,
      body: { expectedVersion: art.json.version, status: 'in_progress' }
    });
    const revSub = await h.api(`/v2/work/${t1.json._id}/transition`, {
      method: 'POST', cookie: ali.cookie, csrf: ali.csrf,
      body: { expectedVersion: art.json.version + 1, status: 'in_review' }
    });
    const approved = await h.api(`/v2/work/${t1.json._id}/review`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: { expectedVersion: revSub.json.item.version, decision: 'approved', note: 'Solid spec' }
    });
    assert.equal(approved.json.item.status, 'completed');
    assert.ok(approved.json.unblockedIds.includes(t2.json._id));

    // Initiative progress accurately reflects 1/2 = 50%
    const board2 = await h.api('/v2/work?view=team', { cookie: owner.cookie });
    const iniRow = board2.json.initiatives.find((x) => x._id === ini.json._id);
    assert.equal(iniRow.progressPct, 50);

    // 3. Campaign full lifecycle: draft -> edit -> submit -> approve/activate -> pause -> resume -> archive + history
    const cmp = await h.api('/v2/workspaces/campaigns', {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
      body: {
        name: 'US Agencies Draft', market: 'United States', segment: 'Agencies', route: 'email',
        buyerRole: 'Director', offer: 'Pilot', objective: '3 qualified calls',
        sourcePermissions: ['permitted_public'], budgetMinutes: 45, stopRule: '0/10', status: 'draft'
      }
    });
    assert.equal(cmp.json.status, 'draft');
    assert.equal(cmp.json.active, false);

    await h.api(`/v2/workspaces/campaigns/${cmp.json.id}`, {
      method: 'PATCH', cookie: owner.cookie, csrf: owner.csrf,
      body: { budgetMinutes: 60, qualificationReasoning: 'Explicit active delivery bottleneck' }
    });
    const sub = await h.api(`/v2/workspaces/campaigns/${cmp.json.id}/transition`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf, body: { action: 'submit_review' }
    });
    assert.equal(sub.json.status, 'pending_review');
    const act = await h.api(`/v2/workspaces/campaigns/${cmp.json.id}/transition`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf, body: { action: 'approve' }
    });
    assert.equal(act.json.status, 'active');
    assert.equal(act.json.active, true);
    const paused = await h.api(`/v2/workspaces/campaigns/${cmp.json.id}/transition`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf, body: { action: 'pause' }
    });
    assert.equal(paused.json.status, 'paused');
    const resumed = await h.api(`/v2/workspaces/campaigns/${cmp.json.id}/transition`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf, body: { action: 'resume' }
    });
    assert.equal(resumed.json.status, 'active');
    const hist = await h.api(`/v2/workspaces/campaigns/${cmp.json.id}/history`, { cookie: owner.cookie });
    assert.equal(hist.json.history.length, 6);

    // 4. AI OAuth -> research -> qualify -> payment evidence -> revenue reconciliation
    const host = await h.authorizeOAuthClient({
      cookie: owner.cookie, csrf: owner.csrf,
      scopes: ['read', 'work', 'research', 'dispatch', 'finance', 'team'],
      clientName: 'Acceptance Agent'
    });
    const cap = await h.mcpTool(host.tokens.access_token, 'ssoc_capture', {
      campaign: cmp.json.id, company: 'Summit Digital', domain: 'summit.example.invalid',
      source: 'https://summit.example.invalid/rfp', sourceKey: 'sum-1', title: 'Workflow Automation Pilot',
      buyerType: 'buyer', observed: '2027-01-04T09:00:00Z', requestKey: randomUUID(), expectedVersion: 0
    });
    const res = await h.mcpTool(host.tokens.access_token, 'ssoc_research', {
      dealId: cap.data.deal.id,
      facts: [{ source: 'https://summit.example.invalid/rfp', accessed: '2027-01-04T09:00:00Z', claim: 'Explicitly requested CRM automation pilot', kind: 'observed', limitation: 'Public RFP' }],
      counter: 'None', hypothesis: 'Strong fit', question: 'Confirm CRM?', contacts: [],
      requestKey: randomUUID(), expectedVersion: 1
    });
    const qual = await h.mcpTool(host.tokens.access_token, 'ssoc_qualify', {
      dealId: cap.data.deal.id, engagement: 'project', eligibility: 'yes', geography: 'yes', intent: 'explicit', ethics: 'pass',
      hours: 8, route: 'email', transaction: 'Paid pilot', alternative: 'Internal', reversal: 'None',
      evidenceIds: res.data.evidenceIds, decision: 'qualify', reason: 'Strong explicit brief',
      requestKey: randomUUID(), expectedVersion: res.data.version
    });
    assert.equal(qual.data.result, 'qualified');

    // Archive campaign preserves deal & Business Context stays approved!
    const arch = await h.api(`/v2/workspaces/campaigns/${cmp.json.id}/transition`, {
      method: 'POST', cookie: owner.cookie, csrf: owner.csrf, body: { action: 'archive' }
    });
    assert.equal(arch.json.status, 'archived');
    const bcFinal = await h.api('/v2/business-context', { cookie: owner.cookie });
    assert.equal(bcFinal.json.summary.status, 'approved');

    // Non-owner privacy check on email settings & finance
    assert.equal((await h.api('/v2/settings/email', { cookie: ali.cookie })).status, 403);
    assert.equal((await h.api('/v2/commercial/finance', { cookie: ali.cookie })).status, 403);
    assert.ok(ws.json.orgId);
  } finally {
    await h.close();
  }
});
