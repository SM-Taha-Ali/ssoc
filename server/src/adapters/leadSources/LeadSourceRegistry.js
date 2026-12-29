import { RssFeedAdapter } from './RssFeedAdapter.js';
import { RemoteOkAdapter } from './RemoteOkAdapter.js';
import { FreelancerApiAdapter } from './FreelancerApiAdapter.js';
import { PeoplePerHourAdapter } from './PeoplePerHourAdapter.js';
import { HackerNewsJobAdapter } from './HackerNewsJobAdapter.js';
import { ApolloLeadAdapter } from './ApolloLeadAdapter.js';
import { WebhookLeadAdapter } from './WebhookLeadAdapter.js';
import { ManualPasteAdapter } from './ManualPasteAdapter.js';
import { LinkedInLeadAdapter } from './LinkedInLeadAdapter.js';

class LeadSourceRegistry {
  constructor() {
    this.adapters = new Map();
    this.registerDefaultAdapters();
  }

  registerDefaultAdapters() {
    const remoteAdapter = new RemoteOkAdapter();
    this.register('freelancer', new FreelancerApiAdapter());
    this.register('peopleperhour', new PeoplePerHourAdapter());
    this.register('ycombinator', new HackerNewsJobAdapter());
    this.register('remoteok', remoteAdapter);
    this.register('remotive', remoteAdapter);
    this.register('linkedin', new LinkedInLeadAdapter());
    this.register('apollo', new ApolloLeadAdapter());
    this.register('webhook', new WebhookLeadAdapter());
    this.register('manual', new ManualPasteAdapter());
    this.register('rss', new RssFeedAdapter());
  }

  register(platform, adapterInstance) {
    this.adapters.set(platform.toLowerCase(), adapterInstance);
  }

  get(platform) {
    const key = (platform || '').toLowerCase();
    return this.adapters.get(key) || this.adapters.get('manual');
  }

  listSupportedPlatforms() {
    return Array.from(this.adapters.keys());
  }
}

export const leadSourceRegistry = new LeadSourceRegistry();
