import { ImapFlow } from 'imapflow';
import { IntegrationConfig } from '../models/IntegrationConfig.js';
import { Lead } from '../models/Lead.js';
import { FounderProspect } from '../models/FounderProspect.js';

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildImapClient(imap = {}) {
  return new ImapFlow({
    host: imap.host,
    port: Number(imap.port) || 993,
    secure: imap.secure !== false,
    auth: {
      user: imap.user,
      pass: imap.pass
    },
    logger: false
  });
}

/**
 * Lightweight IMAP credential & INBOX connection test for Settings → Test Connection.
 */
export async function testImapConnection(imapConfig = {}) {
  if (!imapConfig.host || !imapConfig.user || !imapConfig.pass) {
    throw new Error('Incomplete IMAP credentials: host, user, and password are required.');
  }
  const client = buildImapClient(imapConfig);
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    const exists = client.mailbox?.exists ?? 0;
    lock.release();
    await client.logout();
    return { ok: true, host: imapConfig.host, inboxMessages: exists };
  } catch (err) {
    try { await client.logout(); } catch (_) {}
    throw new Error(`IMAP connection failed: ${err.message}`);
  }
}

/**
 * Connects to a workspace's configured IMAP mailbox, detects client/founder replies
 * strictly within that workspace (companyId), and halts pending/ready follow-ups.
 */
export async function syncImapReplies(customConfig = null) {
  // If no specific config passed (e.g. cron), sync every workspace with IMAP enabled
  if (!customConfig) {
    const configs = await IntegrationConfig.find({ 'imap.enabled': true });
    if (!configs.length) {
      return { success: false, message: 'No workspaces have IMAP reply sync enabled.' };
    }
    const summaries = [];
    for (const cfg of configs) {
      summaries.push(await syncImapReplies(cfg));
    }
    return {
      success: true,
      workspacesChecked: summaries.length,
      matchedLeadsCount: summaries.reduce((acc, s) => acc + (s.matchedLeadsCount || 0), 0),
      results: summaries
    };
  }

  const config = customConfig;
  if (!config.companyId) {
    return { success: false, message: 'IMAP config is missing companyId scope.' };
  }
  if (!config.imap || !config.imap.enabled) {
    return { success: false, message: 'IMAP sync is not enabled for this workspace.' };
  }

  const { host, user, pass } = config.imap;
  if (!host || !user || !pass) {
    return { success: false, message: 'Incomplete IMAP credentials (host, user, password required).' };
  }

  const client = buildImapClient(config.imap);
  let processedCount = 0;
  let matchedLeadsCount = 0;
  let matchedFoundersCount = 0;
  const matchedLeads = [];

  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');

    try {
      const sinceDate = config.imap.lastCheckedAt
        ? new Date(config.imap.lastCheckedAt)
        : new Date(Date.now() - 48 * 60 * 60 * 1000);

      for await (const message of client.fetch({ since: sinceDate }, { envelope: true })) {
        processedCount++;
        const envelope = message.envelope;
        const senderEmail = (envelope?.from?.[0]?.address || '').toLowerCase().trim();
        const subject = envelope?.subject || '(No Subject)';
        if (!senderEmail || senderEmail === user.toLowerCase().trim()) continue;

        const emailRegex = new RegExp(`^${escapeRegex(senderEmail)}$`, 'i');

        // Match real active pipeline stages within this workspace ONLY
        const lead = await Lead.findOne({
          companyId: config.companyId,
          'clientInfo.email': { $regex: emailRegex },
          stage: { $in: ['sent', 'cooldown', 'draft_ready'] }
        });

        if (lead) {
          (lead.followUps || []).forEach((f) => {
            if (f.status === 'pending' || f.status === 'ready') {
              f.status = 'skipped';
            }
          });
          lead.stage = 'replied';
          lead.lastRepliedAt = new Date();
          lead.activityLogs = lead.activityLogs || [];
          lead.activityLogs.unshift({
            action: 'Client Reply Detected via IMAP',
            timestamp: new Date(),
            details: `Incoming reply from ${senderEmail} ("${subject}"). Follow-ups halted.`
          });
          await lead.save();
          matchedLeadsCount++;
          matchedLeads.push({ id: lead._id, title: lead.title, clientEmail: senderEmail });
        }

        const founder = await FounderProspect.findOne({
          companyId: config.companyId,
          email: { $regex: emailRegex },
          status: 'contacted'
        });
        if (founder) {
          founder.status = 'replied';
          await founder.save();
          matchedFoundersCount++;
        }
      }
    } finally {
      lock.release();
    }

    await client.logout();
    config.imap.lastCheckedAt = new Date();
    await config.save();

    return {
      success: true,
      processedCount,
      matchedLeadsCount,
      matchedFoundersCount,
      matchedLeads,
      checkedAt: new Date()
    };
  } catch (err) {
    console.error('[ImapSync] Error:', err.message);
    try { await client.logout(); } catch (_) {}
    return { success: false, error: err.message };
  }
}
