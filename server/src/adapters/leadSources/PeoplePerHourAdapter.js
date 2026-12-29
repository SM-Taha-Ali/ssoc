import axios from 'axios';
import { BaseLeadSource } from './BaseLeadSource.js';

const PPH_CATEGORY_URLS = [
  'https://www.peopleperhour.com/freelance-jobs/artificial-intelligence',
  'https://www.peopleperhour.com/freelance-jobs/technology-programming'
];

const EXCLUDE_REGEX =
  /logo design|shopify.*natal chart|astrology|content writer|ghostwriting|voiceover|translation|data entry|virtual assistant|illustrator|homework|assignment|academic|tutor|tutoring|wedding|video edit|tiktok|instagram reels/i;

const TECH_BUILD_REGEX =
  /build|develop|website|web app|mobile app|app|saas|mvp|api|backend|frontend|full stack|full-stack|integration|automation|ai|agent|llm|openai|claude|chatbot|python|react|node|next\.?js|django|fastapi|flask|flutter|wordpress|shopify|crm|erp|dashboard|portal|database|cloud|aws|docker|script|log analyzer|consultant|migration|bug|fix|software/i;

/**
 * Extracts embedded SSR `entities.projects` JSON object from PeoplePerHour category HTML using brace matching.
 */
function extractProjectsFromHtml(html) {
  if (!html || typeof html !== 'string') return [];
  const marker = '"entities":{"projects":';
  const start = html.indexOf(marker);
  if (start === -1) return [];

  const objStart = html.indexOf('{', start + marker.length);
  if (objStart === -1) return [];

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = objStart; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const jsonStr = html.slice(objStart, i + 1);
        try {
          const parsed = JSON.parse(jsonStr);
          return Object.values(parsed)
            .map((entry) => entry?.attributes)
            .filter(Boolean);
        } catch (_) {
          return [];
        }
      }
    }
  }
  return [];
}

/**
 * Fetches live open AI, Software, and Web/App client projects from PeoplePerHour's public SSR JSON state.
 * Preserves authentic posting timestamps, USD-converted budgets, proposal counts, and client metadata.
 */
export class PeoplePerHourAdapter extends BaseLeadSource {
  constructor() {
    super('PeoplePerHour Live Client Projects', 'peopleperhour');
  }

  async fetchRawLeads(options = {}) {
    const limit = options.limit || 12;
    const minBudget = Number(options.minBudget) || 200;
    const seenIds = new Set();
    const collected = [];

    const responses = await Promise.allSettled(
      PPH_CATEGORY_URLS.map((url) =>
        axios.get(url, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9'
          },
          timeout: 10000
        })
      )
    );

    for (const r of responses) {
      if (r.status !== 'fulfilled') {
        console.warn('[PeoplePerHourAdapter] Category fetch notice:', r.reason?.message);
        continue;
      }
      const projects = extractProjectsFromHtml(r.value?.data);
      for (const p of projects) {
        if (!p.proj_id || seenIds.has(p.proj_id)) continue;
        // Strictly open, live client projects (never closed or under moderation)
        if (p.open === false || (p.item_state && p.item_state !== 'open') || p.underModeration) continue;

        const budgetUsd = Math.round(Number(p.budget_converted || p.budget || 0));
        const isHourly = p.project_type && p.project_type !== 'fixed_price';
        if (budgetUsd > 0 && !isHourly && budgetUsd < minBudget) continue;
        if (budgetUsd > 0 && isHourly && budgetUsd < 20) continue;

        // Skip hyper-saturated projects where bidding ROI is awful
        if (Number(p.proposalCount) > 85) continue;

        const title = String(p.title || '').trim();
        const desc = String(p.proj_desc || '').trim();
        const combined = `${title} ${desc} ${p.sub_category?.subcate_name || ''}`;
        if (!title || EXCLUDE_REGEX.test(combined)) continue;
        if (!TECH_BUILD_REGEX.test(combined)) continue;

        seenIds.add(p.proj_id);
        collected.push(p);
      }
    }

    // Sort by newest real posting date first, then higher USD budget
    collected.sort((a, b) => {
      const timeA = a.posted_dt ? new Date(String(a.posted_dt).replace(' ', 'T') + 'Z').getTime() : 0;
      const timeB = b.posted_dt ? new Date(String(b.posted_dt).replace(' ', 'T') + 'Z').getTime() : 0;
      if (timeB !== timeA) return timeB - timeA;
      return (Number(b.budget_converted) || 0) - (Number(a.budget_converted) || 0);
    });

    return collected.slice(0, limit);
  }

  normalizeLead(raw) {
    const budgetUsd = Math.round(Number(raw.budget_converted || raw.budget || 0));
    const isHourly = raw.project_type && raw.project_type !== 'fixed_price';
    const rawPosted = raw.posted_dt ? new Date(String(raw.posted_dt).replace(' ', 'T') + 'Z') : new Date();
    const postedAt = Number.isNaN(rawPosted.getTime()) ? new Date() : rawPosted;

    const client = raw.client || {};
    const location = [client.city, client.country].filter(Boolean).join(', ') || 'Remote / Global';
    const skills = [raw.category?.cate_name, raw.sub_category?.subcate_name].filter(Boolean);
    const metaSuffix = [
      raw.proposalCount !== undefined ? `${raw.proposalCount} proposals` : '',
      raw.duration ? `Duration: ${raw.duration}` : '',
      client.verified === '1' ? 'Client Verified' : ''
    ]
      .filter(Boolean)
      .join(' • ');

    const desc = String(raw.proj_desc || raw.title || '').replace(/\s+\n/g, '\n').trim();

    return {
      externalId: `pph_${raw.proj_id}`,
      platform: 'peopleperhour',
      title: String(raw.title || 'PeoplePerHour Project').trim(),
      description: metaSuffix ? `${desc}\n\n[${metaSuffix}]` : desc,
      sourceUrl: raw.url || `https://www.peopleperhour.com/freelance-jobs`,
      postedAt,
      createdAt: postedAt,
      clientInfo: {
        name: client.shortName || client.public_name || 'Project Client',
        company: client.verified === '1' ? 'Verified PPH Client' : 'PeoplePerHour Client',
        email: '',
        location,
        website: ''
      },
      budget: {
        amount: budgetUsd,
        currency: 'USD',
        type: isHourly ? 'hourly' : 'fixed'
      },
      skillsRequired: skills.length ? skills : ['Freelance Project'],
      stage: 'discovered'
    };
  }
}
