import { Router } from 'express';
import { Company } from '../models/Company.js';
import { runLeadFinderTask, runCooldownTrackerTask } from '../services/schedulerService.js';
import { syncImapReplies } from '../services/imapSyncService.js';

const router = Router();

function verifyCronAuth(req, res, next) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) {
    return res.status(503).json({ error: 'CRON_SECRET is not configured on the server.' });
  }
  const authHeader = req.headers.authorization || '';
  if (authHeader !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized cron request.' });
  }
  next();
}

/**
 * GET /api/cron/daily-scan - Invoked by Vercel Cron (0 8 * * *)
 * Runs real client-project discovery across every workspace.
 */
router.get('/daily-scan', verifyCronAuth, async (req, res) => {
  try {
    const companies = await Company.find().select('_id companyName').lean();
    const results = [];
    for (const co of companies) {
      const r = await runLeadFinderTask(co._id);
      results.push({ company: co.companyName, ...r });
    }
    res.json({ success: true, ranAt: new Date().toISOString(), results });
  } catch (err) {
    console.error('[Cron daily-scan error]:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/cron/daily-maintenance - Invoked by Vercel Cron (0 9 * * *)
 * Advances Day 4 / Day 10 / Day 21 follow-ups, prunes closed leads, and polls enabled IMAP inboxes.
 */
router.get('/daily-maintenance', verifyCronAuth, async (req, res) => {
  try {
    const companies = await Company.find().select('_id companyName').lean();
    const cooldownResults = [];
    for (const co of companies) {
      const r = await runCooldownTrackerTask(co._id);
      cooldownResults.push({ company: co.companyName, ...r });
    }
    const imapResult = await syncImapReplies();
    res.json({ success: true, ranAt: new Date().toISOString(), cooldownResults, imapResult });
  } catch (err) {
    console.error('[Cron daily-maintenance error]:', err);
    res.status(500).json({ error: err.message });
  }
});

export default router;
