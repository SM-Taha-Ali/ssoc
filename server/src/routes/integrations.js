import express from 'express';
import { IntegrationConfig } from '../models/IntegrationConfig.js';
import { CompanyProfile } from '../models/CompanyProfile.js';
import { leadSourceRegistry } from '../adapters/leadSources/LeadSourceRegistry.js';
import { deliveryRegistry } from '../adapters/delivery/DeliveryRegistry.js';
import { Lead } from '../models/Lead.js';
import { runLeadFinderTask, runCooldownTrackerTask } from '../services/schedulerService.js';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_THINKING_LEVEL,
  resolveGeminiModelName,
  resolveThinkingLevel,
  testGeminiConnection,
  parseRawJobText,
  scoreAndAuditLead
} from '../services/geminiService.js';
import { testImapConnection, syncImapReplies } from '../services/imapSyncService.js';
import { requireAuth, requireWebhookSecret } from '../middleware/auth.js';

const router = express.Router();

function isMasked(val) {
  return typeof val === 'string' && val.startsWith('••••••••');
}

function sanitizeConfigForClient(config, req) {
  const safe = { ...config };
  safe.geminiModel = resolveGeminiModelName(safe.geminiModel || DEFAULT_GEMINI_MODEL);
  safe.geminiThinkingLevel = resolveThinkingLevel(safe.geminiThinkingLevel || DEFAULT_THINKING_LEVEL);

  safe.smtp = { ...(safe.smtp || {}) };
  safe.resend = { ...(safe.resend || {}) };
  safe.imap = { ...(safe.imap || {}) };
  safe.freelancer = { ...(safe.freelancer || {}) };
  safe.sources = {
    freelancerEnabled: true,
    peopleperhourEnabled: true,
    hnEnabled: true,
    remotiveEnabled: false,
    remoteokEnabled: false,
    ...(safe.sources || {})
  };

  if (safe.smtp.pass) safe.smtp.pass = '••••••••';
  if (safe.imap.pass) safe.imap.pass = '••••••••';
  if (safe.geminiApiKey) safe.geminiApiKey = '••••••••' + safe.geminiApiKey.slice(-4);
  if (safe.resend.apiKey) safe.resend.apiKey = '••••••••' + safe.resend.apiKey.slice(-4);
  if (safe.freelancer.apiToken) safe.freelancer.apiToken = '••••••••' + safe.freelancer.apiToken.slice(-4);
  if (safe.apolloApiKey) safe.apolloApiKey = '••••••••' + safe.apolloApiKey.slice(-4);

  const host = req.get('host');
  const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  safe.inboundWebhookUrl = `${protocol}://${host}/api/webhooks/email-reply`;
  safe.inboundLeadWebhookUrl = `${protocol}://${host}/api/integrations/inbound-webhook`;
  return safe;
}

/**
 * GET /api/integrations
 */
router.get('/', requireAuth, async (req, res) => {
  try {
    let config = await IntegrationConfig.findOne({ companyId: req.companyId }).lean();
    if (!config) {
      const created = await IntegrationConfig.create({
        companyId: req.companyId,
        geminiModel: DEFAULT_GEMINI_MODEL,
        geminiThinkingLevel: DEFAULT_THINKING_LEVEL,
        rssFeeds: []
      });
      config = created.toObject();
    }
    res.json(sanitizeConfigForClient(config, req));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * PUT /api/integrations - Safe allowlisted dot-notation update (never wipes sibling nested keys)
 */
router.put('/', requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const $set = {};

    // Normalize legacy aliases just in case older clients send them
    const incomingEmailProvider = body.emailProvider ?? body.deliveryProvider;
    const incomingSmtp = body.smtp ?? body.smtpConfig;
    const incomingResend = body.resend ?? body.resendConfig;

    if (body.geminiApiKey !== undefined && !isMasked(body.geminiApiKey)) {
      $set.geminiApiKey = String(body.geminiApiKey).trim();
    }
    if (body.geminiModel !== undefined) {
      $set.geminiModel = resolveGeminiModelName(body.geminiModel);
    }
    if (body.geminiThinkingLevel !== undefined) {
      $set.geminiThinkingLevel = resolveThinkingLevel(body.geminiThinkingLevel);
    }
    if (['manual', 'smtp', 'resend'].includes(incomingEmailProvider)) {
      $set.emailProvider = incomingEmailProvider;
    }

    if (incomingSmtp && typeof incomingSmtp === 'object') {
      for (const k of ['host', 'port', 'secure', 'user', 'fromEmail', 'fromName']) {
        if (incomingSmtp[k] !== undefined) {
          $set[`smtp.${k}`] = k === 'port' ? Number(incomingSmtp[k]) || 587 : incomingSmtp[k];
        }
      }
      if (incomingSmtp.pass !== undefined && !isMasked(incomingSmtp.pass)) {
        $set['smtp.pass'] = incomingSmtp.pass;
      }
    }

    if (incomingResend && typeof incomingResend === 'object') {
      if (incomingResend.fromEmail !== undefined) {
        $set['resend.fromEmail'] = String(incomingResend.fromEmail).trim();
      }
      if (incomingResend.apiKey !== undefined && !isMasked(incomingResend.apiKey)) {
        $set['resend.apiKey'] = String(incomingResend.apiKey).trim();
      }
    }

    if (body.imap && typeof body.imap === 'object') {
      for (const k of ['host', 'port', 'secure', 'user', 'enabled']) {
        if (body.imap[k] !== undefined) {
          $set[`imap.${k}`] = k === 'port' ? Number(body.imap[k]) || 993 : body.imap[k];
        }
      }
      if (body.imap.pass !== undefined && !isMasked(body.imap.pass)) {
        $set['imap.pass'] = body.imap.pass;
      }
    }

    if (body.inboundWebhookSecret !== undefined) {
      $set.inboundWebhookSecret = String(body.inboundWebhookSecret).trim();
    }
    if (body.apolloApiKey !== undefined && !isMasked(body.apolloApiKey)) {
      $set.apolloApiKey = String(body.apolloApiKey).trim();
    }

    if (body.freelancer && typeof body.freelancer === 'object') {
      if (body.freelancer.profileUsername !== undefined) {
        $set['freelancer.profileUsername'] = String(body.freelancer.profileUsername).trim();
      }
      if (body.freelancer.enabled !== undefined) {
        $set['freelancer.enabled'] = Boolean(body.freelancer.enabled);
      }
      if (body.freelancer.apiToken !== undefined && !isMasked(body.freelancer.apiToken)) {
        $set['freelancer.apiToken'] = String(body.freelancer.apiToken).trim();
      }
    }

    if (body.upwork && typeof body.upwork === 'object') {
      for (const k of ['profileUrl', 'agencyName', 'searchKeywords', 'enabled']) {
        if (body.upwork[k] !== undefined) $set[`upwork.${k}`] = body.upwork[k];
      }
    }

    if (body.linkedin && typeof body.linkedin === 'object') {
      for (const k of ['searchKeywords', 'companyPageUrl', 'enabled']) {
        if (body.linkedin[k] !== undefined) $set[`linkedin.${k}`] = body.linkedin[k];
      }
    }

    if (body.sources && typeof body.sources === 'object') {
      for (const k of ['freelancerEnabled', 'peopleperhourEnabled', 'hnEnabled', 'remotiveEnabled', 'remoteokEnabled']) {
        if (body.sources[k] !== undefined) $set[`sources.${k}`] = Boolean(body.sources[k]);
      }
    }

    if (typeof body.leadFinderSchedule === 'string') $set.leadFinderSchedule = body.leadFinderSchedule.trim();
    if (typeof body.cooldownSchedule === 'string') $set.cooldownSchedule = body.cooldownSchedule.trim();

    const updated = await IntegrationConfig.findOneAndUpdate(
      { companyId: req.companyId },
      { $set, $setOnInsert: { companyId: req.companyId } },
      { new: true, upsert: true }
    ).lean();

    res.json({ success: true, message: 'Settings saved', config: sanitizeConfigForClient(updated, req) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * POST /api/integrations/test/:provider - Live connection health check for every integration
 */
router.post('/test/:provider', requireAuth, async (req, res) => {
  const provider = String(req.params.provider || '').toLowerCase();
  try {
    const config = (await IntegrationConfig.findOne({ companyId: req.companyId }).lean()) || {};

    if (provider === 'gemini') {
      const apiKey = req.body?.apiKey && !isMasked(req.body.apiKey) ? req.body.apiKey : config.geminiApiKey || process.env.GEMINI_API_KEY;
      const model = req.body?.model || config.geminiModel || DEFAULT_GEMINI_MODEL;
      const thinkingLevel = req.body?.thinkingLevel || config.geminiThinkingLevel || DEFAULT_THINKING_LEVEL;
      const result = await testGeminiConnection(apiKey, model, thinkingLevel);
      return res.json({ success: true, provider, details: `Connected to ${result.modelUsed} (${result.thinkingLevel} thinking) in ${result.latencyMs}ms.`, result });
    }

    if (provider === 'smtp') {
      const merged = { smtp: { ...(config.smtp || {}), ...(req.body?.smtp || {}) } };
      if (isMasked(merged.smtp.pass) || !merged.smtp.pass) merged.smtp.pass = config.smtp?.pass || process.env.SMTP_PASS;
      const result = await deliveryRegistry.get('smtp').verify(merged);
      return res.json({ success: true, provider, details: `SMTP authenticated against ${result.host}:${result.port} as ${result.user}.`, result });
    }

    if (provider === 'resend') {
      const apiKey = req.body?.apiKey && !isMasked(req.body.apiKey) ? req.body.apiKey : config.resend?.apiKey || process.env.RESEND_API_KEY;
      const result = await deliveryRegistry.get('resend').verify({ resend: { apiKey } });
      return res.json({
        success: true,
        provider,
        details: `Resend API key valid (${result.verifiedDomains.length} verified domain${result.verifiedDomains.length === 1 ? '' : 's'}).`,
        result
      });
    }

    if (provider === 'imap') {
      const merged = { ...(config.imap || {}), ...(req.body?.imap || {}) };
      if (isMasked(merged.pass) || !merged.pass) merged.pass = config.imap?.pass;
      const result = await testImapConnection(merged);
      return res.json({ success: true, provider, details: `IMAP connected to ${result.host} (${result.inboxMessages} INBOX messages).`, result });
    }

    if (provider === 'apollo') {
      const apiKey = req.body?.apiKey && !isMasked(req.body.apiKey) ? req.body.apiKey : config.apolloApiKey || process.env.APOLLO_API_KEY;
      const result = await leadSourceRegistry.get('apollo').verify(apiKey);
      return res.json({ success: true, provider, details: 'Apollo.io API key authenticated via X-Api-Key.', result });
    }

    if (provider === 'freelancer') {
      const apiToken = req.body?.apiToken && !isMasked(req.body.apiToken) ? req.body.apiToken : config.freelancer?.apiToken;
      const items = await leadSourceRegistry.get('freelancer').fetchRawLeads({ limit: 3, apiToken });
      return res.json({
        success: true,
        provider,
        details: `Freelancer.com returned ${items.length} active software/AI projects${apiToken ? ' (with OAuth token)' : ' (public API)'}.`,
        count: items.length
      });
    }

    if (provider === 'peopleperhour') {
      const items = await leadSourceRegistry.get('peopleperhour').fetchRawLeads({ limit: 3 });
      return res.json({
        success: true,
        provider,
        details: `PeoplePerHour returned ${items.length} live open AI/tech projects.`,
        count: items.length
      });
    }

    return res.status(400).json({ success: false, error: `Unknown provider "${provider}".` });
  } catch (err) {
    return res.status(400).json({ success: false, provider, error: err.message });
  }
});

/**
 * POST /api/integrations/rss - Add a custom RSS Feed source
 */
router.post('/rss', requireAuth, async (req, res) => {
  try {
    const { name, platform, url } = req.body;
    if (!name || !url) {
      return res.status(400).json({ error: 'Name and RSS Feed URL are required' });
    }
    let config = await IntegrationConfig.findOne({ companyId: req.companyId });
    if (!config) config = await IntegrationConfig.create({ companyId: req.companyId });

    const newFeed = {
      id: `feed_${Date.now()}`,
      name: String(name).trim(),
      platform: String(platform || 'rss').trim().toLowerCase(),
      url: String(url).trim(),
      enabled: true
    };
    config.rssFeeds.push(newFeed);
    await config.save();
    res.status(201).json(newFeed);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * DELETE /api/integrations/rss/:id
 */
router.delete('/rss/:id', requireAuth, async (req, res) => {
  try {
    const config = await IntegrationConfig.findOne({ companyId: req.companyId });
    if (!config) return res.status(404).json({ error: 'Config not found' });
    config.rssFeeds = config.rssFeeds.filter((f) => f.id !== req.params.id);
    await config.save();
    res.json({ success: true, message: 'Feed removed' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/integrations/inbound-webhook
 * Receives structured leads OR forwarded alert emails (Upwork, Guru, Contra, Bark, Clutch, Zapier, n8n, Make).
 */
router.post('/inbound-webhook', requireWebhookSecret, async (req, res) => {
  try {
    const rawPayload = req.body || {};
    const targetCompanyId = req.companyId;
    const config = (await IntegrationConfig.findOne({ companyId: targetCompanyId }).lean()) || {};
    const companyProfile = (await CompanyProfile.findOne({ companyId: targetCompanyId }).lean()) || {};
    const apiKey = config.geminiApiKey || process.env.GEMINI_API_KEY;

    let normalized;
    const rawEmailText = rawPayload.rawText || rawPayload.text || rawPayload.html || '';
    const isEmailAlert = !rawPayload.title && rawEmailText.length > 40;

    if (isEmailAlert && apiKey) {
      const stripped = rawEmailText.replace(/<[^>]*>?/gm, ' ').replace(/\s+/g, ' ').trim();
      const parsed = await parseRawJobText(stripped, apiKey, config.geminiModel, config.geminiThinkingLevel);
      normalized = {
        title: parsed.title || rawPayload.subject || 'Inbound Client Project',
        description: parsed.cleanDescription || stripped.slice(0, 3000),
        platform: (parsed.platform || rawPayload.platform || 'webhook').toLowerCase(),
        sourceUrl: parsed.sourceUrl || rawPayload.sourceUrl || rawPayload.url || '',
        externalId: String(rawPayload.id || rawPayload.externalId || parsed.sourceUrl || `alert_${Date.now()}`),
        postedAt: new Date(),
        clientInfo: {
          name: parsed.clientName || rawPayload.clientName || 'Client',
          company: parsed.company || '',
          email: parsed.email || '',
          location: rawPayload.location || 'Remote'
        },
        budget: {
          amount: Number(parsed.budgetAmount) || 0,
          type: parsed.budgetType || 'unspecified',
          currency: 'USD'
        },
        skillsRequired: Array.isArray(parsed.skills) ? parsed.skills : [],
        stage: 'discovered'
      };
    } else {
      normalized = leadSourceRegistry.get('webhook').normalizeLead(rawPayload);
    }

    const dedupeOr = [{ externalId: normalized.externalId, platform: normalized.platform }];
    if (normalized.sourceUrl) {
      dedupeOr.push({ sourceUrl: normalized.sourceUrl, platform: normalized.platform });
    }
    const existing = await Lead.findOne({ companyId: targetCompanyId, $or: dedupeOr }).select('_id').lean();
    if (existing) {
      return res.status(200).json({ message: 'Lead already exists in pipeline', leadId: existing._id, status: 'duplicate' });
    }

    let matchScore = 0;
    let matchReasoning = 'Inbound webhook project awaiting AI audit.';
    if (apiKey) {
      try {
        const audit = await scoreAndAuditLead(normalized, companyProfile, apiKey, config.geminiModel, config.geminiThinkingLevel);
        matchScore = audit.matchScore || 0;
        matchReasoning = audit.matchReasoning || matchReasoning;
      } catch (_) {}
    }

    const lead = await Lead.create({
      ...normalized,
      companyId: targetCompanyId,
      stage: 'discovered',
      matchScore,
      matchReasoning,
      activityLogs: [
        {
          action: 'Inbound Webhook Received',
          details: `Ingested from ${normalized.platform}${isEmailAlert ? ' (parsed email alert)' : ''}`
        }
      ]
    });

    res.status(201).json({ success: true, message: 'Inbound lead ingested into pipeline', leadId: lead._id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/integrations/scheduler-status - Dynamic truth based on actual enabled adapters & config
 */
router.get('/scheduler-status', requireAuth, async (req, res) => {
  try {
    const [config, totalLeads] = await Promise.all([
      IntegrationConfig.findOne({ companyId: req.companyId })
        .select('leadFinderSchedule cooldownSchedule apolloApiKey freelancer.apiToken sources imap.enabled emailProvider rssFeeds')
        .lean(),
      Lead.countDocuments({ companyId: req.companyId, isArchived: { $ne: true } })
    ]);

    const s = config?.sources || {};
    const activeSources = [];
    if (s.freelancerEnabled !== false) {
      activeSources.push(config?.freelancer?.apiToken ? 'Freelancer.com API (OAuth Token)' : 'Freelancer.com Public API');
    }
    if (s.peopleperhourEnabled !== false) {
      activeSources.push('PeoplePerHour Live Projects (AI & Tech)');
    }
    if (s.hnEnabled !== false) {
      activeSources.push('Y Combinator / HN Seeking Freelancer & Contracts');
    }
    if (s.remotiveEnabled) {
      activeSources.push('Remotive Contract Feed (Opt-in)');
    }
    if (s.remoteokEnabled) {
      activeSources.push('RemoteOK Contract Feed (Opt-in)');
    }
    activeSources.push(
      config?.apolloApiKey || process.env.APOLLO_API_KEY
        ? 'Apollo.io Founders API (Active)'
        : 'Apollo.io Founders API (Needs Key)'
    );
    const customFeeds = (config?.rssFeeds || []).filter((f) => f.enabled).length;
    if (customFeeds > 0) activeSources.push(`${customFeeds} Custom RSS Feed${customFeeds === 1 ? '' : 's'}`);
    activeSources.push('Inbound Alert Webhook (Upwork / Guru / Contra email forwarding)');

    res.json({
      status: 'active',
      cronMode: process.env.VERCEL ? 'Vercel Cron (UTC)' : 'Node-Cron (Local Server)',
      cronConfigured: Boolean(process.env.CRON_SECRET),
      leadFinderSchedule: config?.leadFinderSchedule || '0 8 * * *',
      leadFinderHuman: 'Every day at 08:00 UTC',
      cooldownSchedule: config?.cooldownSchedule || '0 9 * * *',
      cooldownHuman: 'Every day at 09:00 UTC (Day 4 / 10 / 21 cadence)',
      imapEnabled: Boolean(config?.imap?.enabled),
      emailProvider: config?.emailProvider || 'manual',
      activeSources,
      totalLeadsInDb: totalLeads
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/integrations/run-lead-finder
 */
router.post('/run-lead-finder', requireAuth, async (req, res) => {
  try {
    const result = await runLeadFinderTask(req.companyId);
    const totalLeads = await Lead.countDocuments({ companyId: req.companyId, isArchived: { $ne: true } });
    res.json({
      success: Boolean(result.success),
      message: result.success
        ? `Lead Finder completed. Added ${result.newLeadsCount || 0} real client projects${result.aiWarning ? ` (${result.aiWarning})` : ''}.`
        : result.error || 'Lead Finder failed.',
      newLeadsCount: result.newLeadsCount || 0,
      sourcesSummary: result.sourcesSummary || {},
      aiWarning: result.aiWarning || null,
      totalLeads
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/integrations/run-cooldown-tracker
 */
router.post('/run-cooldown-tracker', requireAuth, async (req, res) => {
  try {
    const result = await runCooldownTrackerTask(req.companyId);
    res.json({
      success: true,
      message: `Cooldown Tracker completed. Updated ${result.updatedCount || 0} follow-ups, pruned ${result.deletedClosedCount || 0} closed leads.`,
      updatedCount: result.updatedCount || 0,
      deletedClosedCount: result.deletedClosedCount || 0
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/integrations/reset-database
 */
router.post('/reset-database', requireAuth, async (req, res) => {
  try {
    const result = await Lead.deleteMany({ companyId: req.companyId });
    res.json({
      success: true,
      message: `Pipeline cleared. Deleted ${result.deletedCount} leads for ${req.company.companyName}.`,
      deletedCount: result.deletedCount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/integrations/sync-imap
 */
router.post('/sync-imap', requireAuth, async (req, res) => {
  try {
    const config = await IntegrationConfig.findOne({ companyId: req.companyId });
    const result = await syncImapReplies(config);
    res.json(result);
  } catch (err) {
    console.error('[API sync-imap error]:', err);
    res.status(500).json({ error: err.message });
  }
});

export default router;
