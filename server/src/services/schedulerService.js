import cron from 'node-cron';
import axios from 'axios';
import { Lead } from '../models/Lead.js';
import { CompanyProfile } from '../models/CompanyProfile.js';
import { IntegrationConfig } from '../models/IntegrationConfig.js';
import { leadSourceRegistry } from '../adapters/leadSources/LeadSourceRegistry.js';
import { batchEvaluateLeads } from './geminiService.js';
import { Company } from '../models/Company.js';

let leadFinderJob = null;
let cooldownJob = null;
let imapJob = null;

/**
 * Checks whether a lead is a full-time permanent salaried employee role or competing staffing listing
 * rather than a freelance, contract, MVP build, or agency client project.
 */
export function isFullTimeEmployeeJob(lead) {
  const title = (lead.title || '').toLowerCase();
  const desc = (lead.description || '').toLowerCase();
  const url = (lead.sourceUrl || '').toLowerCase();
  const combined = `${title} ${desc}`;

  if (
    lead.platform === 'weworkremotely' ||
    lead.platform === 'rss' ||
    url.includes('/careers/') ||
    url.includes('ashby_jid=') ||
    /toptal|proxify|turing\.com|bairesdev|lemon\.io|andela|arc\.dev|gun\.io|cybercoders|randstad|kforce|tek hire|teksystems|jobgether|discussion participant|reseller partner|content writer|homework|assignment|natal chart/i.test(
      combined
    )
  ) {
    return true;
  }

  const projectIndicators = [
    'contract', 'contractor', 'freelance', 'freelancer', 'project', 'prototype',
    'consultant', 'consulting', 'agency', 'b2b', 'c2c', 'corp-to-corp', '1099',
    'fractional', 'mvp', 'fixed-price', 'quotation request', 'seeking freelancer',
    '/hr', 'per task', 'proposals', 'bids'
  ];
  const hasProjectSignal = projectIndicators.some((kw) => combined.includes(kw));

  const hardFullTimeSignals = [
    'w-2 only', 'w2 only', 'w2 contract', 'no agencies', 'no c2c', 'no corp-to-corp',
    'no third parties', 'no contractors', 'full-time employee', 'permanent employee',
    'part-time employee', '401(k)', '401k matching', 'medical, dental, and vision',
    'health, dental, vision', 'unlimited pto'
  ];
  if (hardFullTimeSignals.some((kw) => combined.includes(kw))) {
    return true;
  }

  // Client RFP marketplaces & manual/webhook imports are inherently project-oriented
  const marketplacePlatforms = new Set(['freelancer', 'peopleperhour', 'upwork', 'guru', 'contra', 'manual', 'webhook']);
  if (!marketplacePlatforms.has(lead.platform) && !hasProjectSignal) {
    return true;
  }

  if (!marketplacePlatforms.has(lead.platform) && lead.budget?.amount >= 55000) {
    return true;
  }

  return false;
}

/**
 * Deletes closed, lost, archived, stale uncontacted, and non-project employee leads.
 */
export async function pruneClosedLeads(companyId = null) {
  try {
    const scope = companyId ? { companyId } : {};
    let deletedCount = 0;

    const closedRes = await Lead.deleteMany({
      ...scope,
      $or: [
        { stage: { $in: ['closed_lost', 'closed', 'lost'] } },
        { isArchived: true }
      ]
    });
    deletedCount += closedRes.deletedCount || 0;

    // Remove uncontacted ('discovered') listings older than 21 days from real posting date
    const twentyOneDaysAgo = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000);
    const staleRes = await Lead.deleteMany({
      ...scope,
      stage: 'discovered',
      createdAt: { $lt: twentyOneDaysAgo }
    });
    deletedCount += staleRes.deletedCount || 0;

    const uncontactedLeads = await Lead.find({
      ...scope,
      stage: { $in: ['discovered', 'pre_reqs'] }
    })
      .select('_id title description platform externalId sourceUrl matchScore budget postedAt createdAt')
      .lean();

    const idsToDelete = [];
    const freelancerMap = new Map();

    for (const lead of uncontactedLeads) {
      if (isFullTimeEmployeeJob(lead)) {
        idsToDelete.push(lead._id);
        continue;
      }
      if (lead.platform === 'freelancer' && lead.externalId?.startsWith('freelancer_')) {
        const pid = lead.externalId.replace('freelancer_', '');
        if (/^\d+$/.test(pid)) freelancerMap.set(Number(pid), lead._id);
      }
    }

    // Batch-check Freelancer.com open/closed status
    if (freelancerMap.size > 0) {
      try {
        const projectIds = Array.from(freelancerMap.keys()).slice(0, 50);
        const queryParams = projectIds.map((id) => `projects[]=${id}`).join('&');
        const resp = await axios.get(`https://www.freelancer.com/api/projects/0.1/projects?${queryParams}`, {
          timeout: 6000
        });
        const projects = resp.data?.result?.projects || {};
        for (const [pid, leadId] of freelancerMap.entries()) {
          const p = projects[pid] || projects[String(pid)];
          if (p && (p.deleted || (p.status && p.status !== 'active') || (p.frontend_project_status && p.frontend_project_status !== 'open'))) {
            idsToDelete.push(leadId);
          }
        }
      } catch (_) {}
    }

    if (idsToDelete.length > 0) {
      const delRes = await Lead.deleteMany({ _id: { $in: idsToDelete } });
      deletedCount += delRes.deletedCount || 0;
    }

    return deletedCount;
  } catch (err) {
    console.warn('[Scheduler] pruneClosedLeads warning:', err.message);
    return 0;
  }
}

/**
 * Discovers REAL freelance/agency client projects from configured verified sources,
 * prunes closed leads, scores via Gemini Helium (Medium) in one batch call, and persists top fits.
 */
export async function runLeadFinderTask(companyId = null) {
  console.log('[Scheduler] Starting Freelance & Agency Project Lead Finder...');
  try {
    let targetCompanyId = companyId;
    if (!targetCompanyId) {
      const defaultCo = (await Company.findOne({ companyKey: 'quminai' })) || (await Company.findOne());
      targetCompanyId = defaultCo?._id;
    }
    if (!targetCompanyId) {
      return { success: false, error: 'No workspace company found.' };
    }

    await pruneClosedLeads(targetCompanyId);

    let companyProfile = await CompanyProfile.findOne({ companyId: targetCompanyId });
    if (!companyProfile) {
      companyProfile = await CompanyProfile.create({ companyId: targetCompanyId });
    }

    let config = await IntegrationConfig.findOne({ companyId: targetCompanyId });
    if (!config) {
      config = await IntegrationConfig.create({ companyId: targetCompanyId });
    }

    const maxLeads = Math.max(Number(companyProfile.maxLeadsPerBatch) || 20, 12);
    const minBudget = Math.max(Number(companyProfile.minBudget) || 250, 200);
    const srcFlags = config.sources || {};

    // Core client-project sources (strictly NO employee job boards by default)
    const sourcesToQuery = [];
    if (srcFlags.freelancerEnabled !== false) {
      sourcesToQuery.push({
        name: 'Freelancer.com Live Client Projects',
        platform: 'freelancer',
        options: { limit: 15, minBudget, apiToken: config.freelancer?.apiToken || undefined }
      });
    }
    if (srcFlags.peopleperhourEnabled !== false) {
      sourcesToQuery.push({
        name: 'PeoplePerHour AI & Tech Projects',
        platform: 'peopleperhour',
        options: { limit: 15, minBudget }
      });
    }
    if (srcFlags.hnEnabled !== false) {
      sourcesToQuery.push({
        name: 'Y Combinator / HN Seeking Freelancer',
        platform: 'ycombinator',
        options: { limit: 8 }
      });
    }
    if (srcFlags.remotiveEnabled || srcFlags.remoteokEnabled) {
      sourcesToQuery.push({
        name: 'Remotive / RemoteOK Contract Opt-In',
        platform: 'remoteok',
        options: {
          limit: 6,
          includeRemotive: Boolean(srcFlags.remotiveEnabled),
          includeRemoteOk: Boolean(srcFlags.remoteokEnabled)
        }
      });
    }
    for (const feed of config.rssFeeds || []) {
      if (feed.enabled && feed.url) {
        sourcesToQuery.push({
          name: feed.name || 'Custom RSS Feed',
          platform: 'rss',
          options: { url: feed.url, platform: feed.platform || 'rss' }
        });
      }
    }

    const candidateLeads = [];
    const sourcesSummary = {};
    const negativeKeywords = [
      ...(companyProfile.negativeKeywords || []),
      'spanish speaking', 'german speaking', 'french speaking',
      'recruiter', 'recruiting', 'account executive', 'telesales', 'cold call',
      'unpaid', 'internship', 'volunteer', 'commission only', 'w-2 only', 'w2 only',
      'no agencies', 'no c2c'
    ].map((k) => k.toLowerCase());

    for (const source of sourcesToQuery) {
      const adapter = leadSourceRegistry.get(source.platform);
      if (!adapter) continue;
      let acceptedForSource = 0;

      try {
        const rawItems = await adapter.fetchRawLeads(source.options);
        for (const item of rawItems) {
          const normalized = adapter.normalizeLead(item);
          if (isFullTimeEmployeeJob(normalized)) continue;

          const dedupeOr = [{ externalId: normalized.externalId, platform: normalized.platform }];
          if (normalized.sourceUrl) {
            dedupeOr.push({ sourceUrl: normalized.sourceUrl, platform: normalized.platform });
          }
          const existing = await Lead.findOne({ companyId: targetCompanyId, $or: dedupeOr }).select('_id').lean();
          if (existing) continue;

          const duplicateInBatch = candidateLeads.some(
            (c) =>
              (c.externalId && c.externalId === normalized.externalId) ||
              (c.sourceUrl && normalized.sourceUrl && c.sourceUrl === normalized.sourceUrl)
          );
          if (duplicateInBatch) continue;

          const textToInspect = `${normalized.title} ${normalized.description} ${(normalized.skillsRequired || []).join(' ')}`.toLowerCase();
          if (negativeKeywords.some((neg) => textToInspect.includes(neg))) continue;

          candidateLeads.push(normalized);
          acceptedForSource++;
          if (candidateLeads.length >= 40) break;
        }
        sourcesSummary[source.name] = { fetched: rawItems.length, queued: acceptedForSource };
      } catch (srcErr) {
        sourcesSummary[source.name] = { error: srcErr.message };
        console.warn(`[Scheduler] Source ${source.name} error:`, srcErr.message);
      }
      if (candidateLeads.length >= 40) break;
    }

    let newLeadsCount = 0;
    let aiWarning = null;
    const apiKey = config.geminiApiKey || process.env.GEMINI_API_KEY;
    const savedIndices = new Set();
    let evaluated = [];

    if (apiKey && candidateLeads.length > 0) {
      try {
        evaluated = await batchEvaluateLeads(
          candidateLeads,
          companyProfile,
          apiKey,
          config.geminiModel,
          config.geminiThinkingLevel
        );
      } catch (aiErr) {
        aiWarning = `Gemini evaluation failed (${aiErr.message}); used keyword fit scoring.`;
        console.warn('[Scheduler]', aiWarning);
      }
    } else if (!apiKey && candidateLeads.length > 0) {
      aiWarning = 'Gemini API key not configured; used keyword fit scoring.';
    }

    if (evaluated.length > 0) {
      for (const item of evaluated) {
        if (newLeadsCount >= maxLeads) break;
        const candidate = candidateLeads[item.id];
        if (!candidate || isFullTimeEmployeeJob(candidate)) continue;

        const lead = new Lead({
          ...candidate,
          companyId: targetCompanyId,
          postedAt: candidate.postedAt || new Date(),
          stage: 'discovered',
          matchScore: Math.max(0, Math.min(100, Number(item.matchScore) || 80)),
          matchReasoning: item.matchReasoning || 'Client project matching agency AI and full-stack capabilities.',
          skillsRequired: item.extractedTechStack?.length
            ? Array.from(new Set([...(candidate.skillsRequired || []), ...item.extractedTechStack]))
            : candidate.skillsRequired
        });
        if (item.demoAngle) {
          lead.demoScript = { hook: item.demoAngle };
        }
        lead.activityLogs.push({
          action: 'Client Project Discovered & Vetted',
          details: `Source: ${candidate.platform} • Fit: ${lead.matchScore}% (${config.geminiModel || 'gemini-helium'})`
        });
        await lead.save();
        savedIndices.add(item.id);
        newLeadsCount++;
      }
    } else if (candidateLeads.length > 0 && aiWarning) {
      // Only use deterministic keyword fallback when Gemini key is absent or errored — never override a strict Gemini rejection!
      const uniqueKws = Array.from(
        new Set([
          ...(companyProfile.targetKeywords || []),
          'ai', 'agent', 'automation', 'react', 'node', 'python', 'full-stack', 'full stack',
          'next.js', 'llm', 'api', 'mvp', 'saas', 'cloud', 'software'
        ].map((k) => k.toLowerCase()))
      );

      for (let idx = 0; idx < candidateLeads.length; idx++) {
        if (newLeadsCount >= maxLeads) break;
        const candidate = candidateLeads[idx];
        if (!candidate || isFullTimeEmployeeJob(candidate)) continue;

        const text = `${candidate.title} ${candidate.description} ${(candidate.skillsRequired || []).join(' ')}`.toLowerCase();
        const matchedKws = uniqueKws.filter((kw) => text.includes(kw));
        if (matchedKws.length === 0) continue;

        const computedScore = Math.min(92, 68 + Math.min(18, matchedKws.length * 4) + (candidate.budget?.amount >= 500 ? 6 : 0));
        await Lead.create({
          ...candidate,
          companyId: targetCompanyId,
          postedAt: candidate.postedAt || new Date(),
          stage: 'discovered',
          matchScore: computedScore,
          matchReasoning: `Keyword fit (${matchedKws.slice(0, 4).join(', ')}). Run AI Prep after configuring Gemini for full vetting.`,
          activityLogs: [
            {
              action: 'Client Project Discovered',
              details: `Source: ${candidate.platform} • Keyword Fit: ${computedScore}%`
            }
          ]
        });
        savedIndices.add(idx);
        newLeadsCount++;
      }
    }

    return { success: true, newLeadsCount, candidateCount: candidateLeads.length, sourcesSummary, aiWarning };
  } catch (err) {
    console.error('[Scheduler] Lead Finder error:', err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Advances the tightened 3-touch follow-up cadence (Day 4 → Day 10 → Day 21)
 * and removes closed/expired uncontacted leads.
 */
export async function runCooldownTrackerTask(companyId = null) {
  try {
    const prunedCount = await pruneClosedLeads(companyId);

    const leadQuery = {
      stage: { $in: ['sent', 'cooldown'] },
      lastContactedAt: { $exists: true, $ne: null }
    };
    if (companyId) leadQuery.companyId = companyId;
    const leadsInCooldown = await Lead.find(leadQuery);

    let updatedCount = 0;
    let deletedClosedCount = prunedCount;
    const now = new Date();

    for (const lead of leadsInCooldown) {
      const daysSinceContact = Math.floor((now - new Date(lead.lastContactedAt)) / (1000 * 60 * 60 * 24));
      let leadUpdated = false;

      for (const followUp of lead.followUps || []) {
        if (followUp.status === 'pending') {
          const threshold = followUp.delayDays || 4;
          if (daysSinceContact >= threshold) {
            followUp.status = 'ready';
            lead.stage = 'cooldown';
            lead.activityLogs.push({
              action: 'Follow-Up Ready',
              details: `Follow-up "${followUp.stage}" (Day ${threshold}) is ready to review & send.`
            });
            leadUpdated = true;
            updatedCount++;
          }
        }
      }

      const allHandled =
        (lead.followUps || []).length > 0 &&
        lead.followUps.every((f) => f.status === 'sent' || f.status === 'skipped');

      if (((allHandled && daysSinceContact >= 45) || daysSinceContact >= 60) && !['replied', 'meeting', 'closed_won'].includes(lead.stage)) {
        await Lead.deleteOne({ _id: lead._id });
        deletedClosedCount++;
        continue;
      }

      if (leadUpdated) await lead.save();
    }

    return { success: true, updatedCount, deletedClosedCount };
  } catch (err) {
    console.error('[Scheduler] Follow-Up Tracker error:', err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Local-server node-cron initializer (on Vercel, /vercel.json crons invoke /api/cron/* instead).
 */
export async function initScheduler() {
  if (process.env.VERCEL) return;

  if (leadFinderJob) leadFinderJob.stop();
  if (cooldownJob) cooldownJob.stop();
  if (imapJob) imapJob.stop();

  leadFinderJob = cron.schedule('0 8 * * *', async () => {
    const companies = await Company.find().select('_id').lean();
    for (const co of companies) await runLeadFinderTask(co._id);
  });

  cooldownJob = cron.schedule('0 9 * * *', async () => {
    const companies = await Company.find().select('_id').lean();
    for (const co of companies) await runCooldownTrackerTask(co._id);
  });

  imapJob = cron.schedule('*/30 * * * *', async () => {
    try {
      const { syncImapReplies } = await import('./imapSyncService.js');
      await syncImapReplies();
    } catch (_) {}
  });

  console.log('[Scheduler] Local node-cron active (Lead Finder 08:00, Cooldown 09:00, IMAP every 30m).');
}
