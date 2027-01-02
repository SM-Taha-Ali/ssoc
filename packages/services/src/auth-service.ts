import type { Role } from '@ssoc/contracts';
import {
  assertValidZone,
  DomainError,
  hashPassword,
  normalizeDomain,
  normalizeEmail,
  normalizeSlug,
  randomToken,
  sha256Hex,
  verifyPassword
} from '@ssoc/domain';
import { isDuplicateKeyError, type Storage, type MembershipDoc, type OrganizationDoc } from '@ssoc/storage';
import { appendEventAndOutbox, newId, requireActiveMember, requireOrg } from './audit.js';
import {
  buildBusinessContextPatch,
  buildContextSnapshot,
  isBusinessContextApproved,
  isOrgProfileConfigured,
  planLegacyBusinessContextMigration
} from './onboarding.js';
import { EmailService } from './email-service.js';
import type { ServiceConfig, WebSessionPrincipal } from './types.js';

export class AuthService {
  private readonly emailService: EmailService;

  constructor(
    private readonly storage: Storage,
    private readonly config: ServiceConfig
  ) {
    this.emailService = new EmailService(storage);
  }

  getEmailService(): EmailService {
    return this.emailService;
  }

  private now(): Date {
    return this.config.clock ? this.config.clock() : new Date();
  }

  async register(input: { email: string; name: string; password: string }) {
    const email = normalizeEmail(input.email);
    const name = input.name.trim();
    if (!name || name.length > 160) {
      throw new DomainError('INVALID_INPUT', 'Name is required (max 160 chars)');
    }
    if (!input.password || input.password.length < 10) {
      throw new DomainError('INVALID_INPUT', 'Password must be at least 10 characters');
    }

    const now = this.now();
    const verifyToken = randomToken(24);
    const personId = newId('per');
    try {
      await this.storage.persons.insertOne({
        _id: personId,
        email,
        name,
        passwordHash: hashPassword(input.password),
        emailVerified: false,
        verifyTokenDigest: sha256Hex(verifyToken),
        verifyExpiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new DomainError('CONFLICT', 'An account with this email already exists');
      }
      throw err;
    }

    const verifyUrl = `${this.config.baseUrl}/verify?token=${encodeURIComponent(verifyToken)}`;
    const delivery = await this.emailService.send({
      kind: 'verification',
      to: email,
      subject: 'Verify your SSOC email address',
      text: `Hi ${name},\n\nVerify your SSOC account by opening:\n${verifyUrl}\n\nThis single-use link expires in 24 hours.`
    });
    const isProd = process.env.NODE_ENV === 'production';
    return {
      personId,
      email,
      emailVerified: false,
      deliveryStatus: delivery.status,
      // Never expose raw verification tokens in production API responses
      ...(!isProd ? { verifyToken, verifyUrl } : {})
    };
  }

  async verifyEmail(token: string) {
    if (!token || token.length < 16) {
      throw new DomainError('INVALID_INPUT', 'Invalid verification token');
    }
    const digest = sha256Hex(token);
    const now = this.now();
    const person = await this.storage.persons.findOne({ verifyTokenDigest: digest });
    if (!person) {
      throw new DomainError('INVALID_INPUT', 'Verification token not found or already used');
    }
    if (person.verifyExpiresAt && person.verifyExpiresAt.getTime() < now.getTime()) {
      throw new DomainError('EXPIRED', 'Verification token has expired');
    }
    await this.storage.persons.updateOne(
      { _id: person._id },
      {
        $set: { emailVerified: true, updatedAt: now },
        $unset: { verifyTokenDigest: '', verifyExpiresAt: '' }
      }
    );
    return { personId: person._id, email: person.email, emailVerified: true };
  }

  async reissueVerification(input: { email: string; password: string }) {
    const email = normalizeEmail(input.email);
    const person = await this.storage.persons.findOne({ email });
    if (!person || !verifyPassword(input.password, person.passwordHash)) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid email or password');
    }
    if (person.emailVerified) {
      return { email, alreadyVerified: true as const };
    }
    const verifyToken = randomToken(24);
    const now = this.now();
    await this.storage.persons.updateOne(
      { _id: person._id },
      {
        $set: {
          verifyTokenDigest: sha256Hex(verifyToken),
          verifyExpiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
          updatedAt: now
        }
      }
    );
    const verifyUrl = `${this.config.baseUrl}/verify?token=${encodeURIComponent(verifyToken)}`;
    const delivery = await this.emailService.send({
      kind: 'verification',
      to: email,
      subject: 'Verify your SSOC email address',
      text: `Verify your SSOC account by opening:\n${verifyUrl}\n\nThis single-use link expires in 24 hours.`
    });
    const isProd = process.env.NODE_ENV === 'production';
    return {
      email,
      alreadyVerified: false as const,
      deliveryStatus: delivery.status,
      ...(!isProd ? { verifyToken, verifyUrl } : {})
    };
  }

  async requestPasswordReset(emailRaw: string) {
    const email = normalizeEmail(emailRaw);
    const person = await this.storage.persons.findOne({ email });
    // Always avoid account enumeration in API responses, return resetToken only for dev/staging outbox delivery
    if (!person) {
      return { requested: true };
    }
    const resetToken = randomToken(24);
    const now = this.now();
    await this.storage.persons.updateOne(
      { _id: person._id },
      {
        $set: {
          resetTokenDigest: sha256Hex(resetToken),
          resetExpiresAt: new Date(now.getTime() + 60 * 60 * 1000),
          updatedAt: now
        }
      }
    );
    const resetUrl = `${this.config.baseUrl}/recover?token=${encodeURIComponent(resetToken)}`;
    await this.emailService.send({
      kind: 'password_recovery',
      to: email,
      subject: 'Reset your SSOC password',
      text: `Reset your SSOC password by opening:\n${resetUrl}\n\nThis single-use link expires in 1 hour.`
    });
    const isProd = process.env.NODE_ENV === 'production';
    return { requested: true, ...(!isProd ? { resetToken } : {}) };
  }

  async resetPassword(token: string, newPassword: string) {
    if (!newPassword || newPassword.length < 10) {
      throw new DomainError('INVALID_INPUT', 'Password must be at least 10 characters');
    }
    const now = this.now();
    const person = await this.storage.persons.findOne({ resetTokenDigest: sha256Hex(token) });
    if (!person || !person.resetExpiresAt || person.resetExpiresAt.getTime() < now.getTime()) {
      throw new DomainError('EXPIRED', 'Reset token is invalid or expired');
    }
    await this.storage.withTransaction(async (session) => {
      await this.storage.persons.updateOne(
        { _id: person._id },
        {
          $set: { passwordHash: hashPassword(newPassword), updatedAt: now },
          $unset: { resetTokenDigest: '', resetExpiresAt: '' }
        },
        { session }
      );
      await this.storage.sessions.updateMany(
        { personId: person._id, revokedAt: { $exists: false } },
        { $set: { revokedAt: now } },
        { session }
      );
    });
    return { reset: true };
  }

  async login(input: { email: string; password: string; orgId?: string }) {
    const email = normalizeEmail(input.email);
    const person = await this.storage.persons.findOne({ email });
    if (!person || !verifyPassword(input.password, person.passwordHash)) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid email or password');
    }
    if (!person.emailVerified && !person.adminApproved) {
      throw new DomainError('FORBIDDEN', 'Verify your email address before signing in', {
        remedy: 'Complete email verification via /verify'
      });
    }

    const memberships = await this.storage.memberships
      .find({ personId: person._id, status: 'active' })
      .sort({ createdAt: 1 })
      .toArray();

    let activeOrgId = input.orgId;
    if (activeOrgId) {
      const allowed = memberships.some((m) => m.orgId === activeOrgId);
      if (!allowed) {
        throw new DomainError('NOT_FOUND', 'Workspace not found');
      }
    } else {
      activeOrgId = memberships[0]?.orgId;
    }

    const rawToken = randomToken(32);
    const csrfToken = randomToken(24);
    const now = this.now();
    const sessionId = newId('ses');
    await this.storage.sessions.insertOne({
      _id: sessionId,
      tokenDigest: sha256Hex(rawToken),
      csrfToken,
      personId: person._id,
      activeOrgId,
      expiresAt: new Date(now.getTime() + this.config.sessionTtlSeconds * 1000),
      createdAt: now
    });

    return {
      sessionToken: rawToken,
      csrfToken,
      sessionId,
      person: {
        id: person._id,
        email: person.email,
        name: person.name,
        emailVerified: Boolean(person.emailVerified),
        adminApproved: Boolean(person.adminApproved),
        mustChangePassword: Boolean(person.mustChangePassword)
      },
      activeOrgId,
      memberships: memberships.map((m) => ({
        orgId: m.orgId,
        memberId: m._id,
        role: m.role,
        zone: m.zone
      }))
    };
  }

  async logout(sessionToken: string) {
    const now = this.now();
    await this.storage.sessions.updateOne(
      { tokenDigest: sha256Hex(sessionToken) },
      { $set: { revokedAt: now } }
    );
    return { loggedOut: true };
  }

  async authenticateSession(sessionToken: string): Promise<WebSessionPrincipal> {
    if (!sessionToken) {
      throw new DomainError('UNAUTHENTICATED', 'Authentication required');
    }
    const now = this.now();
    const ses = await this.storage.sessions.findOne({ tokenDigest: sha256Hex(sessionToken) });
    if (!ses || ses.revokedAt || ses.expiresAt.getTime() <= now.getTime()) {
      throw new DomainError('UNAUTHENTICATED', 'Session expired or revoked');
    }
    const person = await this.storage.persons.findOne({ _id: ses.personId });
    if (!person || (!person.emailVerified && !person.adminApproved)) {
      throw new DomainError('UNAUTHENTICATED', 'Account unavailable');
    }
    let member: MembershipDoc | null = null;
    if (ses.activeOrgId) {
      member = await this.storage.memberships.findOne({
        orgId: ses.activeOrgId,
        personId: person._id,
        status: 'active'
      });
    }
    return {
      sessionId: ses._id,
      csrfToken: ses.csrfToken,
      personId: person._id,
      email: person.email,
      name: person.name,
      emailVerified: Boolean(person.emailVerified),
      adminApproved: Boolean(person.adminApproved),
      mustChangePassword: Boolean(person.mustChangePassword),
      activeOrgId: member ? ses.activeOrgId : undefined,
      memberId: member?._id,
      role: member?.role,
      zone: member?.zone
    };
  }

  async changePassword(
    principal: WebSessionPrincipal,
    input: { currentPassword: string; newPassword: string }
  ) {
    if (!input.newPassword || input.newPassword.length < 10) {
      throw new DomainError('INVALID_INPUT', 'New password must be at least 10 characters');
    }
    if (input.currentPassword === input.newPassword) {
      throw new DomainError('INVALID_INPUT', 'New password must differ from temporary password');
    }
    const person = await this.storage.persons.findOne({ _id: principal.personId });
    if (!person || !verifyPassword(input.currentPassword, person.passwordHash)) {
      throw new DomainError('UNAUTHENTICATED', 'Current password is incorrect');
    }
    const now = this.now();
    await this.storage.persons.updateOne(
      { _id: person._id },
      {
        $set: {
          passwordHash: hashPassword(input.newPassword),
          mustChangePassword: false,
          passwordChangedAt: now,
          updatedAt: now
        }
      }
    );
    // Revoke any other active sessions for this user, keep current session alive
    await this.storage.sessions.updateMany(
      { personId: person._id, _id: { $ne: principal.sessionId }, revokedAt: { $exists: false } },
      { $set: { revokedAt: now } }
    );
    if (principal.activeOrgId && principal.memberId && principal.role) {
      await appendEventAndOutbox(this.storage, undefined, {
        orgId: principal.activeOrgId,
        entityType: 'person',
        entityId: person._id,
        type: 'auth.password_changed',
        actorMemberId: principal.memberId,
        actorRole: principal.role,
        source: 'web',
        summary: `${person.email} changed password`,
        at: now
      });
    }
    return { changed: true, mustChangePassword: false };
  }

  async createWorkspace(
    principal: WebSessionPrincipal,
    input: {
      name: string;
      slug?: string;
      domain?: string;
      timezone?: string;
      profile?: string;
      simulationMode?: boolean;
      permittedChannels?: string[];
    }
  ) {
    const name = input.name.trim();
    if (!name) throw new DomainError('INVALID_INPUT', 'Workspace name is required');
    const slug = normalizeSlug(input.slug ?? name);
    const timezone = assertValidZone(input.timezone ?? 'UTC');
    const domain = normalizeDomain(input.domain);
    const now = this.now();
    const orgId = newId('org');
    const memberId = newId('mem');
    const domainChallenge = domain ? `ssoc-verify=${randomToken(18)}` : undefined;

    const orgDoc: OrganizationDoc = {
      _id: orgId,
      slug,
      name,
      domain,
      domainVerified: false,
      domainChallenge,
      timezone,
      policyVersion: 'pol_v1',
      rules: [
        'No unsolicited sending without human approval',
        'No keyword-based qualification; evaluate full transaction context',
        'Unknown dispatch locks destination and purpose pending reconciliation'
      ],
      allowedSectors: [],
      prohibitedIndustries: [],
      allowedTerritories: [],
      maxProjectHours: 20,
      dailyCapacityMinutes: 90,
      maxActiveDeals: 30,
      maxNewDecisions: 5,
      maxOutboundReviews: 8,
      holidays: [],
      simulationMode: input.simulationMode ?? true,
      permittedChannels: input.permittedChannels ?? ['test', 'manual'],
      profile: input.profile ?? `${name} workspace — configure actual offers, exclusions, and proof library before outreach.`,
      proofLibrary: [],
      version: 1,
      createdAt: now,
      updatedAt: now
    };

    try {
      await this.storage.withTransaction(async (session) => {
        await this.storage.organizations.insertOne(orgDoc, { session });
        await this.storage.memberships.insertOne(
          {
            _id: memberId,
            orgId,
            personId: principal.personId,
            email: principal.email,
            name: principal.name,
            role: 'owner',
            status: 'active',
            zone: timezone,
            dailyMinutes: 90,
            maxActiveDeals: 30,
            maxNewDecisions: 5,
            maxOutboundReviews: 8,
            leaveWindows: [],
            delegatedScope: [],
            senderBindings: [],
            version: 1,
            createdAt: now,
            updatedAt: now
          },
          { session }
        );
        await this.storage.sessions.updateOne(
          { _id: principal.sessionId },
          { $set: { activeOrgId: orgId } },
          { session }
        );
        await appendEventAndOutbox(this.storage, session, {
          orgId,
          entityType: 'organization',
          entityId: orgId,
          type: 'workspace.created',
          actorMemberId: memberId,
          actorRole: 'owner',
          source: 'web',
          summary: `Created workspace ${name}`,
          revision: 1,
          at: now
        });
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new DomainError('CONFLICT', `Workspace slug "${slug}" already exists`);
      }
      throw err;
    }

    return {
      orgId,
      memberId,
      slug,
      name,
      domain,
      domainChallenge,
      timezone,
      role: 'owner' as Role,
      simulationMode: orgDoc.simulationMode
    };
  }

  async switchWorkspace(principal: WebSessionPrincipal, orgId: string) {
    const member = await this.storage.memberships.findOne({
      orgId,
      personId: principal.personId,
      status: 'active'
    });
    if (!member) {
      throw new DomainError('NOT_FOUND', 'Workspace not found');
    }
    await this.storage.sessions.updateOne(
      { _id: principal.sessionId },
      { $set: { activeOrgId: orgId } }
    );
    return { activeOrgId: orgId, memberId: member._id, role: member.role, zone: member.zone };
  }

  async verifyDomainChallenge(principal: WebSessionPrincipal, challengeToken: string) {
    if (!principal.activeOrgId || !principal.memberId || principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only workspace owners can verify the organization domain');
    }
    const org = await requireOrg(this.storage, principal.activeOrgId);
    if (!org.domain || !org.domainChallenge || org.domainChallenge !== challengeToken) {
      throw new DomainError('INVALID_INPUT', 'Domain verification challenge does not match');
    }
    const now = this.now();
    await this.storage.organizations.updateOne(
      { _id: org._id },
      { $set: { domainVerified: true, updatedAt: now }, $inc: { version: 1 } }
    );
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: org._id,
      entityType: 'organization',
      entityId: org._id,
      type: 'organization.domain_verified',
      actorMemberId: principal.memberId,
      actorRole: 'owner',
      source: 'web',
      summary: `Verified domain ${org.domain}`,
      at: now
    });
    return { domain: org.domain, domainVerified: true };
  }

  async createInvitation(
    principal: WebSessionPrincipal,
    input: { email: string; role: Role; plannedContributorId?: string }
  ) {
    if (!principal.activeOrgId || !principal.memberId) {
      throw new DomainError('FORBIDDEN', 'Active workspace required');
    }
    if (principal.role !== 'owner' && principal.role !== 'manager') {
      throw new DomainError('FORBIDDEN', 'Only owners or managers can invite members');
    }
    if (input.role === 'owner' && principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can invite another owner');
    }
    const email = normalizeEmail(input.email);
    const now = this.now();
    const rawToken = randomToken(32);
    const inviteId = newId('inv');
    const expiresAt = new Date(now.getTime() + this.config.inviteTtlSeconds * 1000);
    const org = await requireOrg(this.storage, principal.activeOrgId);

    if (input.plannedContributorId) {
      const planned = await this.storage.plannedContributors.findOne({ _id: input.plannedContributorId, orgId: principal.activeOrgId });
      if (!planned) throw new DomainError('NOT_FOUND', 'Planned contributor not found');
    }

    await this.storage.withTransaction(async (session) => {
      await this.storage.invitations.insertOne(
        {
          _id: inviteId,
          orgId: principal.activeOrgId!,
          tokenDigest: sha256Hex(rawToken),
          email,
          role: input.role,
          expiresAt,
          plannedContributorId: input.plannedContributorId,
          createdByMemberId: principal.memberId!,
          createdAt: now
        },
        { session }
      );
      await appendEventAndOutbox(this.storage, session, {
        orgId: principal.activeOrgId!,
        entityType: 'invitation',
        entityId: inviteId,
        type: 'invitation.created',
        actorMemberId: principal.memberId!,
        actorRole: principal.role!,
        source: 'web',
        summary: `Invited ${email} as ${input.role}`,
        at: now
      });
    });

    const inviteUrl = `${this.config.baseUrl}/join?invite=${encodeURIComponent(rawToken)}`;
    const delivery = await this.emailService.send({
      orgId: principal.activeOrgId,
      kind: 'invitation',
      to: email,
      subject: `You're invited to ${org.name} on SSOC`,
      text: `${principal.name} invited you to join ${org.name} as ${input.role} on SSOC.\n\nAccept invitation (single-use, expires in 72h):\n${inviteUrl}`
    });
    const isProd = process.env.NODE_ENV === 'production';

    return {
      inviteId,
      email,
      role: input.role,
      expiresAt: expiresAt.toISOString(),
      emailStatus: delivery.status,
      ...(input.plannedContributorId ? { plannedContributorId: input.plannedContributorId } : {}),
      // Keep inviteUrl for manual owner sharing (never expose raw token in email delivery logs)
      inviteUrl,
      ...(!isProd ? { inviteToken: rawToken } : {})
    };
  }

  async revokeInvitation(principal: WebSessionPrincipal, inviteId: string) {
    if (!principal.activeOrgId || !principal.memberId || (principal.role !== 'owner' && principal.role !== 'manager')) {
      throw new DomainError('FORBIDDEN', 'Insufficient permissions to revoke invitations');
    }
    const now = this.now();
    const res = await this.storage.invitations.updateOne(
      { _id: inviteId, orgId: principal.activeOrgId, acceptedAt: { $exists: false } },
      { $set: { revokedAt: now } }
    );
    if (res.matchedCount === 0) {
      throw new DomainError('NOT_FOUND', 'Invitation not found or already accepted');
    }
    return { inviteId, revoked: true };
  }

  async acceptInvitation(principal: WebSessionPrincipal, inviteToken: string, zone?: string) {
    if (!inviteToken || inviteToken.length < 16) {
      throw new DomainError('INVALID_INPUT', 'Invalid invitation token');
    }
    const now = this.now();
    const digest = sha256Hex(inviteToken);

    return this.storage.withTransaction(async (session) => {
      const invite = await this.storage.invitations.findOne({ tokenDigest: digest }, { session });
      if (!invite) {
        throw new DomainError('NOT_FOUND', 'Invitation not found');
      }
      if (invite.revokedAt) {
        throw new DomainError('FORBIDDEN', 'Invitation has been revoked');
      }
      if (invite.acceptedAt) {
        throw new DomainError('CONFLICT', 'Invitation has already been used');
      }
      if (invite.expiresAt.getTime() <= now.getTime()) {
        throw new DomainError('EXPIRED', 'Invitation has expired');
      }
      if (invite.email !== principal.email) {
        throw new DomainError('FORBIDDEN', 'Invitation email does not match your verified account');
      }

      const org = await requireOrg(this.storage, invite.orgId, session);
      const memberZone = assertValidZone(zone ?? org.timezone);
      const memberId = newId('mem');

      // Check optional planned contributor mapping (explicit ID or matching unmapped targetEmail)
      const planned = invite.plannedContributorId
        ? await this.storage.plannedContributors.findOne({ _id: invite.plannedContributorId, orgId: invite.orgId, mappedMemberId: { $exists: false } }, { session })
        : await this.storage.plannedContributors.findOne({ orgId: invite.orgId, targetEmail: principal.email, mappedMemberId: { $exists: false } }, { session });

      try {
        await this.storage.memberships.insertOne(
          {
            _id: memberId,
            orgId: invite.orgId,
            personId: principal.personId,
            email: principal.email,
            name: principal.name,
            role: invite.role,
            status: 'active',
            zone: memberZone,
            dailyMinutes: org.dailyCapacityMinutes,
            maxActiveDeals: org.maxActiveDeals,
            maxNewDecisions: org.maxNewDecisions,
            maxOutboundReviews: org.maxOutboundReviews,
            leaveWindows: [],
            delegatedScope: [],
            senderBindings: [],
            ...(planned ? {
              capabilityProfile: {
                preferredRole: planned.proposedRole,
                strengths: planned.strengths,
                supervision: planned.supervision,
                reviewerEligible: planned.reviewerEligible,
                weeklyDeliveryMinutes: planned.weeklyDeliveryMinutes,
                notes: planned.responsibilities
              }
            } : {}),
            version: 1,
            createdAt: now,
            updatedAt: now
          },
          { session }
        );
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          throw new DomainError('CONFLICT', 'You are already a member of this workspace');
        }
        throw err;
      }

      if (planned) {
        await this.storage.plannedContributors.updateOne(
          { _id: planned._id, orgId: invite.orgId },
          { $set: { mappedMemberId: memberId, mappedAt: now, updatedAt: now } },
          { session }
        );
        // Transfer existing work items assigned to this planned contributor without recreating them
        await this.storage.workItems.updateMany(
          { orgId: invite.orgId, plannedContributorId: planned._id, $or: [{ ownerMemberId: { $exists: false } }, { ownerMemberId: null as unknown as string }] },
          { $set: { ownerMemberId: memberId, updatedAt: now }, $inc: { version: 1 } },
          { session }
        );
      }

      const upd = await this.storage.invitations.updateOne(
        { _id: invite._id, acceptedAt: { $exists: false } },
        { $set: { acceptedAt: now, acceptedByPersonId: principal.personId } },
        { session }
      );
      if (upd.modifiedCount !== 1) {
        throw new DomainError('CONFLICT', 'Invitation was already redeemed');
      }

      await this.storage.sessions.updateOne(
        { _id: principal.sessionId },
        { $set: { activeOrgId: invite.orgId } },
        { session }
      );

      await appendEventAndOutbox(this.storage, session, {
        orgId: invite.orgId,
        entityType: 'membership',
        entityId: memberId,
        type: 'membership.accepted',
        actorMemberId: memberId,
        actorRole: invite.role,
        source: 'web',
        summary: `${principal.email} accepted invitation as ${invite.role}`,
        revision: 1,
        at: now
      });

      return { orgId: invite.orgId, memberId, role: invite.role, zone: memberZone };
    });
  }

  async updateMemberRole(principal: WebSessionPrincipal, targetMemberId: string, role: Role) {
    if (!principal.activeOrgId || !principal.memberId || principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can change member roles');
    }
    const now = this.now();
    return this.storage.withTransaction(async (session) => {
      const target = await this.storage.memberships.findOne(
        { _id: targetMemberId, orgId: principal.activeOrgId, status: 'active' },
        { session }
      );
      if (!target) throw new DomainError('NOT_FOUND', 'Member not found');

      if (target.role === 'owner' && role !== 'owner') {
        const ownerCount = await this.storage.memberships.countDocuments(
          { orgId: principal.activeOrgId, role: 'owner', status: 'active' },
          { session }
        );
        if (ownerCount <= 1) {
          throw new DomainError('CONFLICT', 'Last owner cannot be demoted without accepted succession');
        }
      }
      await this.storage.memberships.updateOne(
        { _id: target._id, orgId: principal.activeOrgId },
        { $set: { role, updatedAt: now }, $inc: { version: 1 } },
        { session }
      );
      await appendEventAndOutbox(this.storage, session, {
        orgId: principal.activeOrgId!,
        entityType: 'membership',
        entityId: target._id,
        type: 'membership.role_updated',
        actorMemberId: principal.memberId!,
        actorRole: 'owner',
        source: 'web',
        summary: `Updated role for ${target.email} from ${target.role} to ${role}`,
        at: now
      });
      return { memberId: target._id, role };
    });
  }

  async removeMember(principal: WebSessionPrincipal, targetMemberId: string) {
    if (!principal.activeOrgId || !principal.memberId || principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can remove members');
    }
    const now = this.now();
    return this.storage.withTransaction(async (session) => {
      const target = await this.storage.memberships.findOne(
        { _id: targetMemberId, orgId: principal.activeOrgId, status: 'active' },
        { session }
      );
      if (!target) throw new DomainError('NOT_FOUND', 'Member not found');
      if (target.role === 'owner') {
        const ownerCount = await this.storage.memberships.countDocuments(
          { orgId: principal.activeOrgId, role: 'owner', status: 'active' },
          { session }
        );
        if (ownerCount <= 1) {
          throw new DomainError('CONFLICT', 'Last owner cannot remove self without accepted succession');
        }
      }
      await this.storage.memberships.updateOne(
        { _id: target._id, orgId: principal.activeOrgId },
        { $set: { status: 'removed', updatedAt: now }, $inc: { version: 1 } },
        { session }
      );
      // Immediately revoke all OAuth tokens and active web sessions for this org/member
      await this.storage.oauthTokens.updateMany(
        { orgId: principal.activeOrgId, memberId: target._id, revokedAt: { $exists: false } },
        { $set: { revokedAt: now } },
        { session }
      );
      await appendEventAndOutbox(this.storage, session, {
        orgId: principal.activeOrgId!,
        entityType: 'membership',
        entityId: target._id,
        type: 'membership.removed',
        actorMemberId: principal.memberId!,
        actorRole: 'owner',
        source: 'web',
        summary: `Removed ${target.email} and revoked host tokens`,
        at: now
      });
      return { memberId: target._id, status: 'removed' };
    });
  }

  async bindSender(
    principal: WebSessionPrincipal,
    input: { channel: string; address: string; label: string; providerAccountRef?: string; verified?: boolean }
  ) {
    if (!principal.activeOrgId || !principal.memberId) {
      throw new DomainError('FORBIDDEN', 'Active workspace required');
    }
    const member = await requireActiveMember(this.storage, principal.activeOrgId, principal.memberId);
    const now = this.now();
    const senderId = newId('snd');
    // Never allow user-supplied verified=true to forge a trusted sender in production
    const allowTrustedFlag = process.env.NODE_ENV !== 'production' && input.channel === 'test';
    const isVerified = allowTrustedFlag ? Boolean(input.verified) : false;
    const binding = {
      id: senderId,
      channel: input.channel.trim(),
      address: input.address.trim(),
      label: input.label.trim() || input.address.trim(),
      verified: isVerified,
      verifiedAt: isVerified ? now : undefined,
      providerAccountRef: input.providerAccountRef
    };
    await this.storage.memberships.updateOne(
      { _id: member._id, orgId: principal.activeOrgId },
      { $push: { senderBindings: binding }, $set: { updatedAt: now }, $inc: { version: 1 } }
    );
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: principal.activeOrgId,
      entityType: 'sender',
      entityId: senderId,
      type: 'sender.bound',
      actorMemberId: member._id,
      actorRole: member.role,
      source: 'web',
      summary: `Bound ${binding.channel} sender ${binding.address} (verified=${binding.verified})`,
      at: now
    });
    return binding;
  }

  async createCampaign(
    principal: WebSessionPrincipal,
    input: {
      name: string;
      market: string;
      segment: string;
      route: string;
      buyerRole: string;
      offer: string;
      objective?: string;
      targetBuyers?: string;
      sourceStrategy?: string;
      qualificationReasoning?: string;
      experiments?: string;
      contributors?: string[];
      sourcePermissions: string[];
      budgetMinutes: number;
      stopRule: string;
      active?: boolean;
      status?: 'draft' | 'pending_review' | 'active' | 'paused';
      studyId?: string;
    }
  ) {
    if (!principal.activeOrgId || !principal.memberId || principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can create or activate campaigns');
    }
    const now = this.now();
    const id = newId('cmp');
    const status = input.status ?? (input.active ? 'active' : 'draft');
    const active = status === 'active';
    const snapshot = {
      name: input.name.trim(),
      market: input.market.trim(),
      segment: input.segment.trim(),
      route: input.route.trim(),
      buyerRole: input.buyerRole.trim(),
      offer: input.offer.trim(),
      objective: input.objective?.trim(),
      targetBuyers: input.targetBuyers?.trim(),
      sourceStrategy: input.sourceStrategy?.trim(),
      qualificationReasoning: input.qualificationReasoning?.trim(),
      experiments: input.experiments?.trim(),
      budgetMinutes: input.budgetMinutes,
      stopRule: input.stopRule.trim(),
      contributors: input.contributors ?? []
    };
    await this.storage.campaigns.insertOne({
      _id: id,
      orgId: principal.activeOrgId,
      ...snapshot,
      sourcePermissions: input.sourcePermissions,
      active,
      status,
      ownerMemberId: principal.memberId,
      studyId: input.studyId,
      approvedByMemberId: active ? principal.memberId : undefined,
      approvedAt: active ? now : undefined,
      history: [{
        version: 1,
        status,
        summary: `Created campaign as ${status}`,
        changedByMemberId: principal.memberId,
        at: now,
        snapshot
      }],
      version: 1,
      createdAt: now,
      updatedAt: now
    });
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: principal.activeOrgId,
      entityType: 'campaign',
      entityId: id,
      type: `campaign.${status}`,
      actorMemberId: principal.memberId,
      actorRole: principal.role,
      source: 'web',
      summary: `Created campaign "${snapshot.name}" (${status})`,
      revision: 1,
      at: now
    });
    return { id, status, active, version: 1 };
  }

  async updateCampaign(
    principal: WebSessionPrincipal,
    campaignId: string,
    patch: Partial<{
      name: string;
      market: string;
      segment: string;
      route: string;
      active: boolean;
      budgetMinutes: number;
      stopRule: string;
      offer: string;
      buyerRole: string;
      objective: string;
      targetBuyers: string;
      sourceStrategy: string;
      qualificationReasoning: string;
      experiments: string;
      contributors: string[];
      ownerMemberId: string;
    }>
  ) {
    if (!principal.activeOrgId || !principal.memberId || principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can update campaigns');
    }
    const existing = await this.storage.campaigns.findOne({ _id: campaignId, orgId: principal.activeOrgId });
    if (!existing) throw new DomainError('NOT_FOUND', 'Campaign not found');
    const now = this.now();
    const nextVersion = existing.version + 1;
    const status = patch.active === true ? 'active' : patch.active === false ? 'paused' : (existing.status ?? (existing.active ? 'active' : 'paused'));
    const nextSet: Record<string, unknown> = { ...patch, status, updatedAt: now };
    if (patch.active !== undefined) nextSet.active = patch.active;
    const snapshot = {
      name: (patch.name ?? existing.name),
      market: (patch.market ?? existing.market),
      segment: (patch.segment ?? existing.segment),
      route: (patch.route ?? existing.route),
      buyerRole: (patch.buyerRole ?? existing.buyerRole),
      offer: (patch.offer ?? existing.offer),
      objective: (patch.objective ?? existing.objective),
      targetBuyers: (patch.targetBuyers ?? existing.targetBuyers),
      sourceStrategy: (patch.sourceStrategy ?? existing.sourceStrategy),
      qualificationReasoning: (patch.qualificationReasoning ?? existing.qualificationReasoning),
      experiments: (patch.experiments ?? existing.experiments),
      budgetMinutes: (patch.budgetMinutes ?? existing.budgetMinutes),
      stopRule: (patch.stopRule ?? existing.stopRule),
      contributors: (patch.contributors ?? existing.contributors ?? [])
    };
    const res = await this.storage.campaigns.findOneAndUpdate(
      { _id: campaignId, orgId: principal.activeOrgId },
      {
        $set: nextSet,
        $push: {
          history: {
            version: nextVersion,
            status,
            summary: `Updated: ${Object.keys(patch).join(', ')}`,
            changedByMemberId: principal.memberId,
            at: now,
            snapshot
          }
        },
        $inc: { version: 1 }
      },
      { returnDocument: 'after' }
    );
    if (!res) throw new DomainError('NOT_FOUND', 'Campaign not found');
    return res;
  }

  async transitionCampaign(
    principal: WebSessionPrincipal,
    campaignId: string,
    action: 'submit_review' | 'approve' | 'activate' | 'pause' | 'resume' | 'archive',
    note?: string
  ) {
    if (!principal.activeOrgId || !principal.memberId || principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can transition campaign lifecycle');
    }
    const existing = await this.storage.campaigns.findOne({ _id: campaignId, orgId: principal.activeOrgId });
    if (!existing) throw new DomainError('NOT_FOUND', 'Campaign not found');
    const cur = existing.status ?? (existing.active ? 'active' : 'paused');
    const transitions: Record<typeof action, { allowed: string[]; status: 'draft' | 'pending_review' | 'active' | 'paused' | 'archived'; active: boolean }> = {
      submit_review: { allowed: ['draft', 'paused'], status: 'pending_review', active: false },
      approve: { allowed: ['draft', 'pending_review'], status: 'active', active: true },
      activate: { allowed: ['draft', 'pending_review', 'paused'], status: 'active', active: true },
      pause: { allowed: ['active', 'pending_review'], status: 'paused', active: false },
      resume: { allowed: ['paused'], status: 'active', active: true },
      archive: { allowed: ['draft', 'pending_review', 'paused', 'ended', 'active'], status: 'archived', active: false }
    };
    const spec = transitions[action];
    if (!spec || !spec.allowed.includes(cur)) {
      throw new DomainError('CONFLICT', `Cannot ${action} campaign from status "${cur}"`);
    }
    const now = this.now();
    const nextVersion = existing.version + 1;
    const setPatch: Record<string, unknown> = { status: spec.status, active: spec.active, updatedAt: now };
    if (action === 'approve' || action === 'activate') {
      setPatch.approvedByMemberId = principal.memberId;
      setPatch.approvedAt = now;
    }
    const updated = await this.storage.campaigns.findOneAndUpdate(
      { _id: campaignId, orgId: principal.activeOrgId },
      {
        $set: setPatch,
        $push: {
          history: {
            version: nextVersion,
            status: spec.status,
            summary: note?.trim() ? `${action}: ${note.trim()}` : `Lifecycle -> ${spec.status}`,
            changedByMemberId: principal.memberId,
            at: now,
            snapshot: {
              name: existing.name,
              market: existing.market,
              segment: existing.segment,
              offer: existing.offer,
              route: existing.route,
              budgetMinutes: existing.budgetMinutes,
              stopRule: existing.stopRule
            }
          }
        },
        $inc: { version: 1 }
      },
      { returnDocument: 'after' }
    );
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: principal.activeOrgId,
      entityType: 'campaign',
      entityId: campaignId,
      type: `campaign.${spec.status}`,
      actorMemberId: principal.memberId,
      actorRole: principal.role,
      source: 'web',
      summary: `Campaign "${existing.name}" -> ${spec.status}`,
      revision: nextVersion,
      at: now
    });
    return updated;
  }

  async updateOrgPolicy(
    principal: WebSessionPrincipal,
    patch: Record<string, unknown>
  ) {
    if (!principal.activeOrgId || !principal.memberId || principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can update organization policy');
    }
    if (typeof patch.timezone === 'string') assertValidZone(patch.timezone);
    const now = this.now();
    const org = await requireOrg(this.storage, principal.activeOrgId);
    const nextPolicyVersion = `pol_v${org.version + 1}`;
    const wasApproved = isBusinessContextApproved(org);
    const explicitApprove = patch.approveBusinessContext === true;
    const defaultMetaStatus = (wasApproved || explicitApprove) ? 'owner_confirmed' : 'draft_edit';
    const { mongoSet, changedSections } = buildBusinessContextPatch(
      org,
      patch,
      defaultMetaStatus,
      now.toISOString(),
      {
        memberId: principal.memberId,
        name: principal.name,
        provenance: explicitApprove ? 'formal_owner_approval' : (wasApproved ? 'owner_revision' : 'manual_draft_edit')
      }
    );
    // When explicitly approving, promote prior draft_edit entries to owner_confirmed
    if (explicitApprove && mongoSet.businessContext && typeof mongoSet.businessContext === 'object') {
      const bc = mongoSet.businessContext as { fieldMeta?: Record<string, { status: string; authorMemberId?: string; authorName?: string; provenance?: string; updatedAt?: string }> };
      if (bc.fieldMeta) {
        for (const [k, meta] of Object.entries(bc.fieldMeta)) {
          if (meta.status === 'draft_edit') {
            bc.fieldMeta[k] = { ...meta, status: 'owner_confirmed', provenance: 'formal_owner_approval', updatedAt: now.toISOString() };
          }
        }
      }
    }
    // Allow direct owner-only top-level settings that live outside AI proposal whitelist
    for (const k of ['name', 'timezone', 'holidays', 'simulationMode'] as const) {
      if (k in patch) mongoSet[k] = patch[k];
    }
    const merged = { ...org, ...mongoSet, businessContext: mongoSet.businessContext } as OrganizationDoc;
    const isProfilePopulated = isOrgProfileConfigured(merged);
    if (explicitApprove && !isProfilePopulated) {
      throw new DomainError('INVALID_INPUT', 'Populate identity, positioning, capabilities, or offers before approving Business Context');
    }
    const nowApproved = wasApproved || explicitApprove;
    const shouldBumpVersion = (nowApproved && (explicitApprove || changedSections.length > 0));
    const nextCtxVersion = shouldBumpVersion
      ? (org.businessContextVersion ?? 0) + 1
      : (org.businessContextVersion ?? 0);

    const statusSet: Record<string, unknown> = {};
    if (explicitApprove) {
      statusSet.businessContextStatus = 'approved';
      statusSet.businessContextApprovedAt = org.businessContextApprovedAt ?? now;
      statusSet.businessContextApprovedByMemberId = principal.memberId;
      statusSet.onboardingCompletedAt = org.onboardingCompletedAt ?? now;
      statusSet.businessContextUpdatedAt = now;
      statusSet.businessContextVersion = Math.max(1, nextCtxVersion);
    } else if (wasApproved) {
      if (changedSections.length > 0) {
        statusSet.businessContextUpdatedAt = now;
        statusSet.businessContextVersion = Math.max(1, nextCtxVersion);
      }
    } else if (changedSections.length > 0) {
      // Manual edits on an unapproved org move it to 'draft', never auto-'approved'.
      statusSet.businessContextStatus = 'draft';
      statusSet.businessContextUpdatedAt = now;
    }

    await this.storage.organizations.updateOne(
      { _id: org._id },
      {
        $set: {
          ...mongoSet,
          policyVersion: nextPolicyVersion,
          ...statusSet,
          updatedAt: now
        },
        $inc: { version: 1 }
      }
    );
    if (shouldBumpVersion) {
      await this.storage.businessContextVersions.insertOne({
        _id: newId('bcv'),
        orgId: org._id,
        version: Math.max(1, nextCtxVersion),
        status: 'approved',
        summary: explicitApprove
          ? 'Owner explicitly approved Business Context'
          : `Owner updated: ${changedSections.join(', ')}`,
        changedSections: explicitApprove && changedSections.length === 0 ? ['explicit_approval'] : changedSections,
        snapshot: buildContextSnapshot(merged),
        source: 'web',
        actorMemberId: principal.memberId,
        createdAt: now
      });
    }
    await appendEventAndOutbox(this.storage, undefined, {
      orgId: org._id,
      entityType: 'organization',
      entityId: org._id,
      type: explicitApprove ? 'business_context.approved' : 'organization.policy_updated',
      actorMemberId: principal.memberId,
      actorRole: 'owner',
      source: 'web',
      summary: explicitApprove
        ? `Business Context explicitly approved -> v${Math.max(1, nextCtxVersion)}`
        : `Policy updated to ${nextPolicyVersion}`,
      revision: org.version + 1,
      at: now
    });
    return {
      orgId: org._id,
      policyVersion: nextPolicyVersion,
      businessContextStatus: nowApproved ? 'approved' : (changedSections.length > 0 ? 'draft' : (org.businessContextStatus ?? 'unconfigured')),
      businessContextVersion: nextCtxVersion,
      version: org.version + 1
    };
  }

  async addBusinessContextComment(
    principal: WebSessionPrincipal,
    input: { section?: string; text: string }
  ) {
    if (!principal.activeOrgId || !principal.memberId) {
      throw new DomainError('FORBIDDEN', 'Active workspace required');
    }
    const text = input.text.trim();
    if (!text) throw new DomainError('INVALID_INPUT', 'Comment cannot be empty');
    const doc = {
      _id: newId('bcc'),
      orgId: principal.activeOrgId,
      section: input.section?.trim() || undefined,
      authorMemberId: principal.memberId,
      authorName: principal.name,
      text,
      createdAt: this.now()
    };
    await this.storage.businessContextComments.insertOne(doc);
    return doc;
  }

  async migrateLegacyBusinessContext(principal: WebSessionPrincipal) {
    if (!principal.activeOrgId || !principal.memberId || principal.role !== 'owner') {
      throw new DomainError('FORBIDDEN', 'Only owners can run Business Context migration');
    }
    const org = await requireOrg(this.storage, principal.activeOrgId);
    const plan = planLegacyBusinessContextMigration(org);
    const now = this.now();
    if (plan.shouldApprove) {
      const nextCtxVersion = Math.max(1, org.businessContextVersion ?? 1);
      await this.storage.organizations.updateOne(
        { _id: org._id },
        {
          $set: {
            businessContextStatus: 'approved',
            businessContextApprovedAt: org.onboardingCompletedAt ?? now,
            businessContextApprovedByMemberId: principal.memberId,
            businessContextMigrationNote: plan.reason,
            businessContextVersion: nextCtxVersion,
            updatedAt: now
          }
        }
      );
      await this.storage.businessContextVersions.updateOne(
        { orgId: org._id, version: nextCtxVersion },
        {
          $setOnInsert: {
            _id: newId('bcv'),
            orgId: org._id,
            version: nextCtxVersion,
            summary: `Legacy migration (${plan.reason})`,
            changedSections: ['legacy_migration'],
            snapshot: buildContextSnapshot(org),
            source: 'web',
            actorMemberId: principal.memberId,
            createdAt: now
          }
        },
        { upsert: true }
      );
    } else if (plan.status === 'draft' && !org.businessContextStatus) {
      await this.storage.organizations.updateOne(
        { _id: org._id },
        { $set: { businessContextStatus: 'draft', businessContextMigrationNote: plan.reason, updatedAt: now } }
      );
    }
    return { orgId: org._id, ...plan };
  }

  async recordHostCapability(
    principal: WebSessionPrincipal,
    input: {
      clientId: string;
      hostLabel: string;
      status: 'confirmed' | 'unavailable' | 'needs_manual';
      capabilities: Record<string, string>;
      proof?: string;
      nextAction?: string;
    }
  ) {
    if (!principal.activeOrgId || !principal.memberId) {
      throw new DomainError('FORBIDDEN', 'Active workspace required');
    }
    const now = this.now();
    const id = `${principal.activeOrgId}:${principal.memberId}:${input.clientId}`;
    await this.storage.hostCapabilities.updateOne(
      { _id: id },
      {
        $set: {
          orgId: principal.activeOrgId,
          memberId: principal.memberId,
          clientId: input.clientId,
          hostLabel: input.hostLabel,
          status: input.status,
          capabilities: input.capabilities,
          testedAt: now,
          proof: input.proof,
          nextAction: input.nextAction
        }
      },
      { upsert: true }
    );
    return { id, status: input.status, testedAt: now.toISOString() };
  }
}
