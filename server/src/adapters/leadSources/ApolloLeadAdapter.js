import axios from 'axios';
import { BaseLeadSource } from './BaseLeadSource.js';

export class ApolloLeadAdapter extends BaseLeadSource {
  constructor() {
    super('Apollo.io B2B Decision-Maker Adapter', 'apollo');
  }

  async verify(apiKeyOverride) {
    const apiKey = apiKeyOverride || process.env.APOLLO_API_KEY;
    if (!apiKey) {
      throw new Error('Apollo API key is missing in Settings → Lead Sources.');
    }
    const resp = await axios.get('https://api.apollo.io/api/v1/auth/health', {
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      timeout: 8000
    });
    return { ok: Boolean(resp.data?.is_logged_in ?? true), healthy: true };
  }

  async fetchRawLeads(options = {}) {
    const apiKey = options.apiKey || process.env.APOLLO_API_KEY;
    if (!apiKey) {
      console.warn('[ApolloLeadAdapter] No APOLLO_API_KEY configured. Skipping Apollo fetch.');
      return [];
    }

    try {
      const titles = Array.isArray(options.personTitles)
        ? options.personTitles
        : ['Founder', 'Co-Founder', 'CEO', 'CTO', 'VP Engineering'];
      const keywords = Array.isArray(options.keywords)
        ? options.keywords
        : ['AI', 'SaaS', 'Automation', 'Software'];

      const response = await axios.post(
        'https://api.apollo.io/api/v1/mixed_people/search',
        {
          person_titles: titles,
          q_organization_keyword_tags: keywords,
          page: 1,
          per_page: options.limit || 12
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache',
            'X-Api-Key': apiKey
          },
          timeout: 10000
        }
      );

      return response.data?.people || [];
    } catch (error) {
      const msg = error.response?.data?.message || error.response?.data?.error || error.message;
      console.error('[ApolloLeadAdapter] Error calling Apollo API:', msg);
      return [];
    }
  }

  normalizeLead(person) {
    const fullName = person.name || `${person.first_name || ''} ${person.last_name || ''}`.trim() || 'Tech Executive';
    const company = person.organization?.name || '';
    const title = person.title || 'Founder / CTO';
    const email = person.email && !String(person.email).includes('email_not_unlocked') ? person.email : '';
    const linkedinUrl = person.linkedin_url || '';

    return {
      title: `${title} at ${company || 'Tech Startup'}`,
      description: `Apollo Decision-Maker Prospect:\nName: ${fullName}\nTitle: ${title}\nCompany: ${company}\nEmail: ${email || 'Not unlocked'}\nLinkedIn: ${linkedinUrl}\nWebsite: ${person.organization?.website_url || 'N/A'}\nHeadcount: ${person.organization?.estimated_num_employees || 'N/A'}`,
      platform: 'apollo',
      sourceUrl: linkedinUrl || person.organization?.website_url || 'https://apollo.io',
      externalId: `apollo_${person.id || email || `${fullName}_${company}`}`,
      postedAt: new Date(),
      clientInfo: {
        name: fullName,
        company,
        email,
        location: [person.city, person.country].filter(Boolean).join(', ') || 'Remote',
        website: person.organization?.website_url || ''
      },
      skillsRequired: ['AI Automation', 'Custom Engineering', 'B2B Sprint'],
      stage: 'discovered',
      budget: {
        amount: 0,
        type: 'unspecified',
        currency: 'USD'
      }
    };
  }
}
