import { ALL_SCOPES, compareSemver, type ToolScope } from '@ssoc/contracts';
import {
  DomainError,
  randomToken,
  sha256Hex,
  verifyPkceS256
} from '@ssoc/domain';
import type { Storage } from '@ssoc/storage';
import { appendEventAndOutbox, newId } from './audit.js';
import type { Principal, ServiceConfig, WebSessionPrincipal } from './types.js';

export type OAuthConnectionState =
  | 'not_configured'
  | 'authorization_pending'
  | 'authorized'
  | 'connection_verified'
  | 'reauthorization_required'
  | 'update_required'
  | 'connection_failed';

export interface OAuthConnectionStats {
  historicalGrants: number;
  activeConnections: number;
  verifiedConnections: number;
  expiredConnections: number;
  revokedConnections: number;
  uniqueConnectedMembers: number;
  activeTokens: Array<{
    _id: string;
    familyId: string;
    clientId: string;
    memberId: string;
    scopes: string[];
    dispatchEnabled: boolean;
    accessExpiresAt: Date;
    refreshExpiresAt: Date;
    revokedAt?: Date;
    lastMcpActivityAt?: Date;
    lastClientVersion?: string;
    lastMcpError?: string;
    connectionState: OAuthConnectionState;
    active: boolean;
  }>;
}

/**
 * Single canonical OAuth connection calculator shared across Today, Settings,
 * Business Context, MCP (ssoc_context / ssoc_business_context), and Reports.
 * Always excludes rotated tokens so historical refresh chains are never double-counted.
 */
export async function computeOAuthConnectionStats(
  storage: Storage,
  orgId: string,
  minPluginVersion: string,
  now: Date = new Date()
): Promise<OAuthConnectionStats> {
  const nowMs = now.getTime();
  const nonRotated = await storage.oauthTokens
    .find({ orgId, rotatedAt: { $exists: false } })
    .sort({ createdAt: -1 })
    .toArray();

  let activeConnections = 0;
  let verifiedConnections = 0;
  let expiredConnections = 0;
  let revokedConnections = 0;
  const memberIds = new Set<string>();

  const activeTokens = nonRotated.map((t) => {
    const isRevoked = Boolean(t.revokedAt);
    const isExpired = !isRevoked && t.refreshExpiresAt.getTime() <= nowMs;
    const isActive = !isRevoked && !isExpired;
    let connectionState: OAuthConnectionState = 'authorized';
    if (isRevoked || isExpired) {
      connectionState = 'reauthorization_required';
    } else if (t.lastClientVersion && compareSemver(t.lastClientVersion, minPluginVersion) < 0) {
      connectionState = 'update_required';
    } else if (t.lastMcpError) {
      connectionState = 'connection_failed';
    } else if (t.lastMcpActivityAt) {
      connectionState = 'connection_verified';
    }
    if (isRevoked) revokedConnections += 1;
    else if (isExpired) expiredConnections += 1;
    else {
      activeConnections += 1;
      memberIds.add(t.memberId);
      if (t.lastMcpActivityAt) verifiedConnections += 1;
    }
    return {
      _id: t._id,
      familyId: t.familyId,
      clientId: t.clientId,
      memberId: t.memberId,
      scopes: t.scopes,
      dispatchEnabled: t.dispatchEnabled,
      accessExpiresAt: t.accessExpiresAt,
      refreshExpiresAt: t.refreshExpiresAt,
      revokedAt: t.revokedAt,
      lastMcpActivityAt: t.lastMcpActivityAt,
      lastClientVersion: t.lastClientVersion,
      lastMcpError: t.lastMcpError,
      connectionState,
      active: isActive
    };
  });

  return {
    historicalGrants: nonRotated.length,
    activeConnections,
    verifiedConnections,
    expiredConnections,
    revokedConnections,
    uniqueConnectedMembers: memberIds.size,
    activeTokens
  };
}

export class OAuthService {
  constructor(
    private readonly storage: Storage,
    private readonly config: ServiceConfig
  ) {}

  private now(): Date {
    return this.config.clock ? this.config.clock() : new Date();
  }

  getProtectedResourceMetadata() {
    return {
      resource: this.config.mcpResourceUrl,
      authorization_servers: [this.config.baseUrl],
      scopes_supported: [...ALL_SCOPES],
      bearer_methods_supported: ['header']
    };
  }

  getAuthorizationServerMetadata() {
    return {
      issuer: this.config.baseUrl,
      authorization_endpoint: `${this.config.baseUrl}/oauth/authorize`,
      token_endpoint: `${this.config.baseUrl}/oauth/token`,
      revocation_endpoint: `${this.config.baseUrl}/oauth/revoke`,
      registration_endpoint: `${this.config.baseUrl}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [...ALL_SCOPES]
    };
  }

  async registerClient(input: {
    client_name?: string;
    redirect_uris: string[];
    grant_types?: string[];
    response_types?: string[];
    token_endpoint_auth_method?: string;
  }) {
    if (!Array.isArray(input.redirect_uris) || input.redirect_uris.length === 0) {
      throw new DomainError('INVALID_INPUT', 'redirect_uris must be a non-empty array');
    }
    for (const uri of input.redirect_uris) {
      let parsed: URL;
      try {
        parsed = new URL(uri);
      } catch {
        throw new DomainError('INVALID_INPUT', `Invalid redirect_uri: ${uri}`);
      }
      const isLoopbackHttp =
        parsed.protocol === 'http:' &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
      if (parsed.protocol !== 'https:' && !isLoopbackHttp) {
        throw new DomainError('INVALID_INPUT', 'redirect_uri must use HTTPS (or loopback HTTP for local testing)');
      }
    }
    const clientId = newId('cli');
    const now = this.now();
    const doc = {
      _id: clientId,
      clientName: (input.client_name ?? 'MCP Client').slice(0, 120),
      redirectUris: input.redirect_uris,
      grantTypes: input.grant_types ?? ['authorization_code', 'refresh_token'],
      responseTypes: input.response_types ?? ['code'],
      tokenEndpointAuthMethod: 'none',
      createdAt: now
    };
    await this.storage.oauthClients.insertOne(doc);
    return {
      client_id: doc._id,
      client_name: doc.clientName,
      redirect_uris: doc.redirectUris,
      grant_types: doc.grantTypes,
      response_types: doc.responseTypes,
      token_endpoint_auth_method: doc.tokenEndpointAuthMethod
    };
  }

  async issueAuthorizationCode(
    principal: WebSessionPrincipal,
    input: {
      clientId: string;
      redirectUri: string;
      codeChallenge: string;
      codeChallengeMethod: string;
      resource?: string;
      scopes: string[];
    }
  ) {
    if (!principal.activeOrgId || !principal.memberId || !principal.role) {
      throw new DomainError('FORBIDDEN', 'Select an active workspace before authorizing a host');
    }
    if (principal.mustChangePassword) {
      throw new DomainError('FORBIDDEN', 'Change your temporary password in SSOC before connecting an AI assistant');
    }
    const client = await this.storage.oauthClients.findOne({ _id: input.clientId });
    if (!client) {
      throw new DomainError('INVALID_INPUT', 'Unknown OAuth client_id');
    }
    if (!client.redirectUris.includes(input.redirectUri)) {
      throw new DomainError('INVALID_INPUT', 'redirect_uri is not registered for this client');
    }
    if (input.codeChallengeMethod !== 'S256' || !input.codeChallenge) {
      throw new DomainError('INVALID_INPUT', 'PKCE S256 code_challenge is required');
    }
    const resource = input.resource ?? this.config.mcpResourceUrl;
    if (resource !== this.config.mcpResourceUrl) {
      throw new DomainError('INVALID_INPUT', 'Invalid resource indicator for this MCP server');
    }
    const validScopes = input.scopes.filter((s): s is ToolScope =>
      (ALL_SCOPES as readonly string[]).includes(s)
    );
    if (validScopes.length === 0) {
      throw new DomainError('INVALID_INPUT', 'At least one valid scope must be granted');
    }

    const rawCode = randomToken(32);
    const now = this.now();
    await this.storage.oauthCodes.insertOne({
      _id: newId('cod'),
      codeDigest: sha256Hex(rawCode),
      clientId: client._id,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: 'S256',
      resource,
      scopes: [...new Set(validScopes)],
      personId: principal.personId,
      orgId: principal.activeOrgId,
      memberId: principal.memberId,
      expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
      createdAt: now
    });

    await appendEventAndOutbox(this.storage, undefined, {
      orgId: principal.activeOrgId,
      entityType: 'oauth_grant',
      entityId: client._id,
      type: 'oauth.authorized',
      actorMemberId: principal.memberId,
      actorRole: principal.role,
      source: 'oauth',
      summary: `Authorized ${client.clientName} with scopes: ${validScopes.join(', ')}`,
      at: now,
      emitOutbox: false
    });

    return { code: rawCode, scopes: validScopes, resource };
  }

  async exchangeAuthorizationCode(input: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
    resource?: string;
  }) {
    const now = this.now();
    const digest = sha256Hex(input.code);
    return this.storage.withTransaction(async (session) => {
      const codeDoc = await this.storage.oauthCodes.findOne({ codeDigest: digest }, { session });
      if (!codeDoc) {
        throw new DomainError('UNAUTHENTICATED', 'Invalid authorization code');
      }
      if (codeDoc.usedAt) {
        // Replay invalidates any token already minted for this grant context? Reject cleanly
        throw new DomainError('UNAUTHENTICATED', 'Authorization code already used');
      }
      if (codeDoc.expiresAt.getTime() <= now.getTime()) {
        throw new DomainError('EXPIRED', 'Authorization code expired');
      }
      if (codeDoc.clientId !== input.clientId || codeDoc.redirectUri !== input.redirectUri) {
        throw new DomainError('UNAUTHENTICATED', 'Client or redirect_uri mismatch');
      }
      if (input.resource && input.resource !== codeDoc.resource) {
        throw new DomainError('UNAUTHENTICATED', 'Resource mismatch');
      }
      if (!verifyPkceS256(input.codeVerifier, codeDoc.codeChallenge)) {
        throw new DomainError('UNAUTHENTICATED', 'PKCE code_verifier verification failed');
      }

      const upd = await this.storage.oauthCodes.updateOne(
        { _id: codeDoc._id, usedAt: { $exists: false } },
        { $set: { usedAt: now } },
        { session }
      );
      if (upd.modifiedCount !== 1) {
        throw new DomainError('UNAUTHENTICATED', 'Authorization code already consumed');
      }

      const accessToken = randomToken(32);
      const refreshToken = randomToken(32);
      const familyId = newId('fam');
      const tokenId = newId('tok');
      await this.storage.oauthTokens.insertOne(
        {
          _id: tokenId,
          familyId,
          accessTokenDigest: sha256Hex(accessToken),
          refreshTokenDigest: sha256Hex(refreshToken),
          clientId: codeDoc.clientId,
          resource: codeDoc.resource,
          scopes: codeDoc.scopes,
          personId: codeDoc.personId,
          orgId: codeDoc.orgId,
          memberId: codeDoc.memberId,
          dispatchEnabled: true,
          accessExpiresAt: new Date(now.getTime() + this.config.accessTokenTtlSeconds * 1000),
          refreshExpiresAt: new Date(now.getTime() + this.config.refreshTokenTtlSeconds * 1000),
          createdAt: now
        },
        { session }
      );

      return {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: 'Bearer',
        expires_in: this.config.accessTokenTtlSeconds,
        scope: codeDoc.scopes.join(' '),
        resource: codeDoc.resource
      };
    });
  }

  async refreshAccessToken(input: { refreshToken: string; clientId: string; resource?: string }) {
    const now = this.now();
    const digest = sha256Hex(input.refreshToken);
    let revokeFamilyId: string | undefined;
    try {
      return await this.storage.withTransaction(async (session) => {
        const existing = await this.storage.oauthTokens.findOne({ refreshTokenDigest: digest }, { session });
        if (!existing) {
          throw new DomainError('UNAUTHENTICATED', 'Invalid refresh token');
        }
        if (existing.revokedAt) {
          throw new DomainError('UNAUTHENTICATED', 'Token has been revoked');
        }
        if (existing.rotatedAt) {
          // Record family to revoke OUTSIDE transaction so abort does not roll back revocation!
          revokeFamilyId = existing.familyId;
          throw new DomainError('UNAUTHENTICATED', 'Refresh token reuse detected; grant family revoked');
        }
        if (existing.refreshExpiresAt.getTime() <= now.getTime()) {
          throw new DomainError('EXPIRED', 'Refresh token expired');
        }
        if (existing.clientId !== input.clientId) {
          throw new DomainError('UNAUTHENTICATED', 'Client mismatch');
        }
        if (input.resource && input.resource !== existing.resource) {
          throw new DomainError('UNAUTHENTICATED', 'Resource mismatch');
        }

        // Check active membership on refresh
        const member = await this.storage.memberships.findOne(
          { _id: existing.memberId, orgId: existing.orgId, status: 'active' },
          { session }
        );
        if (!member) {
          revokeFamilyId = existing.familyId;
          throw new DomainError('FORBIDDEN', 'Membership is no longer active');
        }

        await this.storage.oauthTokens.updateOne(
          { _id: existing._id },
          { $set: { rotatedAt: now } },
          { session }
        );

        const accessToken = randomToken(32);
        const refreshToken = randomToken(32);
        await this.storage.oauthTokens.insertOne(
          {
            _id: newId('tok'),
            familyId: existing.familyId,
            accessTokenDigest: sha256Hex(accessToken),
            refreshTokenDigest: sha256Hex(refreshToken),
            clientId: existing.clientId,
            resource: existing.resource,
            scopes: existing.scopes,
            personId: existing.personId,
            orgId: existing.orgId,
            memberId: existing.memberId,
            dispatchEnabled: existing.dispatchEnabled,
            accessExpiresAt: new Date(now.getTime() + this.config.accessTokenTtlSeconds * 1000),
            refreshExpiresAt: new Date(now.getTime() + this.config.refreshTokenTtlSeconds * 1000),
            createdAt: now
          },
          { session }
        );

        return {
          access_token: accessToken,
          refresh_token: refreshToken,
          token_type: 'Bearer',
          expires_in: this.config.accessTokenTtlSeconds,
          scope: existing.scopes.join(' '),
          resource: existing.resource
        };
      });
    } catch (err) {
      if (revokeFamilyId) {
        await this.storage.oauthTokens.updateMany(
          { familyId: revokeFamilyId },
          { $set: { revokedAt: now } }
        );
      }
      throw err;
    }
  }

  async revokeToken(token: string, actor?: { orgId: string; memberId: string; role: 'owner' | 'manager' | 'seller' }) {
    const now = this.now();
    const digest = sha256Hex(token);
    const existing = await this.storage.oauthTokens.findOne({
      $or: [{ accessTokenDigest: digest }, { refreshTokenDigest: digest }]
    });
    if (existing) {
      await this.storage.oauthTokens.updateMany(
        { familyId: existing.familyId },
        { $set: { revokedAt: now } }
      );
      await appendEventAndOutbox(this.storage, undefined, {
        orgId: existing.orgId,
        entityType: 'oauth_grant',
        entityId: existing.clientId,
        type: 'oauth.revoked',
        actorMemberId: actor?.memberId ?? existing.memberId,
        actorRole: actor?.role ?? 'system',
        source: 'oauth',
        summary: `Revoked token family for client ${existing.clientId}`,
        at: now,
        emitOutbox: false
      });
    }
    return { revoked: true };
  }

  async revokeGrantById(principal: WebSessionPrincipal, tokenId: string) {
    if (!principal.activeOrgId || !principal.memberId) {
      throw new DomainError('FORBIDDEN', 'Active workspace required');
    }
    const existing = await this.storage.oauthTokens.findOne({
      _id: tokenId,
      orgId: principal.activeOrgId
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Grant not found');
    }
    if (existing.memberId !== principal.memberId && principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Cannot revoke another member grant');
    }
    const now = this.now();
    await this.storage.oauthTokens.updateMany(
      { familyId: existing.familyId, orgId: principal.activeOrgId },
      { $set: { revokedAt: now } }
    );
    return { tokenId, revoked: true };
  }

  async setDispatchEnabled(principal: WebSessionPrincipal, tokenId: string, enabled: boolean) {
    if (!principal.activeOrgId || !principal.memberId) {
      throw new DomainError('FORBIDDEN', 'Active workspace required');
    }
    const existing = await this.storage.oauthTokens.findOne({
      _id: tokenId,
      orgId: principal.activeOrgId
    });
    if (!existing) throw new DomainError('NOT_FOUND', 'Grant not found');
    if (existing.memberId !== principal.memberId && principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only the owner or grant holder can toggle dispatch');
    }
    await this.storage.oauthTokens.updateMany(
      { familyId: existing.familyId, orgId: principal.activeOrgId },
      { $set: { dispatchEnabled: enabled } }
    );
    return { tokenId, dispatchEnabled: enabled };
  }

  async touchTokenActivity(tokenId: string, clientVersion?: string): Promise<void> {
    const now = this.now();
    await this.storage.oauthTokens.updateOne(
      { _id: tokenId },
      {
        $set: {
          lastMcpActivityAt: now,
          ...(clientVersion ? { lastClientVersion: clientVersion.slice(0, 40) } : {})
        }
      }
    );
  }

  async authenticateBearerToken(rawToken: string): Promise<Principal> {
    if (!rawToken) {
      throw new DomainError('UNAUTHENTICATED', 'Missing Bearer token');
    }
    const now = this.now();
    const tokenDoc = await this.storage.oauthTokens.findOne({
      accessTokenDigest: sha256Hex(rawToken)
    });
    if (!tokenDoc || tokenDoc.revokedAt || tokenDoc.rotatedAt) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid or revoked access token');
    }
    if (tokenDoc.accessExpiresAt.getTime() <= now.getTime()) {
      throw new DomainError('UNAUTHENTICATED', 'Access token expired');
    }
    if (tokenDoc.resource !== this.config.mcpResourceUrl) {
      throw new DomainError('UNAUTHENTICATED', 'Token audience mismatch');
    }

    const member = await this.storage.memberships.findOne({
      _id: tokenDoc.memberId,
      orgId: tokenDoc.orgId,
      status: 'active'
    });
    if (!member) {
      throw new DomainError('FORBIDDEN', 'Membership is no longer active');
    }
    const person = await this.storage.persons.findOne({ _id: tokenDoc.personId });
    if (!person || (!person.emailVerified && !person.adminApproved) || person.mustChangePassword) {
      throw new DomainError('UNAUTHENTICATED', 'Account unavailable');
    }

    return {
      personId: person._id,
      email: person.email,
      name: person.name,
      orgId: tokenDoc.orgId,
      memberId: member._id,
      role: member.role,
      zone: member.zone,
      scopes: tokenDoc.scopes as ToolScope[],
      source: 'mcp',
      clientId: tokenDoc.clientId,
      tokenId: tokenDoc._id,
      dispatchEnabled: tokenDoc.dispatchEnabled
    };
  }
}
