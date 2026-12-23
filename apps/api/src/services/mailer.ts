import nodemailer from 'nodemailer';
import { getTenantSmtpConfig } from '../utils/tenantIntegrations';
import { messageWebhookUrl } from '../utils/messageTargets';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  /** Sent as-is to EMAIL_WEBHOOK_URL when the hospital has no SMTP server of its own. */
  webhookPayload: Record<string, unknown>;
}

/**
 * Sends one email through the hospital's own SMTP server (Settings > Integrations, or SMTP_* in the
 * environment), else through EMAIL_WEBHOOK_URL. Returns false when neither is set up.
 */
export async function sendEmail(tenantId: string, email: OutgoingEmail): Promise<boolean> {
  const smtp = await getTenantSmtpConfig(tenantId);
  if (smtp) {
    const port = parseInt(smtp.port, 10) || 587;
    await nodemailer
      .createTransport({
        host: smtp.host,
        port,
        secure: port === 465,
        requireTLS: port !== 465,
        auth: { user: smtp.user, pass: smtp.pass },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      })
      .sendMail({ from: smtp.fromEmail || smtp.user, to: email.to, subject: email.subject, text: email.text });
    return true;
  }

  const webhookUrl = messageWebhookUrl('EMAIL');
  if (!webhookUrl) return false;
  const resp = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(email.webhookPayload),
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) throw new Error(`Email webhook returned HTTP ${resp.status}`);
  return true;
}
