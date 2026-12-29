import axios from 'axios';
import { BaseLeadSource } from './BaseLeadSource.js';

const CURRENCY_TO_USD = {
  USD: 1, EUR: 1.08, GBP: 1.27, AUD: 0.65, CAD: 0.73, SGD: 0.74,
  CHF: 1.12, INR: 0.012, AED: 0.27, SAR: 0.27, NZD: 0.60, HKD: 0.13,
  MYR: 0.22, PHP: 0.018, PKR: 0.0036, IDR: 0.000063, VND: 0.00004,
  THB: 0.029, BRL: 0.18, MXN: 0.055, NGN: 0.00065, ZAR: 0.055,
  TRY: 0.029, EGP: 0.02, BDT: 0.0085, JPY: 0.0065, KRW: 0.00072,
  CNY: 0.14, TWD: 0.031, PLN: 0.25, SEK: 0.095, NOK: 0.093, DKK: 0.145,
  CZK: 0.043, HUF: 0.0027, RON: 0.22, ARS: 0.001, CLP: 0.001, COP: 0.00024, PEN: 0.27
};

// Freelancer.com skill IDs for Software Architecture, Python, Node.js, Web Dev, Full Stack, Frontend, API, REST API, Automation, AI Chatbot, AI Dev, AI Integration, Mobile App Dev
const AGENCY_TECH_JOB_IDS = [13, 116, 500, 1031, 1087, 1088, 1093, 1977, 2703, 2917, 2986, 3375, 44];

const EXCLUDE_GIG_REGEX =
  /discussion participant|reseller|commission only|tutor|tutoring|coaching|logo design|content writer|ghostwriting|voiceover|translation|translator|tester de app|data entry|virtual assistant|illustrator|2d animation|3d house|revit|autocad|pcb layout|knx|sharepoint student|homework|assignment|academic|captcha|solve|tugas sekolah|skripsi|makalah|ujian|kuliah/i;

const AGENCY_BUILD_REGEX =
  /build|develop|platform|app|application|saas|mvp|api|backend|frontend|full stack|full-stack|integration|automation|ai|agent|llm|openai|claude|chatbot|portal|system|dashboard|marketplace|software|cloud|aws|python|react|node|flutter|next\.?js|django|fastapi|quotation request/i;

function computeUsdBudget(project) {
  const code = String(project.currency?.code || '').toUpperCase();
  const rate = CURRENCY_TO_USD[code];
  if (!rate) {
    return { usdMax: 0, usdMin: 0, originalCurrency: code || 'UNKNOWN' };
  }
  const rawMax = project.budget?.maximum || project.budget?.minimum || 0;
  const rawMin = project.budget?.minimum || 0;
  return {
    usdMax: Math.round(rawMax * rate),
    usdMin: Math.round(rawMin * rate),
    originalCurrency: code
  };
}

/**
 * Fetches live active client software/AI/MVP build projects from Freelancer.com's official API.
 * Uses the workspace's OAuth `freelancer-oauth-v1` token when configured for richer rate limits & client info.
 */
export class FreelancerApiAdapter extends BaseLeadSource {
  constructor() {
    super('Freelancer.com Official Projects API', 'freelancer');
  }

  async fetchRawLeads(options = {}) {
    const limit = options.limit || 15;
    const minFixedBudget = Number(options.minBudget) || 250;
    try {
      const jobsParam = AGENCY_TECH_JOB_IDS.map((id) => `jobs[]=${id}`).join('&');
      const url = `https://www.freelancer.com/api/projects/0.1/projects/active/?${jobsParam}&limit=80&full_description=true&job_details=true&user_details=true`;

      const headers = {};
      if (options.apiToken) {
        headers['freelancer-oauth-v1'] = options.apiToken;
      }

      const response = await axios.get(url, { headers, timeout: 10000 });
      const projects = response.data?.result?.projects || [];
      const users = response.data?.result?.users || {};

      const validProjects = [];
      const seenIds = new Set();

      for (const p of projects) {
        if (!p || !p.id || seenIds.has(p.id)) continue;
        if (p.deleted) continue;
        if (p.status && p.status !== 'active') continue;
        if (p.frontend_project_status && p.frontend_project_status !== 'open') continue;

        const { usdMax, usdMin } = computeUsdBudget(p);
        if (!usdMax && !usdMin) continue; // skip unknown currencies to avoid inflating micro-budgets
        const isHourly = p.type === 'hourly';

        if (isHourly && usdMax < 25 && usdMin < 25) continue;
        if (!isHourly && usdMax < Math.max(250, minFixedBudget)) continue;
        if (!isHourly && usdMax > 50000) continue; // drop obvious spam/misconfigured placeholders

        // Avoid ultra-crowded spam listings
        if (Number(p.bid_stats?.bid_count) > 100) continue;

        const skillNames = (p.jobs || []).map((j) => j.name).filter(Boolean);
        const combinedText = `${p.title || ''} ${p.description || ''} ${skillNames.join(' ')}`;
        if (EXCLUDE_GIG_REGEX.test(combinedText)) continue;
        if (!AGENCY_BUILD_REGEX.test(combinedText)) continue;

        const owner = p.owner_id ? users[p.owner_id] || users[String(p.owner_id)] : null;
        if (owner) p._owner = owner;

        seenIds.add(p.id);
        p._usdMax = usdMax;
        p._usdMin = usdMin;
        validProjects.push(p);
      }

      // Rank by payment-verified boost + fresh submitdate + viable budget
      validProjects.sort((a, b) => {
        const payA = a._owner?.status?.payment_verified ? 500 : 0;
        const payB = b._owner?.status?.payment_verified ? 500 : 0;
        const scoreA = payA + Math.min(2500, a._usdMax || 0) + (a.submitdate || 0) / 100000;
        const scoreB = payB + Math.min(2500, b._usdMax || 0) + (b.submitdate || 0) / 100000;
        return scoreB - scoreA;
      });

      return validProjects.slice(0, limit);
    } catch (err) {
      console.error('[FreelancerApiAdapter] Failed to fetch active projects:', err.response?.data?.message || err.message);
      return [];
    }
  }

  normalizeLead(rawItem) {
    const { usdMax, usdMin } = computeUsdBudget(rawItem);
    const budgetAmount = usdMax || usdMin || 0;
    const budgetType = rawItem.type === 'hourly' ? 'hourly' : 'fixed';
    const skills = (rawItem.jobs || []).map((j) => j.name).filter(Boolean).slice(0, 8);
    const owner = rawItem._owner || {};
    const ownerName = owner.public_name || owner.username || 'Project Client';
    const ownerCountry = owner.location?.country?.name || rawItem.currency?.country || 'Global';
    const paymentVerified = Boolean(owner.status?.payment_verified);
    const bidCount = rawItem.bid_stats?.bid_count;

    const seoUrl = rawItem.seo_url ? `https://www.freelancer.com/projects/${rawItem.seo_url}` : '';
    const postedAt = rawItem.submitdate ? new Date(rawItem.submitdate * 1000) : new Date();
    const cleanTitle = (rawItem.title || 'Untitled Software Build Project').replace(/\s*--\s*\d+/g, '').trim();

    const meta = [
      bidCount !== undefined ? `${bidCount} bids` : '',
      paymentVerified ? 'Payment Verified' : ''
    ]
      .filter(Boolean)
      .join(' • ');
    const baseDesc = rawItem.description || rawItem.preview_description || cleanTitle;

    return {
      externalId: `freelancer_${rawItem.id}`,
      platform: 'freelancer',
      title: cleanTitle,
      description: meta ? `${baseDesc}\n\n[${meta}]` : baseDesc,
      sourceUrl: seoUrl || `https://www.freelancer.com/projects/${rawItem.id}`,
      postedAt,
      createdAt: postedAt,
      clientInfo: {
        name: ownerName,
        company: paymentVerified ? 'Verified Freelancer Client' : 'Freelancer Client',
        location: ownerCountry,
        email: '',
        website: ''
      },
      budget: {
        amount: Math.round(budgetAmount),
        currency: 'USD',
        type: budgetType
      },
      skillsRequired: skills.length > 0 ? skills : ['Software Development', 'Full-Stack', 'AI']
    };
  }
}
