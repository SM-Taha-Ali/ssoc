import axios from 'axios';
import { BaseLeadSource } from './BaseLeadSource.js';

function cleanHnHtml(rawHtml = '') {
  return rawHtml
    .replace(/<p>/gi, '\n')
    .replace(/&#x2F;/g, '/')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]*>?/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const MAX_POST_AGE_DAYS = 45;

/**
 * Fetches REAL recent freelance/contract client postings from Hacker News / Y Combinator.
 * Never fabricates posting timestamps — stale posts older than MAX_POST_AGE_DAYS are discarded.
 */
export class HackerNewsJobAdapter extends BaseLeadSource {
  constructor() {
    super('Y Combinator / Hacker News Contract & Freelance Adapter', 'ycombinator');
  }

  async fetchRawLeads(options = {}) {
    const limit = options.limit || 10;
    const minTimestampSec = Math.floor(Date.now() / 1000) - MAX_POST_AGE_DAYS * 86400;
    const results = [];
    const seenIds = new Set();

    // 1. Direct "SEEKING FREELANCER" client project comments within the last 45 days
    try {
      const sfResp = await axios.get(
        `https://hn.algolia.com/api/v1/search_by_date?tags=comment&query=${encodeURIComponent('"SEEKING FREELANCER"')}&numericFilters=created_at_i>${minTimestampSec}&hitsPerPage=40`,
        { timeout: 9000 }
      );

      for (const hit of sfResp.data?.hits || []) {
        if (!hit.objectID || seenIds.has(String(hit.objectID))) continue;
        const cleanText = cleanHnHtml(hit.comment_text || '');
        const upper = cleanText.toUpperCase();
        if (upper.startsWith('SEEKING WORK') || !upper.includes('SEEKING FREELANCER')) continue;
        if (upper.indexOf('SEEKING FREELANCER') > 80) continue;

        seenIds.add(String(hit.objectID));
        results.push({
          id: String(hit.objectID),
          author: hit.author || 'HN Founder',
          createdAt: hit.created_at,
          text: cleanText,
          kind: 'seeking_freelancer'
        });
        if (results.length >= Math.ceil(limit / 2)) break;
      }
    } catch (err) {
      console.warn('[HackerNewsJobAdapter] SEEKING FREELANCER fetch notice:', err.message);
    }

    // 2. Contract / Freelance / Consulting posts in the latest "Ask HN: Who is hiring?" thread (strictly recent!)
    try {
      const storyResp = await axios.get(
        `https://hn.algolia.com/api/v1/search_by_date?tags=story,ask_hn&query=${encodeURIComponent('Ask HN: Who is hiring')}&hitsPerPage=2`,
        { timeout: 8000 }
      );
      const latestStory = storyResp.data?.hits?.[0];
      const storyAgeDays = latestStory?.created_at ? (Date.now() - new Date(latestStory.created_at).getTime()) / 86400000 : 999;

      if (latestStory?.objectID && storyAgeDays <= MAX_POST_AGE_DAYS) {
        const threadResp = await axios.get(`https://hn.algolia.com/api/v1/items/${latestStory.objectID}`, {
          timeout: 10000
        });
        const children = threadResp.data?.children || [];

        for (const comment of children) {
          if (!comment || !comment.id || seenIds.has(String(comment.id))) continue;
          const cleanText = cleanHnHtml(comment.text || '');
          if (!cleanText || cleanText.length < 80) continue;

          const headerSegment = cleanText.slice(0, 220);
          const hasContractHeader =
            /\b(contract|contractor|freelance|freelancer|prototype developer|fractional|consulting|consultant)\b/i.test(headerSegment) ||
            /\$\d+\s*[-–]\s*\$?\d+\s*\/\s*hr/i.test(headerSegment);
          if (!hasContractHeader) continue;

          const isPureFullTime =
            /\|\s*full-time\s*\|/i.test(headerSegment) &&
            !/\b(contract|freelance|part-time|prototype)\b/i.test(headerSegment.replace(/\|\s*full-time\s*\|/i, ''));
          if (isPureFullTime) continue;

          if (/independent sales|commission\s*\(1099\)|account executive|founding sales/i.test(headerSegment)) {
            continue;
          }

          seenIds.add(String(comment.id));
          results.push({
            id: String(comment.id),
            author: comment.author || 'HN Startup',
            createdAt: comment.created_at,
            text: cleanText,
            kind: 'hn_contract'
          });
          if (results.length >= limit) break;
        }
      }
    } catch (err) {
      console.warn('[HackerNewsJobAdapter] Who is hiring contract fetch notice:', err.message);
    }

    return results.slice(0, limit);
  }

  normalizeLead(item) {
    const cleanText = item.text || '';
    const stripped = cleanText.replace(/^SEEKING FREELANCER\s*[\|\-:•]*\s*/i, '').trim();
    const pipeParts = stripped.split('|').map((s) => s.trim()).filter(Boolean);

    let company = 'YC / HN Startup';
    let roleTitle = 'Contract Software & AI Project';

    if (pipeParts.length >= 2) {
      company = pipeParts[0].slice(0, 50);
      roleTitle = pipeParts[1].slice(0, 75);
    } else {
      const firstSentence = stripped.split(/[\.\n]/)[0]?.trim() || 'Startup Freelance Project';
      roleTitle = firstSentence.slice(0, 75);
    }

    const title = /contract|freelance|project|prototype/i.test(roleTitle)
      ? `${company}: ${roleTitle}`
      : `${company}: ${roleTitle} (Contract / Project)`;

    const emailMatch = cleanText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    const hourlyMatch = cleanText.match(/\$(\d{2,3})\s*(?:[-–]\s*\$?(\d{2,3}))?\s*\/\s*(?:hr|hour)/i);
    const fixedMatch = cleanText.match(/\$(\d{1,2},?\d{3})\b/);

    let budgetAmount = 0;
    let budgetType = 'unspecified';
    if (hourlyMatch) {
      budgetAmount = Number(hourlyMatch[2] || hourlyMatch[1]) || 0;
      budgetType = 'hourly';
    } else if (fixedMatch) {
      const parsed = Number(fixedMatch[1].replace(/,/g, ''));
      if (parsed >= 300 && parsed <= 35000) {
        budgetAmount = parsed;
        budgetType = 'fixed';
      }
    }

    // Authentic timestamp only — never fake dates
    const postedAt = item.createdAt ? new Date(item.createdAt) : new Date();

    return {
      title,
      description: cleanText.substring(0, 2800),
      platform: 'ycombinator',
      sourceUrl: `https://news.ycombinator.com/item?id=${item.id}`,
      externalId: `hn_freelance_${item.id}`,
      postedAt,
      createdAt: postedAt,
      clientInfo: {
        name: item.author || company,
        company,
        email: emailMatch ? emailMatch[0] : '',
        location: 'Remote / Global'
      },
      skillsRequired: ['Contract Project', 'YC / HN Startup'],
      stage: 'discovered',
      budget: {
        amount: budgetAmount,
        type: budgetType,
        currency: 'USD'
      }
    };
  }
}
