import crypto from 'node:crypto';
import type { Storage } from '@ssoc/storage';
import { newId } from './audit.js';

export type EmailKind =
  | 'verification'
  | 'invitation'
  | 'password_recovery'
  | 'password_reset_confirmation'
  | 'security_alert'
  | 'test';

export type EmailProviderId = 'gmail_api' | 'resend' | 'unconfigured';

export interface EmailSendResult {
  sent: boolean;
  status: 'sent' | 'failed' | 'unconfigured';
  provider: EmailProviderId;
  messageId?: string;
  error?: string;
}

export interface EmailMessage {
  orgId?: string;
  kind: EmailKind;
  to: string;
  subject: string;
  text: string;
  html?: string;
}

interface EmailProviderAdapter {
  id: Exclude<EmailProviderId, 'unconfigured'>;
  isConfigured(): boolean;
  send(fromAddress: string, fromName: string, msg: EmailMessage): Promise<{ messageId?: string }>;
}

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function buildMimeMessage(fromAddress: string, fromName: string, msg: EmailMessage): string {
  const safeFrom = fromName ? `"${fromName.replace(/["\r\n]/g, '')}" <${fromAddress}>` : fromAddress;
  const safeSubj = msg.subject.replace(/[\r\n]/g, ' ');
  const headers = [
    `From: ${safeFrom}`,
    `To: ${msg.to.replace(/[\r\n]/g, '')}`,
    `Subject: ${safeSubj}`,
    'MIME-Version: 1.0'
  ];
  if (msg.html) {
    const boundary = `ssoc_${crypto.randomBytes(8).toString('hex')}`;
    return [
      ...headers,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: 7bit',
      '',
      msg.text,
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: 7bit',
      '',
      msg.html,
      `--${boundary}--`
    ].join('\r\n');
  }
  return [
    ...headers,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    msg.text
  ].join('\r\n');
}

function createGmailApiAdapter(opts?: {
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  serviceAccountJson?: string;
  impersonateEmail?: string;
}): EmailProviderAdapter {
  const clientId = opts?.clientId ?? process.env.GMAIL_CLIENT_ID ?? '';
  const clientSecret = opts?.clientSecret ?? process.env.GMAIL_CLIENT_SECRET ?? '';
  const refreshToken = opts?.refreshToken ?? process.env.GMAIL_REFRESH_TOKEN ?? '';
  const saRaw = opts?.serviceAccountJson ?? process.env.GMAIL_SERVICE_ACCOUNT_JSON ?? '';
  const impersonateEmail = opts?.impersonateEmail ?? process.env.GMAIL_IMPERSONATE_EMAIL ?? '';

  const hasOAuth = Boolean(clientId.trim() && clientSecret.trim() && refreshToken.trim());
  const hasSA = Boolean(saRaw.trim() && impersonateEmail.trim());

  async function getAccessToken(): Promise<string> {
    if (hasOAuth) {
      const resp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId.trim(),
          client_secret: clientSecret.trim(),
          refresh_token: refreshToken.trim(),
          grant_type: 'refresh_token'
        })
      });
      const json = (await resp.json().catch(() => ({}))) as { access_token?: string; error_description?: string; error?: string };
      if (!resp.ok || !json.access_token) {
        throw new Error(json.error_description ?? json.error ?? `Gmail OAuth token error (HTTP ${resp.status})`);
      }
      return json.access_token;
    }

    // Google Workspace Service Account + Domain-Wide Delegation JWT grant (zero deps)
    const sa = JSON.parse(saRaw) as { client_email?: string; private_key?: string };
    if (!sa.client_email || !sa.private_key) {
      throw new Error('GMAIL_SERVICE_ACCOUNT_JSON must contain client_email and private_key');
    }
    const now = Math.floor(Date.now() / 1000);
    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = base64Url(JSON.stringify({
      iss: sa.client_email,
      sub: impersonateEmail.trim(),
      scope: 'https://www.googleapis.com/auth/gmail.send',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600
    }));
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    const sig = signer.sign(sa.private_key, 'base64url');
    const resp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${header}.${claims}.${sig}`
      })
    });
    const json = (await resp.json().catch(() => ({}))) as { access_token?: string; error_description?: string; error?: string };
    if (!resp.ok || !json.access_token) {
      throw new Error(json.error_description ?? json.error ?? `Gmail SA token error (HTTP ${resp.status})`);
    }
    return json.access_token;
  }

  return {
    id: 'gmail_api',
    isConfigured: () => hasOAuth || hasSA,
    async send(fromAddress, fromName, msg) {
      const accessToken = await getAccessToken();
      const raw = base64Url(buildMimeMessage(fromAddress, fromName, msg));
      const resp = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ raw })
      });
      const body = (await resp.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
      if (!resp.ok) {
        throw new Error(body.error?.message ?? `Gmail API HTTP ${resp.status}`);
      }
      return { messageId: body.id };
    }
  };
}

function createResendAdapter(apiKey?: string): EmailProviderAdapter {
  const key = apiKey ?? process.env.RESEND_API_KEY ?? '';
  return {
    id: 'resend',
    isConfigured: () => Boolean(key && key.trim().length > 0),
    async send(fromAddress, fromName, msg) {
      const from = fromName ? `${fromName} <${fromAddress}>` : fromAddress;
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key.trim()}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from,
          to: [msg.to],
          subject: msg.subject,
          text: msg.text,
          ...(msg.html ? { html: msg.html } : {})
        })
      });
      const body = (await resp.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!resp.ok) {
        throw new Error(body.message ?? `Resend HTTP ${resp.status}`);
      }
      return { messageId: body.id };
    }
  };
}

export interface EmailServiceOptions {
  provider?: 'auto' | 'gmail_api' | 'resend';
  fromAddress?: string;
  fromName?: string;
  resendApiKey?: string;
  gmailClientId?: string;
  gmailClientSecret?: string;
  gmailRefreshToken?: string;
  gmailServiceAccountJson?: string;
  gmailImpersonateEmail?: string;
}

/**
 * Interchangeable transactional email service supporting Google Workspace Gmail API
 * (with Send-As alias `no-reply@quminai.com` — zero extra mailbox needed) and Resend.
 * Never silently reports delivered when unconfigured, and never persists raw secrets or tokens.
 */
export class EmailService {
  private readonly fromAddress: string;
  private readonly fromName: string;
  private readonly requestedProvider: string;
  private readonly gmailAdapter: EmailProviderAdapter;
  private readonly resendAdapter: EmailProviderAdapter;

  constructor(
    private readonly storage: Storage,
    options?: EmailServiceOptions
  ) {
    this.fromAddress = options?.fromAddress ?? process.env.SMTP_FROM ?? 'no-reply@quminai.com';
    this.fromName = options?.fromName ?? process.env.SMTP_FROM_NAME ?? 'QuminAI SSOC';
    this.requestedProvider = (options?.provider ?? process.env.EMAIL_PROVIDER ?? 'auto').toLowerCase();
    this.gmailAdapter = createGmailApiAdapter({
      clientId: options?.gmailClientId,
      clientSecret: options?.gmailClientSecret,
      refreshToken: options?.gmailRefreshToken,
      serviceAccountJson: options?.gmailServiceAccountJson,
      impersonateEmail: options?.gmailImpersonateEmail
    });
    this.resendAdapter = createResendAdapter(options?.resendApiKey);
  }

  private resolveAdapter(): EmailProviderAdapter | null {
    if (this.requestedProvider === 'gmail_api') {
      return this.gmailAdapter.isConfigured() ? this.gmailAdapter : null;
    }
    if (this.requestedProvider === 'resend') {
      return this.resendAdapter.isConfigured() ? this.resendAdapter : null;
    }
    // 'auto': prefer Google Workspace Gmail API when configured, then Resend
    if (this.gmailAdapter.isConfigured()) return this.gmailAdapter;
    if (this.resendAdapter.isConfigured()) return this.resendAdapter;
    return null;
  }

  getActiveProvider(): EmailProviderId {
    return this.resolveAdapter()?.id ?? 'unconfigured';
  }

  isConfigured(): boolean {
    return this.resolveAdapter() !== null;
  }

  getConfigStatus() {
    const active = this.getActiveProvider();
    return {
      activeProvider: active,
      configured: active !== 'unconfigured',
      fromAddress: this.fromAddress,
      fromName: this.fromName,
      requestedProvider: this.requestedProvider,
      providers: {
        gmail_api: {
          configured: this.gmailAdapter.isConfigured(),
          modes: ['OAuth refresh token (GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN)', 'Service account delegation (GMAIL_SERVICE_ACCOUNT_JSON, GMAIL_IMPERSONATE_EMAIL)']
        },
        resend: {
          configured: this.resendAdapter.isConfigured(),
          envVars: ['RESEND_API_KEY']
        }
      },
      workspaceAliasGuide: [
        'In Google Workspace Admin, add no-reply@quminai.com as an alternate email (alias) on an existing mailbox — no extra paid mailbox required.',
        'In Gmail Settings → Accounts → Send mail as, add no-reply@quminai.com as a verified alias.',
        'Existing MX (smtp.google.com) and SPF (v=spf1 include:_spf.google.com ~all) already authorize Google Workspace sending.',
        'Set EMAIL_PROVIDER=gmail_api, SMTP_FROM=no-reply@quminai.com, and either Gmail OAuth or Service Account env vars on Vercel.'
      ]
    };
  }

  async send(params: EmailMessage & { retriedFromId?: string }): Promise<EmailSendResult> {
    const now = new Date();
    const deliveryId = newId('eml');
    const adapter = this.resolveAdapter();

    if (!adapter) {
      await this.storage.emailDeliveries.insertOne({
        _id: deliveryId,
        orgId: params.orgId,
        kind: params.kind,
        to: params.to,
        subject: params.subject,
        provider: 'unconfigured',
        status: 'unconfigured',
        error: `No email provider configured (requested=${this.requestedProvider})`,
        attemptCount: 1,
        retriedFromId: params.retriedFromId,
        at: now
      });
      return { sent: false, status: 'unconfigured', provider: 'unconfigured', error: 'Email provider not configured' };
    }

    try {
      const result = await adapter.send(this.fromAddress, this.fromName, params);
      await this.storage.emailDeliveries.insertOne({
        _id: deliveryId,
        orgId: params.orgId,
        kind: params.kind,
        to: params.to,
        subject: params.subject,
        provider: adapter.id,
        status: 'sent',
        providerMessageId: result.messageId,
        attemptCount: 1,
        retriedFromId: params.retriedFromId,
        at: now
      });
      return { sent: true, status: 'sent', provider: adapter.id, messageId: result.messageId };
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Network error sending email';
      await this.storage.emailDeliveries.insertOne({
        _id: deliveryId,
        orgId: params.orgId,
        kind: params.kind,
        to: params.to,
        subject: params.subject,
        provider: adapter.id,
        status: 'failed',
        error,
        attemptCount: 1,
        retriedFromId: params.retriedFromId,
        at: now
      });
      return { sent: false, status: 'failed', provider: adapter.id, error };
    }
  }

  async sendTestEmail(orgId: string, to: string): Promise<EmailSendResult> {
    return this.send({
      orgId,
      kind: 'test',
      to,
      subject: 'SSOC transactional email verification test',
      text: `This test confirms SSOC transactional email delivery from ${this.fromAddress} is working.`
    });
  }

  async listDeliveries(orgId: string, limit = 30) {
    return this.storage.emailDeliveries
      .find({ $or: [{ orgId }, { orgId: { $exists: false } }] })
      .sort({ at: -1 })
      .limit(Math.min(100, Math.max(1, limit)))
      .toArray();
  }

  async retryDelivery(orgId: string, deliveryId: string) {
    const existing = await this.storage.emailDeliveries.findOne({ _id: deliveryId });
    if (!existing) {
      return { retried: false, reason: 'Delivery record not found' };
    }
    if (existing.orgId && existing.orgId !== orgId) {
      return { retried: false, reason: 'Delivery record belongs to another workspace' };
    }
    // Security rule: raw verification/reset/invite tokens are NEVER stored in email_deliveries.
    if (['verification', 'invitation', 'password_recovery'].includes(existing.kind)) {
      return {
        retried: false,
        requiresReissue: true,
        reason: `For security, raw tokens for ${existing.kind.replace(/_/g, ' ')} emails are never stored. Reissue a fresh ${existing.kind.replace(/_/g, ' ')} instead.`
      };
    }
    const result = await this.send({
      orgId,
      kind: (existing.kind as EmailKind) || 'test',
      to: existing.to,
      subject: existing.subject ?? 'SSOC notification retry',
      text: `Retry of SSOC notification (${existing.kind}) from ${this.fromAddress}.`,
      retriedFromId: existing._id
    });
    await this.storage.emailDeliveries.updateOne(
      { _id: existing._id },
      { $inc: { attemptCount: 1 }, $set: { lastRetryAt: new Date() } }
    );
    return { retried: result.sent, result };
  }
}
