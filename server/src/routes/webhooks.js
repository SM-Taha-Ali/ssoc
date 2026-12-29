import { Router } from 'express';
import { Lead } from '../models/Lead.js';
import { FounderProspect } from '../models/FounderProspect.js';
import { requireWebhookSecret } from '../middleware/auth.js';

const router = Router();

function extractEmailAddress(raw) {
  if (!raw) return '';
  if (typeof raw === 'object' && raw.email) return String(raw.email).toLowerCase().trim();
  const str = String(raw);
  const match = str.match(/<([^>]+)>/) || str.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  return match ? match[1].toLowerCase().trim() : str.toLowerCase().trim();
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Inbound Email Reply Webhook
 * Accepts payloads from Resend Inbound, SendGrid Inbound Parse, Zapier, Make, n8n, or mail forwarders.
 * Endpoint: POST /api/webhooks/email-reply
 */
router.post('/email-reply', requireWebhookSecret, async (req, res) => {
  try {
    const payload = req.body || {};
    const query = req.query || {};

    const rawFrom =
      payload.fromEmail ||
      payload.from ||
      payload.sender ||
      payload.data?.from ||
      payload.envelope?.from ||
      '';

    const fromEmail = extractEmailAddress(rawFrom);
    const subject = payload.subject || payload.data?.subject || '(No Subject)';
    const leadId = query.leadId || payload.leadId;

    if (!fromEmail && !leadId) {
      return res.status(400).json({
        success: false,
        error: 'Missing sender email address or leadId in webhook payload.'
      });
    }

    let lead = null;
    if (leadId) {
      lead = await Lead.findOne({ _id: leadId, companyId: req.companyId });
    }

    const emailRegex = fromEmail ? new RegExp(`^${escapeRegex(fromEmail)}$`, 'i') : null;

    if (!lead && emailRegex) {
      const sameEmail = {
        companyId: req.companyId,
        'clientInfo.email': { $regex: emailRegex }
      };
      // Match real active pipeline stages awaiting a client reply
      lead = await Lead.findOne({ ...sameEmail, stage: { $in: ['sent', 'cooldown', 'draft_ready'] } });
      if (!lead) {
        lead = await Lead.findOne(sameEmail);
      }
    }

    let founderMatched = false;
    if (emailRegex) {
      const founder = await FounderProspect.findOne({
        companyId: req.companyId,
        email: { $regex: emailRegex },
        status: { $in: ['contacted', 'discovered'] }
      });
      if (founder) {
        founder.status = 'replied';
        await founder.save();
        founderMatched = true;
      }
    }

    if (!lead) {
      return res.status(200).json({
        success: true,
        matched: founderMatched,
        founderMatched,
        message: founderMatched
          ? `Founder reply registered from ${fromEmail}.`
          : `Inbound email recorded from ${fromEmail || 'unknown'}, but no matching lead or founder was found.`,
        fromEmail,
        subject
      });
    }

    const previousStage = lead.stage;
    lead.stage = 'replied';
    lead.lastRepliedAt = new Date();

    (lead.followUps || []).forEach((f) => {
      if (f.status === 'pending' || f.status === 'ready') {
        f.status = 'skipped';
      }
    });

    lead.activityLogs = lead.activityLogs || [];
    lead.activityLogs.unshift({
      action: 'Client Reply Detected via Webhook',
      timestamp: new Date(),
      details: `Inbound email from ${fromEmail} ("${subject}"). Previous stage: "${previousStage}". Follow-ups halted.`
    });

    await lead.save();

    return res.status(200).json({
      success: true,
      matched: true,
      founderMatched,
      leadId: lead._id,
      leadTitle: lead.title,
      clientName: lead.clientInfo?.name,
      newStage: lead.stage,
      message: 'Client reply registered successfully. Follow-ups halted.'
    });
  } catch (err) {
    console.error('[Webhooks] Error handling email-reply:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
