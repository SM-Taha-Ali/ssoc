import type { Storage } from '@ssoc/storage';
import { newId } from './audit.js';

export type EmailKind =
  | 'verification'
  | 'invitation'
  | 'password_recovery'
  | 'password_reset_confirmation'
  | 'security_alert';

export interface EmailSendResult {
  sent: boolean;
  status: 'sent' | 'failed' | 'unconfigured';
  provider: string;
  messageId?: string;
  error?: string;
}

/**
 * Genuine transactional email service using Resend HTTP API (zero extra deps).
 * Never silently reports delivered when no provider key is configured.
 * Never persists raw secrets or tokens in email_deliveries.
 */
export class EmailService {
  private readonly fromAddress: string;
  private readonly resendKey: string;

  constructor(
    private readonly storage: Storage,
    options?: { fromAddress?: string; resendApiKey?: string }
  ) {
    this.fromAddress = options?.fromAddress ?? process.env.SMTP_FROM ?? 'no-reply@quminai.com';
    this.resendKey = options?.resendApiKey ?? process.env.RESEND_API_KEY ?? '';
  }

  isConfigured(): boolean {
    return Boolean(this.resendKey && this.resendKey.trim().length > 0);
  }

  async send(params: {
    orgId?: string;
    kind: EmailKind;
    to: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<EmailSendResult> {
    const now = new Date();
    const deliveryId = newId('eml');

    if (!this.isConfigured()) {
      await this.storage.emailDeliveries.insertOne({
        _id: deliveryId,
        orgId: params.orgId,
        kind: params.kind,
        to: params.to,
        provider: 'unconfigured',
        status: 'unconfigured',
        error: 'RESEND_API_KEY not configured',
        at: now
      });
      return { sent: false, status: 'unconfigured', provider: 'unconfigured', error: 'Email provider not configured' };
    }

    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.resendKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: this.fromAddress,
          to: [params.to],
          subject: params.subject,
          text: params.text,
          ...(params.html ? { html: params.html } : {})
        })
      });
      const body = (await resp.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!resp.ok) {
        const error = body.message ?? `HTTP ${resp.status}`;
        await this.storage.emailDeliveries.insertOne({
          _id: deliveryId,
          orgId: params.orgId,
          kind: params.kind,
          to: params.to,
          provider: 'resend',
          status: 'failed',
          error,
          at: now
        });
        return { sent: false, status: 'failed', provider: 'resend', error };
      }
      await this.storage.emailDeliveries.insertOne({
        _id: deliveryId,
        orgId: params.orgId,
        kind: params.kind,
        to: params.to,
        provider: 'resend',
        status: 'sent',
        providerMessageId: body.id,
        at: now
      });
      return { sent: true, status: 'sent', provider: 'resend', messageId: body.id };
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Network error sending email';
      await this.storage.emailDeliveries.insertOne({
        _id: deliveryId,
        orgId: params.orgId,
        kind: params.kind,
        to: params.to,
        provider: 'resend',
        status: 'failed',
        error,
        at: now
      });
      return { sent: false, status: 'failed', provider: 'resend', error };
    }
  }
}
