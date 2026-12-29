import axios from 'axios';
import { BaseDeliveryDispatcher } from './BaseDeliveryDispatcher.js';

export class ResendEmailDispatcher extends BaseDeliveryDispatcher {
  constructor() {
    super('Resend Email Dispatcher', 'email');
  }

  async verify(integrationConfig = {}) {
    const apiKey = integrationConfig?.resend?.apiKey || process.env.RESEND_API_KEY;
    if (!apiKey) {
      throw new Error('Resend API key is missing in Settings → Delivery Channels.');
    }
    const resp = await axios.get('https://api.resend.com/domains', {
      headers: { Authorization: `Bearer ${apiKey}` },
      timeout: 8000
    });
    const domains = resp.data?.data || [];
    const verified = domains.filter((d) => d.status === 'verified').map((d) => d.name);
    return { ok: true, domainsCount: domains.length, verifiedDomains: verified };
  }

  async dispatch({ lead, subject, messageBody, companyProfile = {}, integrationConfig = {} }) {
    const toEmail = lead?.clientInfo?.email;
    if (!toEmail) {
      throw new Error('Client email address is missing for Resend email dispatch.');
    }

    const apiKey = integrationConfig?.resend?.apiKey || process.env.RESEND_API_KEY;
    if (!apiKey) {
      throw new Error('Resend API key is missing in Settings → Delivery Channels.');
    }

    const fromEmail =
      integrationConfig?.resend?.fromEmail ||
      companyProfile?.senderEmail ||
      'onboarding@resend.dev';

    const fromName = companyProfile?.senderName || companyProfile?.name || '';
    const formattedFrom = fromName && !fromEmail.includes('<') ? `"${fromName.replace(/"/g, '')}" <${fromEmail}>` : fromEmail;
    const safeHtml = String(messageBody || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>');

    try {
      const response = await axios.post(
        'https://api.resend.com/emails',
        {
          from: formattedFrom,
          to: [toEmail],
          reply_to: companyProfile?.senderEmail || undefined,
          subject: subject || `Regarding ${lead.title}`,
          text: messageBody,
          html: safeHtml
        },
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          timeout: 12000
        }
      );

      return {
        success: true,
        messageId: response.data?.id,
        channel: 'email',
        details: `Dispatched via Resend API to ${toEmail}`
      };
    } catch (err) {
      const msg = err.response?.data?.message || err.response?.data?.error || err.message;
      throw new Error(`Resend API error: ${msg}`);
    }
  }
}
