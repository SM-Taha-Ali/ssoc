import type { IntelligenceBundle, Role, ToolScope } from '@ssoc/contracts';

export interface ServiceConfig {
  baseUrl: string;
  mcpResourceUrl: string;
  cursorSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  sessionTtlSeconds: number;
  grantTtlSeconds: number;
  attemptTtlSeconds: number;
  inviteTtlSeconds: number;
  clock?: () => Date;
  intelligenceProvider?: () => IntelligenceBundle;
}

export function defaultServiceConfig(overrides?: Partial<ServiceConfig>): ServiceConfig {
  return {
    baseUrl: overrides?.baseUrl ?? 'http://127.0.0.1:4100',
    mcpResourceUrl: overrides?.mcpResourceUrl ?? 'http://127.0.0.1:4100/mcp',
    cursorSecret: overrides?.cursorSecret ?? 'ssoc-dev-cursor-secret-change-in-production',
    accessTokenTtlSeconds: overrides?.accessTokenTtlSeconds ?? 900, // 15 min
    refreshTokenTtlSeconds: overrides?.refreshTokenTtlSeconds ?? 60 * 60 * 24 * 14, // 14 days
    sessionTtlSeconds: overrides?.sessionTtlSeconds ?? 60 * 60 * 24 * 7, // 7 days
    grantTtlSeconds: overrides?.grantTtlSeconds ?? 60 * 60 * 24, // 24 hours
    attemptTtlSeconds: overrides?.attemptTtlSeconds ?? 120, // 2 minutes
    inviteTtlSeconds: overrides?.inviteTtlSeconds ?? 60 * 60 * 72, // 72 hours
    clock: overrides?.clock,
    intelligenceProvider: overrides?.intelligenceProvider
  };
}

export interface Principal {
  personId: string;
  email: string;
  name: string;
  orgId: string;
  memberId: string;
  role: Role;
  zone: string;
  scopes: ToolScope[];
  source: 'mcp' | 'web';
  clientId?: string;
  tokenId?: string;
  dispatchEnabled: boolean;
}

export interface WebSessionPrincipal {
  sessionId: string;
  csrfToken: string;
  personId: string;
  email: string;
  name: string;
  emailVerified?: boolean;
  adminApproved?: boolean;
  mustChangePassword?: boolean;
  activeOrgId?: string;
  memberId?: string;
  role?: Role;
  zone?: string;
}

export interface ToolCallEnvelope<T> {
  structuredContent: T;
  traceId: string;
  replayed?: boolean;
}
