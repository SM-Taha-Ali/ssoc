import axios from 'axios';
import { FounderProspect } from '../models/FounderProspect.js';
import { CompanyProfile } from '../models/CompanyProfile.js';
import { IntegrationConfig } from '../models/IntegrationConfig.js';
import { batchGenerateFounderOutreach, generateSingleFounderOutreach } from './geminiService.js';

/**
 * Concise, zero-fluff fallback used ONLY when Gemini is unavailable / key missing.
 */
export function buildSmartFounderOutreachFallback(founder, companyProfile = {}) {
  const firstName = (founder.name || 'there').split(' ')[0];
  const senderName = companyProfile.senderName || companyProfile.name || 'Team';
  const company = founder.company && founder.company !== 'Stealth / Tech Startup' ? founder.company : 'your product';
  const contextLine = founder.signal
    ? `Saw your work on ${founder.signal.replace(/^Building at [^:]+:\s*/i, '').slice(0, 90)}.`
    : `Saw what you're building at ${company}.`;

  const outreachMessage = `Hi ${firstName},\n\n${contextLine}\n\nWe work with startup founders on scoped AI/automation and full-stack engineering sprints—no full-time hire overhead. If there's a backlog build or AI workflow at ${company} you'd like knocked out, happy to share a quick milestone estimate.\n\nWorth a brief reply?\n\n${senderName}`;

  const connectionNote = `Hi ${firstName} — saw what you're building at ${company}. We help founders ship scoped AI & full-stack sprints without full-time overhead. Happy to connect. - ${senderName}`.slice(0, 240);

  return {
    matchScore: founder.matchScore || 85,
    matchReasoning:
      founder.matchReasoning ||
      `Verified ${founder.role || 'Founder'} at ${company} with a public LinkedIn profile.`,
    outreachMessage,
    connectionNote,
    emailSubject: `quick question on ${company}`
  };
}

const EXCLUDED_NON_STARTUP_COMPANIES =
  /\b(microsoft|google|meta|facebook|amazon|aws|apple|netflix|uber|airbnb|stripe|shopify|atlassian|elastic|oracle|ibm|intel|nvidia|amd|salesforce|adobe|cisco|vmware|redhat|red hat|zoom|toptal|proxify|accenture|deloitte|infosys|tcs|wipro|cognizant|capgemini|university|college|institute|school|student|freelance|self-employed|none|n\/a|building|learning|studying|open source|opensource|personal|independent|consulting|stealth)\b/i;

export function isVerifiedStartupFounder(candidate) {
  if (!candidate) return false;
  const name = (candidate.name || '').trim();
  const company = (candidate.company || '').trim();
  const linkedinUrl = (candidate.linkedinUrl || '').trim();

  if (!name || !name.includes(' ')) return false;
  if (/leadership|founder\s*\(|hiring\s+lead|team|admin|unknown|^mr\s+/i.test(name)) return false;
  if (!linkedinUrl.includes('linkedin.com/in/') || linkedinUrl.includes('/search/results/')) return false;
  if (!company || company.length < 3 || EXCLUDED_NON_STARTUP_COMPANIES.test(company)) return false;
  if (company.toLowerCase() === name.toLowerCase()) return false;

  return true;
}

/**
 * Discovers REAL verified Startup Founders via GitHub User Search + Social Accounts API.
 * Strictly requires a verified personal `https://www.linkedin.com/in/...` profile URL.
 */
async function discoverFromGitHubFounders(keywords = 'AI SaaS', limit = 10) {
  const results = [];
  try {
    const queries = [
      `founder ${keywords}`,
      'founder AI SaaS',
      'co-founder CTO AI'
    ];
    const seenLogins = new Set();
    const candidateUsers = [];

    for (const q of queries) {
      if (candidateUsers.length >= 20) break;
      try {
        const searchRes = await axios.get(
          `https://api.github.com/search/users?q=${encodeURIComponent(q)}&per_page=10`,
          {
            headers: {
              'User-Agent': 'SSOC-Founder-Scout',
              Accept: 'application/vnd.github+json'
            },
            timeout: 7000
          }
        );
        for (const item of searchRes.data?.items || []) {
          if (item.type === 'User' && !seenLogins.has(item.login)) {
            seenLogins.add(item.login);
            candidateUsers.push(item.login);
          }
        }
      } catch (err) {
        console.warn('[FounderScout] GitHub search notice:', err.response?.status || err.message);
      }
    }

    const detailed = await Promise.all(
      candidateUsers.slice(0, 16).map(async (login) => {
        try {
          const [uRes, sRes] = await Promise.all([
            axios.get(`https://api.github.com/users/${login}`, {
              headers: { 'User-Agent': 'SSOC-Founder-Scout', Accept: 'application/vnd.github+json' },
              timeout: 6000
            }),
            axios.get(`https://api.github.com/users/${login}/social_accounts`, {
              headers: { 'User-Agent': 'SSOC-Founder-Scout', Accept: 'application/vnd.github+json' },
              timeout: 6000
            })
          ]);
          return { user: uRes.data, socials: Array.isArray(sRes.data) ? sRes.data : [] };
        } catch (_) {
          return null;
        }
      })
    );

    for (const entry of detailed) {
      if (!entry?.user) continue;
      const { user, socials } = entry;
      const bio = (user.bio || '').trim();
      const fullName = (user.name || '').trim();

      if (!fullName || !fullName.includes(' ')) continue;
      if (!/\b(founder|co-founder|cofounder|ceo|cto)\b/i.test(bio)) continue;

      const linkedinSocial = socials.find((s) => (s.url || '').includes('linkedin.com/in/'));
      const blogLinkedin = user.blog && user.blog.includes('linkedin.com/in/') ? user.blog : '';
      const rawLinkedinUrl = (linkedinSocial?.url || blogLinkedin || '').trim();
      if (!rawLinkedinUrl || !rawLinkedinUrl.includes('linkedin.com/in/')) continue;

      const twitterSocial = socials.find((s) => (s.url || '').includes('twitter.com') || (s.url || '').includes('x.com'));
      const twitterUrl = twitterSocial?.url || (user.twitter_username ? `https://x.com/${user.twitter_username}` : '');

      let company = (user.company || '').replace(/^@/, '').split(/[|,;/]/)[0].trim();
      if (!company && bio) {
        const atMatch =
          bio.match(/(?:Founder|Co-founder|CEO|CTO|Building)\s+(?:at|of|@)?\s*@?([A-Z][A-Za-z0-9._-]{2,25})/i) ||
          bio.match(/@([A-Za-z0-9._-]{3,25})/);
        if (atMatch) company = atMatch[1];
      }

      if (!company || EXCLUDED_NON_STARTUP_COMPANIES.test(company) || EXCLUDED_NON_STARTUP_COMPANIES.test(bio)) {
        continue;
      }

      let role = 'Founder & CTO';
      if (/\bceo\b/i.test(bio)) role = 'Founder & CEO';
      else if (/\bco-?founder\b/i.test(bio) && /\bcto\b/i.test(bio)) role = 'Co-Founder & CTO';
      else if (/\bco-?founder\b/i.test(bio)) role = 'Co-Founder';

      const candidate = {
        externalId: `gh_founder_${user.id}`,
        name: fullName,
        role,
        company,
        platform: 'linkedin',
        linkedinUrl: rawLinkedinUrl,
        twitterUrl,
        githubUrl: user.html_url,
        companyUrl: user.blog && !user.blog.includes('linkedin.com') ? (user.blog.startsWith('http') ? user.blog : `https://${user.blog}`) : '',
        profileUrl: rawLinkedinUrl,
        email: user.email || '',
        location: user.location || 'Remote / Global',
        industry: 'AI & B2B SaaS',
        signal: `Building at ${company}: ${bio.slice(0, 145)}`,
        bio: `${bio}. Public repos: ${user.public_repos || 0}. Followers: ${user.followers || 0}.`,
        tags: ['Verified LinkedIn', role],
        matchScore: 88,
        postedAt: user.updated_at ? new Date(user.updated_at) : new Date()
      };

      if (isVerifiedStartupFounder(candidate)) results.push(candidate);
      if (results.length >= limit) break;
    }
  } catch (err) {
    console.warn('[FounderScout] GitHub founder discovery notice:', err.message);
  }
  return results;
}

/**
 * Discovers real verified Startup Founders via Apollo.io using the current `X-Api-Key` header auth.
 */
async function discoverFromApollo(apiKey, keywords = ['AI', 'SaaS'], limit = 10) {
  if (!apiKey) return [];
  try {
    const response = await axios.post(
      'https://api.apollo.io/api/v1/mixed_people/search',
      {
        q_organization_keyword_tags: Array.isArray(keywords) ? keywords : [keywords],
        person_titles: ['Founder', 'Co-Founder', 'CEO', 'CTO'],
        page: 1,
        per_page: limit
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache',
          'X-Api-Key': apiKey
        },
        timeout: 9000
      }
    );

    const people = response.data?.people || [];
    const results = [];
    for (const p of people) {
      const company = (p.organization?.name || '').trim();
      const linkedinUrl = (p.linkedin_url || '').trim();
      const fullName = (p.name || `${p.first_name || ''} ${p.last_name || ''}`).trim();

      const candidate = {
        externalId: `apollo_founder_${p.id || `${fullName}_${company}`}`,
        name: fullName,
        role: p.title || 'Founder & CEO',
        company,
        platform: 'apollo',
        linkedinUrl,
        twitterUrl: p.twitter_url || '',
        companyUrl: p.organization?.website_url || '',
        profileUrl: linkedinUrl,
        email: p.email && !String(p.email).includes('email_not_unlocked') ? p.email : '',
        location: [p.city, p.state, p.country].filter(Boolean).join(', ') || 'Remote',
        industry: p.organization?.industry || 'Software & AI',
        signal: `${p.title || 'Founder'} at ${company}${p.headline ? ` — ${p.headline}` : ''}`,
        bio: p.headline || `${p.title} at ${company}.`,
        tags: ['Apollo Verified', p.title || 'Founder'],
        matchScore: 91,
        postedAt: new Date()
      };

      if (isVerifiedStartupFounder(candidate)) results.push(candidate);
    }
    return results;
  } catch (err) {
    console.warn('[FounderScout] Apollo discovery error:', err.response?.data?.message || err.message);
    return [];
  }
}

export async function purgeFakeFoundersForCompany(companyId) {
  try {
    const query = companyId ? { companyId } : {};
    const result = await FounderProspect.deleteMany({
      ...query,
      $or: [
        { name: { $regex: /Leadership|Founder\s*\(|Hiring Lead/i } },
        { linkedinUrl: { $regex: /\/search\/results\//i } },
        { linkedinUrl: { $not: /linkedin\.com\/in\//i } },
        { company: { $regex: /\b(Zoom|Microsoft|Google|Meta|Amazon|Elastic|OutcomeSchool|2005Labs|MDFT)\b/i } }
      ]
    });
    return result.deletedCount || 0;
  } catch (err) {
    console.warn('[FounderScout] Purge fake founders error:', err.message);
    return 0;
  }
}

/**
 * Discovers REAL live founders only — zero hardcoded static pools or fabricated timestamps.
 * Returns clear warning message if Apollo isn't configured or GitHub rate-limits.
 */
export async function discoverFoundersForCompany(companyId, options = {}) {
  const keywords = options.keywords || 'AI Automation SaaS';

  if (options.reset) {
    await FounderProspect.deleteMany({ companyId });
  } else {
    await purgeFakeFoundersForCompany(companyId);
  }

  let companyProfile = await CompanyProfile.findOne({ companyId });
  if (!companyProfile) companyProfile = await CompanyProfile.create({ companyId });

  let config = await IntegrationConfig.findOne({ companyId });
  if (!config) config = await IntegrationConfig.create({ companyId });

  const apolloKey = config.apolloApiKey || process.env.APOLLO_API_KEY;
  const geminiKey = config.geminiApiKey || process.env.GEMINI_API_KEY;

  const [ghFounders, apolloFounders] = await Promise.all([
    discoverFromGitHubFounders(keywords, 10),
    discoverFromApollo(apolloKey, companyProfile.targetKeywords || [keywords], 10)
  ]);

  const allRaw = [...apolloFounders, ...ghFounders].filter(isVerifiedStartupFounder);

  if (allRaw.length === 0) {
    return {
      addedCount: 0,
      totalAttempted: 0,
      notice: apolloKey
        ? 'No new verified founders returned (GitHub may be rate-limiting unauthenticated requests).'
        : 'No live founders returned. Configure your Apollo.io API key in Settings → Lead Sources for reliable verified founder discovery, or add LinkedIn URLs directly.'
    };
  }

  const newCandidates = [];
  const seenExternalIds = new Set();
  const seenLinkedinUrls = new Set();
  const seenNames = new Set();

  for (const candidate of allRaw) {
    const normLi = candidate.linkedinUrl.toLowerCase().replace(/\/+$/, '');
    const normName = candidate.name.toLowerCase().trim();
    if (!candidate.externalId || seenExternalIds.has(candidate.externalId) || seenLinkedinUrls.has(normLi) || seenNames.has(normName)) {
      continue;
    }
    seenExternalIds.add(candidate.externalId);
    seenLinkedinUrls.add(normLi);
    seenNames.add(normName);

    const exists = await FounderProspect.findOne({
      companyId,
      $or: [{ externalId: candidate.externalId }, { linkedinUrl: candidate.linkedinUrl }, { name: candidate.name }]
    })
      .select('_id')
      .lean();

    if (!exists) newCandidates.push(candidate);
    if (newCandidates.length >= 14) break;
  }

  if (newCandidates.length === 0) {
    return { addedCount: 0, totalAttempted: allRaw.length };
  }

  let aiResults = [];
  let aiWarning = null;
  if (geminiKey) {
    try {
      aiResults = await batchGenerateFounderOutreach(
        newCandidates,
        companyProfile,
        geminiKey,
        config.geminiModel,
        config.geminiThinkingLevel
      );
    } catch (err) {
      aiWarning = `AI outreach generation failed (${err.message}); used concise baseline templates.`;
      console.warn('[FounderScout]', aiWarning);
    }
  } else {
    aiWarning = 'Gemini API key not configured; used concise baseline templates.';
  }

  const aiMap = new Map();
  for (const item of aiResults) {
    if (typeof item.id === 'number') aiMap.set(item.id, item);
  }

  let addedCount = 0;
  for (let i = 0; i < newCandidates.length; i++) {
    const raw = newCandidates[i];
    const ai = aiMap.get(i);
    const fallback = buildSmartFounderOutreachFallback(raw, companyProfile);

    try {
      await FounderProspect.create({
        ...raw,
        companyId,
        matchScore: ai?.matchScore || raw.matchScore || fallback.matchScore,
        matchReasoning: ai?.matchReasoning || fallback.matchReasoning,
        outreachMessage: ai?.outreachMessage || fallback.outreachMessage,
        connectionNote: ai?.connectionNote || fallback.connectionNote,
        emailSubject: ai?.emailSubject || fallback.emailSubject,
        status: 'discovered'
      });
      addedCount++;
    } catch (_) {}
  }

  return { addedCount, totalAttempted: allRaw.length, aiWarning };
}

/**
 * Regenerates a single Founder's outreach message with Gemini Helium (Medium).
 * Surfaces real Gemini errors instead of silently returning generic copy.
 */
export async function regenerateFounderOutreachForProspect(founder, companyId, customAngle = '') {
  const companyProfile = (await CompanyProfile.findOne({ companyId })) || {};
  const config = (await IntegrationConfig.findOne({ companyId })) || {};
  const apiKey = config.geminiApiKey || process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return buildSmartFounderOutreachFallback(founder, companyProfile);
  }

  const generated = await generateSingleFounderOutreach(
    founder,
    companyProfile,
    customAngle,
    apiKey,
    config.geminiModel,
    config.geminiThinkingLevel
  );
  if (!generated?.outreachMessage) {
    throw new Error('Gemini did not return an outreach message. Please retry.');
  }
  return generated;
}
