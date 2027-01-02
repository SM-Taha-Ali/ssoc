import type { Storage } from '@ssoc/storage';
import { AuthService } from './auth-service.js';
import { OAuthService } from './oauth-service.js';
import { ToolService } from './tool-service.js';
import { HumanService } from './human-service.js';
import { WorkService } from './work-service.js';
import { CommercialService } from './commercial-service.js';
import { defaultServiceConfig, type ServiceConfig } from './types.js';

export * from './types.js';
export * from './audit.js';
export * from './onboarding.js';
export * from './email-service.js';
export * from './auth-service.js';
export * from './oauth-service.js';
export * from './tool-service.js';
export * from './human-service.js';
export * from './work-service.js';
export * from './commercial-service.js';

export class SsocServices {
  readonly config: ServiceConfig;
  readonly storage: Storage;
  readonly auth: AuthService;
  readonly oauth: OAuthService;
  readonly tools: ToolService;
  readonly human: HumanService;
  readonly work: WorkService;
  readonly commercial: CommercialService;

  constructor(storage: Storage, configOverrides?: Partial<ServiceConfig>) {
    this.config = defaultServiceConfig(configOverrides);
    this.storage = storage;
    this.auth = new AuthService(storage, this.config);
    this.oauth = new OAuthService(storage, this.config);
    this.tools = new ToolService(storage, this.config);
    this.human = new HumanService(storage, this.config);
    this.work = new WorkService(storage, this.config.clock);
    this.commercial = new CommercialService(storage, this.config.clock);
  }
}
