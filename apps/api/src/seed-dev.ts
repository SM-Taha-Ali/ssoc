import { Storage } from '@ssoc/storage';
import { SsocServices, newId } from '@ssoc/services';
import { randomUUID } from 'node:crypto';
import { formatDateInZone } from '@ssoc/domain';

if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to run synthetic dev seed in production!');
}

const MONGODB_URI = process.env.SSOC_MONGODB_URI ?? 'mongodb://127.0.0.1:27099/ssoc_v2_dev?replicaSet=rs0';
const BASE_URL = process.env.SSOC_BASE_URL ?? 'http://127.0.0.1:4100';

async function seed() {
  const storage = await Storage.connect(MONGODB_URI);
  await storage.ensureIndexes();
  const services = new SsocServices(storage, {
    baseUrl: BASE_URL,
    mcpResourceUrl: `${BASE_URL}/mcp`
  });

  // Skip if QuminAI dev workspace already exists
  const existing = await storage.organizations.findOne({ slug: 'quminai' });
  if (existing) {
    console.log('Dev seed already present (org:', existing._id, ')');
    await storage.close();
    return;
  }

  // Register & verify Taha (Owner)
  const tahaReg = await services.auth.register({
    email: 'taha@quminai.example',
    name: 'Taha Ali',
    password: 'DevPassword123!'
  });
  await services.auth.verifyEmail(tahaReg.verifyToken!);
  const tahaLogin = await services.auth.login({ email: 'taha@quminai.example', password: 'DevPassword123!' });
  const tahaSes = await services.auth.authenticateSession(tahaLogin.sessionToken);
  const ws = await services.auth.createWorkspace(tahaSes, {
    name: 'QuminAI',
    slug: 'quminai',
    domain: 'quminai.example',
    timezone: 'Asia/Karachi',
    simulationMode: true,
    permittedChannels: ['test', 'manual', 'email'],
    profile: 'Synthetic dev workspace: connects client inbox, CRM and delivery board with human exception review.'
  });
  const tahaAuthed = await services.auth.authenticateSession(tahaLogin.sessionToken);
  const sender = await services.auth.bindSender(tahaAuthed, {
    channel: 'test',
    address: 'taha@quminai.example',
    label: 'Taha (Synthetic Test)',
    verified: true
  });

  // Invite & onboard Hassan (Seller)
  const inv = await services.auth.createInvitation(tahaAuthed, {
    email: 'hassan@quminai.example',
    role: 'seller'
  });
  const hassanReg = await services.auth.register({
    email: 'hassan@quminai.example',
    name: 'Hassan Raza',
    password: 'DevPassword123!'
  });
  await services.auth.verifyEmail(hassanReg.verifyToken!);
  const hassanLogin = await services.auth.login({ email: 'hassan@quminai.example', password: 'DevPassword123!' });
  const hassanSes = await services.auth.authenticateSession(hassanLogin.sessionToken);
  await services.auth.acceptInvitation(hassanSes, inv.inviteToken!, 'Asia/Karachi');

  // Create approved campaign
  const cmp = await services.auth.createCampaign(tahaAuthed, {
    name: 'US + Canada · Agency Intake',
    market: 'US/CA',
    segment: 'Digital Agencies',
    route: 'Invited vendor intake',
    buyerRole: 'Operations Director',
    offer: 'Approval-controlled inbox-to-ClickUp pilot',
    sourcePermissions: ['permitted_public'],
    budgetMinutes: 45,
    stopRule: 'Pause if 0/10 admissible',
    active: true
  });

  const tahaPrincipal = {
    personId: tahaAuthed.personId,
    email: tahaAuthed.email,
    name: tahaAuthed.name,
    orgId: ws.orgId,
    memberId: ws.memberId,
    role: 'owner' as const,
    zone: 'Asia/Karachi',
    scopes: ['read', 'work', 'research', 'dispatch', 'finance', 'team'] as const,
    source: 'web' as const,
    dispatchEnabled: true
  };

  const now = new Date();
  const today = formatDateInZone(now, 'Asia/Karachi');
  const inTwoHours = new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString();
  const inThreeHours = new Date(now.getTime() + 3 * 60 * 60 * 1000).toISOString();

  // Start morning run and mark inbox synced
  await services.tools.call({ ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] }, 'ssoc_run', {
    day: today,
    mode: 'start',
    step: 'briefing_ready',
    refs: [],
    notes: 'Synthetic dev briefing ready. No real messages sent.',
    requestKey: randomUUID(),
    expectedVersion: 0
  });
  await storage.freshness.updateOne(
    { _id: `${ws.orgId}:inbox` },
    { $set: { orgId: ws.orgId, source: 'inbox', status: 'ok', lastSuccessAt: now } },
    { upsert: true }
  );

  // Deal 1: Atlas Freight (Engaged, reply draft waiting for approval)
  const cap1 = await services.tools.call<{ companyId: string; deal: { id: string; version: number } }>(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_capture',
    {
      campaign: cmp.id,
      company: 'Atlas Freight',
      domain: 'atlasfreight.example.invalid',
      source: 'https://atlasfreight.example.invalid/rfp/tms-1',
      sourceKey: 'atlas-tms-1',
      title: 'TMS integration',
      buyerType: 'buyer',
      contact: { name: 'Marcus Lee', role: 'Operations Director', address: 'marcus@atlasfreight.example.invalid', source: 'https://atlasfreight.example.invalid/rfp/tms-1' },
      observed: now.toISOString(),
      requestKey: randomUUID(),
      expectedVersion: 0
    }
  );
  const d1 = cap1.structuredContent.deal.id;
  const r1 = await services.tools.call<{ version: number; evidenceIds: string[] }>(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_research',
    {
      dealId: d1,
      facts: [{
        source: 'https://atlasfreight.example.invalid/rfp/tms-1',
        accessed: now.toISOString(),
        claim: 'Buyer explicitly asks to keep dispatch approval with internal team before creating draft shipments.',
        kind: 'observed',
        limitation: 'Synthetic demo fixture only'
      }],
      counter: 'Existing TMS vendor may offer native intake module.',
      hypothesis: 'Exception queue prevents wrong pickup dates reaching dispatch.',
      question: 'Which TMS are you using and does it support draft shipments?',
      contacts: [],
      requestKey: randomUUID(),
      expectedVersion: 1
    }
  );
  const q1 = await services.tools.call<{ version: number }>(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_qualify',
    {
      dealId: d1,
      engagement: 'project',
      eligibility: 'yes',
      geography: 'yes',
      intent: 'explicit',
      ethics: 'pass',
      hours: 6,
      route: 'Invited vendor intake',
      transaction: 'Atlas Freight purchases one reviewed TMS intake pilot from QuminAI.',
      alternative: 'In-house TMS module may already cover draft queues.',
      reversal: 'Exclusive incumbent lock-in.',
      evidenceIds: r1.structuredContent.evidenceIds,
      decision: 'qualify',
      reason: 'Explicit external project request with matching exception-review proof.',
      requestKey: randomUUID(),
      expectedVersion: r1.structuredContent.version
    }
  );
  const in1 = await services.tools.call<{ version: number }>(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_inbound',
    {
      dealId: d1,
      channel: 'test',
      externalId: 'atlas-msg-1',
      at: now.toISOString(),
      from: 'marcus@atlasfreight.example.invalid',
      body: "Hi Taha, can you work with our existing TMS? We'd like to keep dispatch approval with our team.",
      category: 'question',
      requestKey: randomUUID(),
      expectedVersion: q1.structuredContent.version
    }
  );
  await services.tools.call(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_draft',
    {
      dealId: d1,
      purpose: 'reply',
      sender: sender.id,
      channel: 'test',
      destination: 'marcus@atlasfreight.example.invalid',
      subject: 'Re: TMS integration',
      body: "Hi Marcus,\n\nWe can keep dispatch approval with your team. I'll first check whether your TMS supports draft shipments.\n\nWhich TMS are you using today?\n\nTaha",
      assets: [],
      requestKey: randomUUID(),
      expectedVersion: in1.structuredContent.version
    }
  );

  // Deal 2: Elm Studio (Pilot scope terms + draft)
  const cap2 = await services.tools.call<{ companyId: string; deal: { id: string; version: number } }>(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_capture',
    {
      campaign: cmp.id,
      company: 'Elm Studio',
      domain: 'elmstudio.example.invalid',
      source: 'https://elmstudio.example.invalid/projects/crm',
      sourceKey: 'elm-crm-1',
      title: 'Revised pilot scope',
      buyerType: 'buyer',
      observed: now.toISOString(),
      requestKey: randomUUID(),
      expectedVersion: 0
    }
  );
  const d2 = cap2.structuredContent.deal.id;
  const r2 = await services.tools.call<{ version: number; evidenceIds: string[] }>(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_research',
    {
      dealId: d2,
      facts: [{
        source: 'https://elmstudio.example.invalid/projects/crm',
        accessed: now.toISOString(),
        claim: 'Agency wants duplicate-safe CRM-to-ClickUp handoff pilot capped at 6 hours.',
        kind: 'observed',
        limitation: 'Synthetic demo fixture only'
      }],
      counter: 'Native Zapier integration might suffice.',
      hypothesis: 'Ambiguous project matching causes duplicate tasks.',
      question: 'How do reviewers resolve two matching client projects today?',
      contacts: [],
      requestKey: randomUUID(),
      expectedVersion: 1
    }
  );
  const q2 = await services.tools.call<{ version: number }>(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_qualify',
    {
      dealId: d2,
      engagement: 'agency',
      eligibility: 'yes',
      geography: 'yes',
      intent: 'explicit',
      ethics: 'pass',
      hours: 6,
      route: 'Direct referral',
      transaction: 'Elm Studio buys a fixed $350 pilot from QuminAI.',
      alternative: 'Native CRM automation.',
      reversal: 'No reviewer capacity.',
      evidenceIds: r2.structuredContent.evidenceIds,
      decision: 'qualify',
      reason: 'Fixed 6h pilot with clear acceptance criteria.',
      requestKey: randomUUID(),
      expectedVersion: r2.structuredContent.version
    }
  );
  const t2 = await services.tools.call<{ id: string; version: number }>(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_terms',
    {
      dealId: d2,
      mode: 'pilot',
      scope: 'One CRM-to-ClickUp handoff, duplicate check, synthetic test set of 10 messages',
      exclusions: 'Production credentials, live deployment, regulated data',
      steps: [{ title: 'Reviewed intake pilot', acceptance: 'Zero duplicate tasks on replay', cost: { minor: 35000, currency: 'USD' }, hours: 6 }],
      expiry: '2027-01-20',
      state: 'draft',
      requestKey: randomUUID(),
      expectedVersion: q2.structuredContent.version
    }
  );
  await services.tools.call(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_draft',
    {
      dealId: d2,
      purpose: 'proposal',
      sender: sender.id,
      channel: 'test',
      destination: 'ops@elmstudio.example.invalid',
      subject: 'Pilot scope v1 — Elm Studio',
      body: 'The pilot covers one CRM handoff, a duplicate check and a recorded acceptance test. Production rollout and live customer data are excluded. Would Thursday work for a short scope review?',
      assets: [],
      termsId: t2.structuredContent.id,
      requestKey: randomUUID(),
      expectedVersion: t2.structuredContent.version
    }
  );

  // Deal 3: Harbor Supply (Confirmed discovery meeting)
  const cap3 = await services.tools.call<{ companyId: string; deal: { id: string; version: number } }>(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_capture',
    {
      campaign: cmp.id,
      company: 'Harbor Supply',
      domain: 'harborsupply.example.invalid',
      source: 'https://harborsupply.example.invalid/rfp/2',
      sourceKey: 'harbor-2',
      title: 'Harbor Supply discovery call',
      buyerType: 'buyer',
      observed: now.toISOString(),
      requestKey: randomUUID(),
      expectedVersion: 0
    }
  );
  const ev3 = await services.human.recordEvidence(tahaAuthed, {
    dealId: cap3.structuredContent.deal.id,
    kind: 'calendar_invite',
    source: 'https://harborsupply.example.invalid/rfp/2',
    claim: 'Mutual calendar confirmation for discovery call',
    provenance: 'independently_verified',
    providerEvent: 'cal_harbor_001'
  });
  await services.tools.call(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_meeting',
    {
      dealId: cap3.structuredContent.deal.id,
      start: inTwoHours,
      end: inThreeHours,
      zone: 'Asia/Karachi',
      status: 'confirmed',
      evidenceId: ev3.evidenceId,
      notes: 'Confirm error rate, order approver, and acceptance test.',
      requestKey: randomUUID(),
      expectedVersion: 1
    }
  );

  // Add one market study for Research screen
  await services.tools.call(
    { ...tahaPrincipal, scopes: [...tahaPrincipal.scopes] },
    'ssoc_study',
    {
      campaign: cmp.id,
      question: 'Do US/CA digital agencies explicitly invite external CRM handoff teams?',
      date: today,
      queries: ['"client implementation partner" HubSpot automation'],
      sampling: 'Synthetic dev study fixture — replace with live Monday research ledger.',
      results: [{
        market: 'US',
        channel: 'Invited vendor intake',
        problem: 'Inbox to CRM handoff',
        sample: 10,
        eligible: 4,
        unknown: 2,
        buyerSignals: 3,
        costMinutes: 45,
        recommendation: 'Run 6h pilot proof sprint'
      }],
      sources: [{
        source: 'https://example.invalid/study/us-sample',
        accessed: now.toISOString(),
        claim: 'Synthetic dev placeholder citation — never cite as live market data.',
        kind: 'reported',
        limitation: 'Dev seed only'
      }],
      contrary: 'Some agencies prefer full-time embedded hires.',
      decision: 'Continue testing with 45 min/week cap.',
      revisit: '2027-01-18',
      requestKey: randomUUID(),
      expectedVersion: 0
    }
  );

  console.log('Seeded synthetic dev workspace QuminAI:');
  console.log('  Owner:  taha@quminai.example / DevPassword123!');
  console.log('  Seller: hassan@quminai.example / DevPassword123!');
  console.log('  Org ID:', ws.orgId, 'Campaign ID:', cmp.id);
  await storage.close();
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
