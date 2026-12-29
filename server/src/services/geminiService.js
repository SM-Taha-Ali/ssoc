import { GoogleGenAI, ThinkingLevel } from '@google/genai';

export const DEFAULT_GEMINI_MODEL = 'gemini-helium';
export const DEFAULT_THINKING_LEVEL = 'medium';

export const SUPPORTED_GEMINI_MODELS = [
  { id: 'gemini-helium', label: 'Gemini Helium', description: 'Recommended default — fast, sharp reasoning & low token waste' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', description: 'Fallback workhorse model' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', description: 'Lowest-cost high-throughput fallback' }
];

const MODEL_ALIASES = {
  'gemini helium': 'gemini-helium',
  'gemini helium (medium)': 'gemini-helium',
  'gemini-helium': 'gemini-helium',
  'gemini-helium-medium': 'gemini-helium',
  'gemini 3.8 flash': 'gemini-3.8-flash',
  'gemini-3.8-flash': 'gemini-3.8-flash',
  'gemini 3.7 flash': 'gemini-3.8-flash',
  'gemini-3.7-flash': 'gemini-3.8-flash',
  'gemini 3.5 flash lite': 'gemini-3.5-flash-lite',
  'gemini-3.5-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash': 'gemini-2.5-flash'
};

const THINKING_LEVEL_MAP = {
  minimal: ThinkingLevel.MINIMAL,
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH
};

/**
 * Normalizes legacy display names or model keys into canonical Gemini API model IDs.
 */
export function resolveGeminiModelName(modelName) {
  if (!modelName) return DEFAULT_GEMINI_MODEL;
  const lower = String(modelName).trim().toLowerCase();
  if (MODEL_ALIASES[lower]) return MODEL_ALIASES[lower];
  if (lower.includes('helium')) return 'gemini-helium';
  if (lower.includes('3.5') || lower.includes('lite')) return 'gemini-3.5-flash-lite';
  if (lower.includes('3.8') || lower.includes('3.7')) return 'gemini-3.8-flash';
  if (lower.includes('2.5')) return 'gemini-2.5-flash';
  return DEFAULT_GEMINI_MODEL;
}

export function resolveThinkingLevel(level) {
  const lower = String(level || DEFAULT_THINKING_LEVEL).trim().toLowerCase();
  return THINKING_LEVEL_MAP[lower] ? lower : DEFAULT_THINKING_LEVEL;
}

export function getCandidateModelChain(targetModel) {
  const primary = resolveGeminiModelName(targetModel);
  const fallbacks = ['gemini-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
  return [primary, ...fallbacks].filter((v, i, a) => a.indexOf(v) === i);
}

/**
 * Extracts and parses valid JSON from LLM string output, tolerating markdown fences.
 */
function cleanAndParseJSON(text) {
  if (!text || typeof text !== 'string') {
    throw new Error('Empty response received from Gemini.');
  }
  const trimmed = text.trim();
  try {
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      return JSON.parse(trimmed);
    }
    const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    if (fence && fence[1]) {
      return JSON.parse(fence[1].trim());
    }
    const firstBrace = trimmed.search(/[\{\[]/);
    const lastBrace = Math.max(trimmed.lastIndexOf('}'), trimmed.lastIndexOf(']'));
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.substring(firstBrace, lastBrace + 1));
    }
    throw new Error('No valid JSON block detected in response.');
  } catch (err) {
    console.error('[Gemini JSON Parse Error]:', err.message, 'Snippet:', trimmed.slice(0, 300));
    throw err;
  }
}

function buildCompanyContext(companyProfile = {}) {
  const parts = [
    `Agency Name: ${companyProfile.name || 'Agency'}`,
    companyProfile.tagline ? `Tagline: ${companyProfile.tagline}` : '',
    companyProfile.valueProposition ? `Value Proposition: ${companyProfile.valueProposition}` : '',
    companyProfile.targetServices?.length ? `Services: ${companyProfile.targetServices.join('; ')}` : '',
    companyProfile.coreStrengths?.length ? `Core Strengths: ${companyProfile.coreStrengths.join('; ')}` : '',
    companyProfile.targetKeywords?.length ? `Tech Stack: ${companyProfile.targetKeywords.join(', ')}` : '',
    companyProfile.caseStudies ? `Verified Case Studies / Proof:\n${companyProfile.caseStudies.slice(0, 1400)}` : '',
    companyProfile.websiteData?.rawTextSummary && !companyProfile.websiteData.rawTextSummary.startsWith('Could not fetch')
      ? `Website Context:\n${companyProfile.websiteData.rawTextSummary.slice(0, 900)}`
      : '',
    companyProfile.upworkData?.rawTextSummary && !companyProfile.upworkData.rawTextSummary.includes('registered at:')
      ? `Upwork / Freelance Profile:\n${companyProfile.upworkData.rawTextSummary.slice(0, 800)}`
      : '',
    companyProfile.linkedinData?.rawTextSummary && !companyProfile.linkedinData.rawTextSummary.includes('registered at:')
      ? `LinkedIn Positioning:\n${companyProfile.linkedinData.rawTextSummary.slice(0, 700)}`
      : '',
    companyProfile.calendarLink ? `Booking Link: ${companyProfile.calendarLink}` : '',
    companyProfile.minBudget ? `Minimum Project Budget: $${companyProfile.minBudget}` : ''
  ];
  return parts.filter(Boolean).join('\n');
}

/**
 * Executes a Gemini request via @google/genai with configured model + thinkingLevel (default: gemini-helium / medium).
 */
async function executeGeminiPrompt(apiKeyOverride, modelNameOverride, prompt, options = {}) {
  const apiKey = apiKeyOverride || process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('Gemini API Key is not configured. Add it in Settings → Gemini AI Engine.');
  }

  const ai = new GoogleGenAI({ apiKey });
  const targetModel = resolveGeminiModelName(modelNameOverride || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL);
  const thinkingKey = resolveThinkingLevel(options.thinkingLevel || process.env.GEMINI_THINKING_LEVEL || DEFAULT_THINKING_LEVEL);
  const candidateModels = options.disableFallback ? [targetModel] : getCandidateModelChain(targetModel);
  const expectJson = options.json !== false;

  let lastError = null;

  for (let i = 0; i < candidateModels.length; i++) {
    const candidateModel = candidateModels[i];
    try {
      const config = {
        thinkingConfig: {
          thinkingLevel: THINKING_LEVEL_MAP[thinkingKey]
        },
        maxOutputTokens: options.maxOutputTokens || 4096
      };
      if (expectJson) {
        config.responseMimeType = 'application/json';
      }

      let response;
      try {
        response = await ai.models.generateContent({
          model: candidateModel,
          contents: prompt,
          config
        });
      } catch (firstErr) {
        const msg = firstErr?.message || '';
        // If a fallback model rejects thinkingLevel, retry once without thinkingConfig
        if (/thinking/i.test(msg) && /invalid|unsupported|not supported|unknown/i.test(msg)) {
          delete config.thinkingConfig;
          response = await ai.models.generateContent({
            model: candidateModel,
            contents: prompt,
            config
          });
        } else if (/503|high demand|temporarily|overloaded/i.test(msg)) {
          await new Promise((r) => setTimeout(r, 900));
          response = await ai.models.generateContent({
            model: candidateModel,
            contents: prompt,
            config
          });
        } else {
          throw firstErr;
        }
      }

      const text = response?.text;
      if (!text) throw new Error(`Model "${candidateModel}" returned empty output.`);
      return { text, modelUsed: candidateModel, thinkingLevel: thinkingKey };
    } catch (err) {
      lastError = err;
      const msg = err?.message || '';
      const isAuthError = /api[_ ]?key|401|403|permission_denied|unauthenticated/i.test(msg);
      if (isAuthError) {
        throw new Error(`Gemini authentication failed: ${msg}`);
      }
      const isRecoverable = /404|503|429|high demand|temporarily|exhausted|not found|not supported|overloaded/i.test(msg);
      if (isRecoverable && i < candidateModels.length - 1) {
        console.warn(`[Gemini] Model "${candidateModel}" unavailable (${msg.slice(0, 90)}). Falling back to "${candidateModels[i + 1]}".`);
        continue;
      }
      break;
    }
  }

  throw lastError || new Error('Gemini request failed.');
}

/**
 * Lightweight live health check for Settings → Test Connection.
 */
export async function testGeminiConnection(apiKey, modelName, thinkingLevel) {
  const start = Date.now();
  const res = await executeGeminiPrompt(
    apiKey,
    modelName,
    'Respond with JSON: {"ok": true, "status": "ready"}',
    { thinkingLevel, maxOutputTokens: 256, disableFallback: true }
  );
  const parsed = cleanAndParseJSON(res.text);
  return {
    ok: Boolean(parsed?.ok),
    modelUsed: res.modelUsed,
    thinkingLevel: res.thinkingLevel,
    latencyMs: Date.now() - start
  };
}

/**
 * Evaluates lead fit against ground-truth agency profile, outputs actionable tips & 60s demo script.
 */
export async function scoreAndAuditLead(lead, companyProfile, apiKey, modelName, thinkingLevel) {
  const prompt = `
You are a pragmatic technical sales lead at a software & AI agency evaluating whether this client project is worth bidding on.

OUR VERIFIED AGENCY PROFILE (do NOT invent capabilities or metrics outside this):
${buildCompanyContext(companyProfile)}

CLIENT PROJECT:
- Title: ${lead.title}
- Platform: ${lead.platform}
- Client: ${lead.clientInfo?.name || 'Unknown'} (${lead.clientInfo?.company || 'Unspecified'}, ${lead.clientInfo?.location || 'Remote'})
- Skills: ${lead.skillsRequired?.join(', ') || 'N/A'}
- Budget: ${lead.budget?.amount ? `$${lead.budget.amount} (${lead.budget.type || 'unspecified'})` : 'Unspecified'}
- Description:
${(lead.description || '').slice(0, 3200)}

RULES:
1. Score matchScore (0-100). If this is a full-time W-2 employee role (company hiring an internal employee rather than paying a freelancer/agency for a project), score <= 30 and state why explicitly. If it is spam, tutoring, academic homework, or under minimum budget, score <= 35.
2. matchReasoning: 2 direct sentences explaining fit, budget viability, and whether it's real agency/project work.
3. profileOptimizationTips: 3 specific edits based ONLY on the client's actual spec (what phrase to lead with, which relevant proof point from our profile to highlight first, and which skill/deliverable to emphasize).
4. demoScript: A natural, zero-hype 60-second Loom walkthrough tailored to THIS exact spec (hook, problemStatement, microSolution showing concrete architecture/feature, callToAction, fullScript).

Return ONLY valid JSON:
{
  "matchScore": 85,
  "matchReasoning": "String",
  "profileOptimizationTips": ["tip 1", "tip 2", "tip 3"],
  "demoScript": {
    "hook": "String",
    "problemStatement": "String",
    "microSolution": "String",
    "callToAction": "String",
    "fullScript": "String"
  }
}
`;

  const { text } = await executeGeminiPrompt(apiKey, modelName, prompt, { thinkingLevel });
  return cleanAndParseJSON(text);
}

/**
 * Drafts a crisp, human, high-converting pitch or marketplace proposal.
 * Adapts structure to marketplace bids vs direct email and NEVER mentions a video unless demoVideoUrl exists.
 */
export async function generatePitchDraft(lead, companyProfile, apiKey, modelName, thinkingLevel) {
  const hasVideo = Boolean(lead.demoVideoUrl && lead.demoVideoUrl.trim().startsWith('http'));
  const isMarketplace = ['freelancer', 'upwork', 'peopleperhour', 'guru'].includes((lead.platform || '').toLowerCase());
  const senderName = companyProfile.senderName || companyProfile.name || 'Team';
  const clientName =
    lead.clientInfo?.name && !/hiring lead|project client|client project scope|unknown/i.test(lead.clientInfo.name)
      ? lead.clientInfo.name.split(' ')[0]
      : '';

  const prompt = `
You are writing a real proposal/email on behalf of ${senderName} (${companyProfile.senderTitle || 'Technical Lead'} at ${companyProfile.name || 'our agency'}).
Write like a senior engineer who actually read the brief — NOT like a marketer or AI.

OUR VERIFIED AGENCY PROFILE (never fabricate metrics, clients, or links not listed here):
${buildCompanyContext(companyProfile)}

PROJECT BRIEF:
- Platform: ${lead.platform} (${isMarketplace ? 'Marketplace proposal / bid' : 'Direct email / message'})
- Title: ${lead.title}
- Client first name: ${clientName || '(not provided — open naturally without "Dear Hiring Manager")'}
- Budget: ${lead.budget?.amount ? `$${lead.budget.amount} (${lead.budget.type || 'unspecified'})` : 'Unspecified'}
- Description:
${(lead.description || '').slice(0, 2800)}
${hasVideo ? `- Recorded Demo Video URL (REAL — include this exact URL): ${lead.demoVideoUrl}` : '- Recorded Demo Video: NONE. DO NOT mention any video, Loom, demo recording, or placeholder link.'}

STRICT WRITING RULES:
- BANNED phrases: "I hope this finds you well", "impressive velocity", "dedicated partner", "seamless", "leverage", "cutting-edge", "synergy", "excited to apply", "I came across your posting", "game-changer", "bulletproof", placeholders like "[Your Name]" or "[Link]".
- Length: ${isMarketplace ? '110-150 words.' : '70-115 words.'}
- First sentence MUST prove you read the brief by naming the exact technical deliverable or bottleneck.
- Give a concrete 2-step approach (what you'd build/fix first and how you'd verify it).
- Include at most ONE relevant verified proof point from our Case Studies above (if none fit directly, skip it — never invent one).
${hasVideo ? `- Naturally link the real demo video (${lead.demoVideoUrl}) in one sentence.` : ''}
- End with ONE sharp, low-friction technical clarifying question or quick scope check (plus ${companyProfile.calendarLink || 'no calendar link'} only if natural).
- Sign off cleanly as "${senderName}".

Return ONLY valid JSON:
{
  "subject": "Short, specific subject line (max 7 words, no hype)",
  "body": "Plain text message with clean paragraph breaks"
}
`;

  const { text } = await executeGeminiPrompt(apiKey, modelName, prompt, { thinkingLevel, maxOutputTokens: 1500 });
  return cleanAndParseJSON(text);
}

/**
 * Generates a crisp 3-touch follow-up sequence: Day 4, Day 10, Day 21.
 * Never injects empty video placeholders.
 */
export async function generateFollowUpSequence(lead, companyProfile, apiKey, modelName, thinkingLevel) {
  const hasVideo = Boolean(lead.demoVideoUrl && lead.demoVideoUrl.trim().startsWith('http'));
  const senderName = companyProfile.senderName || companyProfile.name || 'Team';

  const prompt = `
Write a short, respectful 3-touch follow-up sequence for a real project inquiry (NO fluff, NO guilt-tripping, NO fake urgency).

SENDER: ${senderName} at ${companyProfile.name || 'Agency'}
PROJECT: ${lead.title} (${lead.platform})
CLIENT: ${lead.clientInfo?.name || 'Client'}
CONTEXT: ${(lead.description || '').slice(0, 800)}
${hasVideo ? `DEMO URL (optional to reference once): ${lead.demoVideoUrl}` : 'NO demo video attached — do NOT mention any video.'}

TOUCHES:
- day_4: 35-55 words. Add one tiny useful technical idea or risk to watch for on their project.
- day_10: 35-50 words. Short check-in asking if scope or timeline shifted; offer a quick written milestone breakdown.
- day_21: 25-40 words. Polite close-the-loop note ("leaving this open if you revisit later").

Return ONLY valid JSON:
{
  "day_4": { "subject": "Re: ...", "body": "..." },
  "day_10": { "subject": "Re: ...", "body": "..." },
  "day_21": { "subject": "Re: ...", "body": "..." }
}
`;
  const { text } = await executeGeminiPrompt(apiKey, modelName, prompt, { thinkingLevel, maxOutputTokens: 1500 });
  return cleanAndParseJSON(text);
}

/**
 * Parses raw pasted job/email text into a structured client project lead.
 */
export async function parseRawJobText(rawText, apiKey, modelName, thinkingLevel) {
  const prompt = `
Extract structured freelance/agency project data from this raw posting or forwarded email alert.

RAW TEXT:
${rawText.slice(0, 5000)}

Return ONLY valid JSON:
{
  "title": "Clean concise project title",
  "clientName": "Extracted name or ''",
  "company": "Company name if mentioned or ''",
  "email": "Email address if present or ''",
  "platform": "upwork, freelancer, peopleperhour, guru, contra, linkedin, ycombinator, or manual",
  "sourceUrl": "Original project URL if present or ''",
  "budgetAmount": 0,
  "budgetType": "fixed, hourly, or unspecified",
  "skills": ["Skill 1", "Skill 2"],
  "cleanDescription": "Clean summary of scope and deliverables"
}
`;

  const { text } = await executeGeminiPrompt(apiKey, modelName, prompt, { thinkingLevel, maxOutputTokens: 1200 });
  return cleanAndParseJSON(text);
}

/**
 * Evaluates a batch of raw candidate projects in a single call.
 * Strictly distinguishes real paying agency/freelance clients from full-time employee jobs.
 */
export async function batchEvaluateLeads(candidates, companyProfile, apiKey, modelName, thinkingLevel) {
  if (!candidates || candidates.length === 0) return [];

  const prompt = `
You are a strict qualification gatekeeper for a software & AI agency that ONLY wants **paying freelance/agency client projects** — NOT full-time employee jobs.

OUR AGENCY PROFILE:
${buildCompanyContext(companyProfile)}

DISQUALIFY IMMEDIATELY (do NOT include in output):
1. Full-time permanent salaried employee positions (W-2, internal staff hire, benefits/401k, "no agencies", "no C2C", equity-only).
2. Recruiting/staffing agency middlemen reselling candidates.
3. Non-engineering gigs (tutoring, homework, content writing, translation, data entry, pure sales/BDR, accounting/tax, logo-only design, crypto shilling, unlabeled QA clickwork).
4. Low-budget micro-gigs below $${companyProfile.minBudget || 250} fixed (or under $20/hr) where real specs are missing.

APPROVE ONLY:
- Clear client projects seeking an external developer, freelancer, contractor, or agency to build/fix/automate software, AI agents, workflows, APIs, web/mobile apps, SaaS MVPs, integrations, or cloud/DevOps.

CANDIDATES:
${candidates
  .map(
    (c, i) => `
[ID ${i}]
Platform: ${c.platform}
Title: ${c.title}
Client: ${c.clientInfo?.name || ''} | ${c.clientInfo?.company || ''}
Budget: ${c.budget?.amount ? `$${c.budget.amount} (${c.budget.type || 'unspecified'})` : 'Unspecified'}
Skills: ${(c.skillsRequired || []).join(', ')}
Summary: ${(c.description || '').slice(0, 380)}
`
  )
  .join('\n---\n')}

Return ONLY a valid JSON array of approved items (max 20), sorted best-fit first:
[
  {
    "id": 0,
    "matchScore": 88,
    "matchReasoning": "1 crisp sentence stating why this is a real paying client project fit for our agency.",
    "extractedTechStack": ["React", "Node.js"],
    "demoAngle": "1 concrete sentence on what small deliverable or angle to pitch first."
  }
]
`;

  const { text } = await executeGeminiPrompt(apiKey, modelName, prompt, { thinkingLevel, maxOutputTokens: 4096 });
  const parsed = cleanAndParseJSON(text);
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * Extracts structured Company Profile & ICP targeting from pasted agency bio/website copy.
 */
export async function extractCompanyProfileFromText(rawText, apiKey, modelName, thinkingLevel) {
  const prompt = `
Extract a structured agency profile and client-project targeting config from the text below. Only use facts stated in the text; leave missing fields empty instead of inventing numbers.

RAW TEXT:
${rawText.slice(0, 6000)}

Return ONLY valid JSON:
{
  "name": "Company/Agency Name",
  "tagline": "Crisp 1-sentence tagline",
  "website": "URL or ''",
  "services": ["Service 1", "Service 2"],
  "strengths": ["Strength 1", "Strength 2"],
  "valueProposition": "1-2 clear sentences describing client outcomes",
  "caseStudies": "Bullet list of verified proof points from text (or '')",
  "targetKeywords": ["Keyword 1", "Keyword 2"],
  "negativeKeywords": ["unpaid", "full-time employee", "w-2 only", "no agencies", "data entry"],
  "disqualifiers": ["Full-time salaried employee roles (W-2 only)", "Staffing/recruiting middlemen", "Unpaid or equity-only gigs"],
  "targetIndustries": ["B2B SaaS"],
  "targetRoles": ["Founder", "CTO"]
}
`;

  const { text } = await executeGeminiPrompt(apiKey, modelName, prompt, { thinkingLevel, maxOutputTokens: 2048 });
  return cleanAndParseJSON(text);
}

/**
 * Generates concise, grounded LinkedIn/Social outreach messages for real verified Founders.
 */
export async function batchGenerateFounderOutreach(founders, companyProfile, apiKey, modelName, thinkingLevel) {
  if (!founders || founders.length === 0) return [];

  const senderName = companyProfile.senderName || companyProfile.name || 'Founder';

  const prompt = `
Draft direct, human founder-to-founder outreach messages offering scoped engineering/AI project help (NO hype, NO spam clichés).

OUR AGENCY PROFILE (never fabricate metrics):
${buildCompanyContext(companyProfile)}

FOUNDERS:
${founders
  .map(
    (f, i) => `
[ID ${i}]
Name: ${f.name}
Role: ${f.role}
Company: ${f.company}
Signal: ${f.signal || ''}
Bio: ${(f.bio || '').slice(0, 300)}
`
  )
  .join('\n---\n')}

RULES:
- BANNED: "impressive velocity", "dedicated project engineering partner", "hope this finds you well", "synergy", "leverage", "game-changer", fake compliments.
- outreachMessage: 50-80 words, plain peer tone. Reference something concrete they actually build from Signal/Bio, mention one relevant thing we build on a scoped sprint basis, end with one easy yes/no question. Sign off as "${senderName}".
- connectionNote: Strictly under 240 characters.
- emailSubject: 3-6 words, lowercase/natural style.

Return ONLY a valid JSON array:
[
  {
    "id": 0,
    "matchScore": 88,
    "matchReasoning": "1 sentence on why this startup could plausibly outsource an AI/engineering sprint.",
    "outreachMessage": "Hi FirstName, ...",
    "connectionNote": "Hi FirstName, ...",
    "emailSubject": "short subject"
  }
]
`;

  const { text } = await executeGeminiPrompt(apiKey, modelName, prompt, { thinkingLevel, maxOutputTokens: 4096 });
  const parsed = cleanAndParseJSON(text);
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * Regenerates a single Founder's outreach message with optional custom angle.
 */
export async function generateSingleFounderOutreach(founder, companyProfile, customAngle = '', apiKey, modelName, thinkingLevel) {
  const senderName = companyProfile.senderName || companyProfile.name || 'Founder';

  const prompt = `
Write a direct, zero-fluff founder-to-founder outreach message for this specific person.

OUR AGENCY PROFILE (never invent stats):
${buildCompanyContext(companyProfile)}

TARGET FOUNDER:
- Name: ${founder.name}
- Role: ${founder.role}
- Company: ${founder.company}
- Signal: ${founder.signal || ''}
- Bio: ${founder.bio || ''}
${customAngle ? `- Angle requested: ${customAngle}` : ''}

RULES:
- BANNED: "impressive velocity", "dedicated partner", "hope this finds you well", "synergy", "leverage".
- outreachMessage: 50-80 words, peer tone, references their real product/signal, offers one concrete scoped build/sprint idea, ends with one low-friction question. Sign off as "${senderName}".
- connectionNote: Strictly under 240 characters.
- emailSubject: 3-6 words.

Return ONLY valid JSON:
{
  "matchScore": 88,
  "matchReasoning": "1 crisp sentence",
  "outreachMessage": "Hi ...",
  "connectionNote": "Hi ...",
  "emailSubject": "short subject"
}
`;

  const { text } = await executeGeminiPrompt(apiKey, modelName, prompt, { thinkingLevel, maxOutputTokens: 1200 });
  return cleanAndParseJSON(text);
}
