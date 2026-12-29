import nodemailer from 'nodemailer';
import { BaseDeliveryDispatcher } from './BaseDeliveryDispatcher.js';

export class SmtpEmailDispatcher extends BaseDeliveryDispatcher {
  constructor() {
    super('SMTP Email Dispatcher', 'email');
  }

  resolveConfig(integrationConfig = {}) {
    const smtp = integrationConfig?.smtp || {};
    const port = Number(smtp.port || process.env.SMTP_PORT || 587);
    const host = (smtp.host || process.env.SMTP_HOST || '').trim();
    const user = (smtp.user || process.env.SMTP_USER || '').trim();
    const pass = smtp.pass || process.env.SMTP_PASS || '';
    const secure = typeof smtp.secure === 'boolean' ? smtp.secure : port === 465;
    const fromEmail = (smtp.fromEmail || process.env.SMTP_FROM || user).trim();
    const fromName = (smtp.fromName || '').trim();
    return { host, port, user, pass, secure, fromEmail, fromName };
  }

  async verify(integrationConfig = {}) {
    const { host, port, user, pass, secure } = this.resolveConfig(integrationConfig);
    if (!host || !user || !pass) {
      throw new Error('Incomplete SMTP credentials: host, user, and password are required.');
    }
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 8000,
      socketTimeout: 12000
    });
    await transporter.verify();
    return { ok: true, host, port, user };
  }

  async dispatch({ lead, subject, messageBody, companyProfile = {}, integrationConfig = {} }) {
    const toEmail = lead?.clientInfo?.email;
    if (!toEmail) {
      throw new Error('Client email address is missing. Use manual dispatch or add the client email first.');
    }

    const { host, port, user, pass, secure, fromEmail, fromName } = this.resolveConfig(integrationConfig);
    if (!host || !user || !pass) {
      throw new Error('SMTP credentials are not configured in Settings → Delivery Channels (host, user, pass required).');
    }

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 8000,
      socketTimeout: 12000
    });

    const senderAddress = fromEmail || companyProfile.senderEmail || user;
    const senderName = fromName || companyProfile.senderName || companyProfile.name || 'Team';
    const replyTo = companyProfile.senderEmail || senderAddress;
    const safeHtml = String(messageBody || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>');

    const info = await transporter.sendMail({
      from: `"${senderName.replace(/"/g, '')}" <${senderAddress}>`,
      replyTo,
      to: toEmail,
      subject: subject || `Regarding ${lead.title}`,
      text: messageBody,
      html: safeHtml
    });

    return {
      success: true,
      messageId: info.messageId,
      channel: 'email',
      details: `Dispatched via SMTP to ${toEmail}`
    };
  }
}
