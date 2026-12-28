import crypto from 'crypto';
import { prisma } from '@enterprise-hms/database';
import { messageWebhookUrl } from '../utils/messageTargets';
import { sendEmail } from './mailer';
import { getTenantSmtpConfig } from '../utils/tenantIntegrations';

const DPDP_CONFIG_KEY = 'dpdp_webhook_config';
let cachedDpdpConfig: { webhookUrl?: string; secret?: string; loadedAt: number } | null = null;

export async function loadDpdpWebhookConfig(): Promise<{ webhookUrl?: string; secret?: string }> {
  if (cachedDpdpConfig && Date.now() - cachedDpdpConfig.loadedAt < 30_000) {
    return cachedDpdpConfig;
  }
  try {
    const row = await prisma.systemSetting.findFirst({
      where: { key: DPDP_CONFIG_KEY },
      orderBy: { updatedAt: 'desc' },
    });
    if (row?.value) {
      const parsed = JSON.parse(row.value);
      cachedDpdpConfig = {
        webhookUrl: typeof parsed.webhookUrl === 'string' && parsed.webhookUrl.trim() ? parsed.webhookUrl.trim() : undefined,
        secret: typeof parsed.secret === 'string' && parsed.secret.trim() ? parsed.secret.trim() : undefined,
        loadedAt: Date.now(),
      };
      return cachedDpdpConfig;
    }
  } catch {
    // Ignore DB parse/read fallback
  }
  cachedDpdpConfig = { loadedAt: Date.now() };
  return {};
}

export async function saveDpdpWebhookConfig(
  tenantId: string,
  input: { webhookUrl: string; secret?: string }
): Promise<{ webhookUrl?: string; secretConfigured: boolean }> {
  const cleanUrl = input.webhookUrl.trim();
  const prev = await loadDpdpWebhookConfig();
  const nextSecret =
    input.secret !== undefined ? input.secret.trim() : prev.secret || '';

  const payload = JSON.stringify({
    webhookUrl: cleanUrl,
    secret: nextSecret,
  });

  const existing = await prisma.systemSetting.findFirst({
    where: { tenantId, key: DPDP_CONFIG_KEY },
  });
  if (existing) {
    await prisma.systemSetting.update({
      where: { id: existing.id },
      data: { value: payload },
    });
  } else {
    await prisma.systemSetting.create({
      data: { tenantId, key: DPDP_CONFIG_KEY, value: payload },
    });
  }

  cachedDpdpConfig = {
    webhookUrl: cleanUrl || undefined,
    secret: nextSecret || undefined,
    loadedAt: Date.now(),
  };

  return {
    webhookUrl: cleanUrl || undefined,
    secretConfigured: Boolean(nextSecret || getWebhookSigningSecret()),
  };
}

export function getWebhookSigningSecret(overrideSecret?: string): string | null {
  if (overrideSecret && overrideSecret.trim()) return overrideSecret.trim();
  const s = (process.env.DPDP_WEBHOOK_SECRET || process.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  return s || null;
}

export function signWebhookPayload(rawBody: string, timestamp: string, secret: string): string {
  const hmac = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return `sha256=${hmac}`;
}

export function verifyWebhookSignature(
  rawBody: string,
  timestamp: string,
  signatureHeader: string,
  secret: string
): boolean {
  const expected = signWebhookPayload(rawBody, timestamp, secret);
  const a = Buffer.from(expected);
  const b = Buffer.from(signatureHeader || '');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function maskWebhookUrl(url?: string): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const pathPart = u.pathname.length > 10 ? `${u.pathname.slice(0, 8)}...` : u.pathname;
    return `${u.origin}${pathPart}`;
  } catch {
    return 'Configured (custom endpoint)';
  }
}

async function postJsonWithBackoff(
  url: string,
  payload: Record<string, unknown>,
  maxAttempts = 3,
  secretOverride?: string
): Promise<{ status: number; requestId: string; attempts: number; signed: boolean; responseSnippet?: string }> {
  const rawBody = JSON.stringify(payload);
  const signingSecret = getWebhookSigningSecret(secretOverride);
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-HMS-Timestamp': timestamp,
      'X-HMS-Attempt': String(attempt),
    };
    if (signingSecret) {
      headers['X-HMS-Signature'] = signWebhookPayload(rawBody, timestamp, signingSecret);
    }

    try {
      const resp = await fetch(url, { method: 'POST', headers, body: rawBody });
      const text = await resp.text().catch(() => '');
      const responseSnippet = text ? text.slice(0, 200) : undefined;
      if (resp.ok) {
        return {
          status: resp.status,
          requestId: resp.headers.get('x-request-id') || `DEL-${Date.now()}`,
          attempts: attempt,
          signed: Boolean(signingSecret),
          responseSnippet,
        };
      }
      lastError = new Error(`Delivery provider returned HTTP ${resp.status}${responseSnippet ? `: ${responseSnippet}` : ''}`);
      // Do not retry client 4xx errors
      if (resp.status >= 400 && resp.status < 500) {
        throw lastError;
      }
    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error('Delivery failed');
      if (lastError.message.includes('HTTP 4')) throw lastError;
    }

    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
    }
  }

  throw lastError || new Error('Webhook delivery failed after retries');
}

export interface NotificationDispatchInput {
  incidentId: string;
  recipientCategory: 'HOSPITAL' | 'DPB' | 'DATA_PRINCIPALS';
  recipientTarget: string;
  deliveryChannel?: 'EMAIL' | 'WEBHOOK' | 'SMS';
}

export function resolveConfiguredProvider(channel: string): {
  configured: boolean;
  providerName: string;
  webhookUrl?: string;
} {
  const dpdpWebhook = process.env.DPDP_INCIDENT_WEBHOOK_URL || process.env.DPDP_WEBHOOK_URL;
  const emailWebhook = messageWebhookUrl('EMAIL');
  const smsWebhook = messageWebhookUrl('SMS');
  if (channel === 'WEBHOOK' && dpdpWebhook) {
    return {
      configured: true,
      providerName: 'HTTP_WEBHOOK',
      webhookUrl: dpdpWebhook,
    };
  }
  if (channel === 'EMAIL' && emailWebhook) {
    return {
      configured: true,
      providerName: 'EMAIL_WEBHOOK',
      webhookUrl: emailWebhook,
    };
  }
  if (channel === 'SMS' && smsWebhook) {
    return {
      configured: true,
      providerName: 'SMS_WEBHOOK',
      webhookUrl: smsWebhook,
    };
  }
  return {
    configured: false,
    providerName: 'UNCONFIGURED',
  };
}

export async function dispatchIncidentNotification(input: NotificationDispatchInput) {
  const incident = await prisma.securityIncident.findUnique({
    where: { id: input.incidentId },
  });
  if (!incident) {
    throw new Error('Security incident not found');
  }

  const channel = input.deliveryChannel || 'WEBHOOK';
  const storedWebhook = channel === 'WEBHOOK' ? await loadDpdpWebhookConfig() : {};
  let provider: { configured: boolean; providerName: string; webhookUrl?: string } =
    channel === 'WEBHOOK' && storedWebhook.webhookUrl
      ? { configured: true, providerName: 'HTTP_WEBHOOK', webhookUrl: storedWebhook.webhookUrl }
      : resolveConfiguredProvider(channel);
  if (!provider.configured && channel === 'EMAIL') {
    const smtpCfg = await getTenantSmtpConfig(incident.tenantId || '');
    if (smtpCfg) {
      provider = { configured: true, providerName: 'SMTP' };
    }
  }

  const notification = await prisma.incidentNotification.create({
    data: {
      incidentId: incident.id,
      tenantId: incident.tenantId,
      recipientCategory: input.recipientCategory,
      recipientTarget: input.recipientTarget,
      deliveryChannel: channel,
      deliveryProvider: provider.providerName,
      deliveryStatus: provider.configured ? 'PENDING' : 'NOT_CONFIGURED',
      attemptCount: provider.configured ? 1 : 0,
      retryHistory: [],
    },
  });

  if (!provider.configured) {
    return prisma.incidentNotification.update({
      where: { id: notification.id },
      data: {
        deliveryStatus: 'NOT_CONFIGURED',
        failureReason: `No ${channel} delivery provider is configured in environment variables.`,
      },
    });
  }

  return attemptDelivery(notification.id, incident, provider);
}

export async function retryIncidentNotification(notificationId: string) {
  const notification = await prisma.incidentNotification.findUnique({
    where: { id: notificationId },
    include: { incident: true },
  });
  if (!notification) {
    throw new Error('Incident notification not found');
  }

  const storedWebhook = notification.deliveryChannel === 'WEBHOOK' ? await loadDpdpWebhookConfig() : {};
  let provider: { configured: boolean; providerName: string; webhookUrl?: string } =
    notification.deliveryChannel === 'WEBHOOK' && storedWebhook.webhookUrl
      ? { configured: true, providerName: 'HTTP_WEBHOOK', webhookUrl: storedWebhook.webhookUrl }
      : resolveConfiguredProvider(notification.deliveryChannel);
  if (!provider.configured && notification.deliveryChannel === 'EMAIL') {
    const smtpCfg = await getTenantSmtpConfig(notification.tenantId || '');
    if (smtpCfg) {
      provider = { configured: true, providerName: 'SMTP' };
    }
  }
  if (!provider.configured) {
    const history = Array.isArray(notification.retryHistory) ? [...(notification.retryHistory as any[])] : [];
    history.push({
      attempt: notification.attemptCount + 1,
      at: new Date().toISOString(),
      status: 'NOT_CONFIGURED',
      reason: `No ${notification.deliveryChannel} delivery provider configured.`,
    });
    return prisma.incidentNotification.update({
      where: { id: notification.id },
      data: {
        deliveryStatus: 'NOT_CONFIGURED',
        attemptCount: notification.attemptCount + 1,
        failureReason: `No ${notification.deliveryChannel} delivery provider configured.`,
        retryHistory: history,
      },
    });
  }

  return attemptDelivery(notification.id, notification.incident, provider);
}

async function attemptDelivery(
  notificationId: string,
  incident: {
    id: string;
    incidentNumber: string;
    severity: string;
    title: string;
    detectedAt: Date;
    dpbNotificationDueAt: Date;
  },
  provider: { configured: boolean; providerName: string; webhookUrl?: string }
) {
  const existing = await prisma.incidentNotification.findUnique({ where: { id: notificationId } });
  const history = Array.isArray(existing?.retryHistory) ? [...(existing?.retryHistory as any[])] : [];
  const attemptNum = (existing?.attemptCount || 0) + (existing?.deliveryStatus === 'FAILED' ? 1 : 0);

  try {
    let result: { attempts: number; requestId: string; signed: boolean };
    if (provider.providerName === 'SMTP' && existing?.recipientTarget?.includes('@')) {
      const sent = await sendEmail(existing.tenantId || '', {
        to: existing.recipientTarget,
        subject: `[DPDP Incident ${incident.incidentNumber}] ${incident.title}`,
        text: `Security Incident: ${incident.incidentNumber}\nSeverity: ${incident.severity}\nTitle: ${incident.title}\nDetected: ${incident.detectedAt.toISOString()}\nDPB Notification Due: ${incident.dpbNotificationDueAt.toISOString()}`,
        webhookPayload: {
          event: 'DPDP_INCIDENT_NOTIFICATION',
          incidentId: incident.id,
          incidentNumber: incident.incidentNumber,
          severity: incident.severity,
          title: incident.title,
        },
      });
      if (!sent) throw new Error('SMTP configuration missing');
      result = { attempts: 1, requestId: `smtp-${Date.now()}`, signed: false };
    } else if (!provider.webhookUrl) {
      throw new Error(`Provider ${provider.providerName} transport requires webhook URL or SMTP mailer.`);
    } else {
      result = await postJsonWithBackoff(provider.webhookUrl, {
        event: 'DPDP_INCIDENT_NOTIFICATION',
        incidentId: incident.id,
        incidentNumber: incident.incidentNumber,
        severity: incident.severity,
        title: incident.title,
        recipientCategory: existing?.recipientCategory,
        recipientTarget: existing?.recipientTarget,
        detectedAt: incident.detectedAt,
        dpbNotificationDueAt: incident.dpbNotificationDueAt,
      });
    }

    const now = new Date();
    const providerRef = result.requestId;
    history.push({
      attempt: Math.max(attemptNum, result.attempts),
      at: now.toISOString(),
      status: 'SENT',
      providerRef,
      signed: result.signed,
    });

    const updated = await prisma.incidentNotification.update({
      where: { id: notificationId },
      data: {
        deliveryStatus: 'SENT',
        deliveredAt: now,
        providerReference: providerRef,
        failureReason: null,
        attemptCount: Math.max(attemptNum, result.attempts),
        retryHistory: history,
      },
    });

    // Stamp parent SecurityIncident timestamp ONLY after verified delivery
    if (existing?.recipientCategory === 'HOSPITAL') {
      await prisma.securityIncident.update({
        where: { id: incident.id },
        data: { hospitalNotifiedAt: now },
      });
    } else if (existing?.recipientCategory === 'DPB') {
      await prisma.securityIncident.update({
        where: { id: incident.id },
        data: { dpbNotifiedAt: now, status: 'NOTIFIED' },
      });
    } else if (existing?.recipientCategory === 'DATA_PRINCIPALS') {
      await prisma.securityIncident.update({
        where: { id: incident.id },
        data: { principalsNotifiedAt: now },
      });
    }

    return updated;
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : 'Delivery failed';
    history.push({
      attempt: Math.max(attemptNum, 1),
      at: new Date().toISOString(),
      status: 'FAILED',
      reason,
    });
    return prisma.incidentNotification.update({
      where: { id: notificationId },
      data: {
        deliveryStatus: 'FAILED',
        attemptCount: Math.max(attemptNum, 1),
        failureReason: reason,
        retryHistory: history,
      },
    });
  }
}

export interface DpdpDeliveryLogEntry {
  id: string;
  event: string;
  status: 'SENT' | 'FAILED' | 'NOT_CONFIGURED';
  httpStatus?: number;
  responseSnippet?: string;
  attempts: number;
  signed: boolean;
  deliveredAt: string;
  providerReference?: string;
  error?: string;
}

export async function getDpdpWebhookStatus(tenantId?: string) {
  const stored = await loadDpdpWebhookConfig();
  const envUrl = (process.env.DPDP_INCIDENT_WEBHOOK_URL || process.env.DPDP_WEBHOOK_URL || '').trim();
  const effectiveUrl = stored.webhookUrl || envUrl || undefined;
  const provider = effectiveUrl
    ? { configured: true, providerName: 'HTTP_WEBHOOK', webhookUrl: effectiveUrl }
    : resolveConfiguredProvider('WEBHOOK');
  const signatureEnabled = Boolean(getWebhookSigningSecret(stored.secret));

  const [notifications, pingSettings] = await Promise.all([
    prisma.incidentNotification.findMany({
      where: tenantId ? { tenantId } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        deliveryChannel: true,
        deliveryStatus: true,
        deliveredAt: true,
        createdAt: true,
        attemptCount: true,
        failureReason: true,
        providerReference: true,
      },
    }),
    prisma.systemSetting.findMany({
      where: {
        key: 'dpdp_webhook_delivery_log',
        ...(tenantId ? { tenantId } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      take: 5,
    }),
  ]);

  const pingEntries: DpdpDeliveryLogEntry[] = [];
  for (const s of pingSettings) {
    try {
      const parsed = JSON.parse(s.value);
      if (Array.isArray(parsed)) pingEntries.push(...parsed);
    } catch {}
  }

  const incidentEntries: DpdpDeliveryLogEntry[] = notifications.map((n) => ({
    id: n.id,
    event: `INCIDENT_${n.deliveryChannel}`,
    status: (n.deliveryStatus as any) || 'FAILED',
    attempts: n.attemptCount || 1,
    signed: signatureEnabled,
    deliveredAt: (n.deliveredAt || n.createdAt).toISOString(),
    providerReference: n.providerReference || undefined,
    error: n.failureReason || undefined,
  }));

  const recentDeliveries = [...pingEntries, ...incidentEntries]
    .sort((a, b) => new Date(b.deliveredAt).getTime() - new Date(a.deliveredAt).getTime())
    .slice(0, 10);

  const latest = recentDeliveries[0] || null;
  return {
    configured: provider.configured,
    providerName: provider.providerName,
    endpointMasked: maskWebhookUrl(provider.webhookUrl),
    signatureEnabled,
    lastDeliveryAt: latest?.deliveredAt || null,
    lastDeliveryStatus: latest?.status || null,
    lastError: latest?.error || null,
    recentDeliveries,
  };
}

export async function sendDpdpWebhookTestPing(tenantId: string, triggeredByUserId?: string) {
  const stored = await loadDpdpWebhookConfig();
  const envUrl = (process.env.DPDP_INCIDENT_WEBHOOK_URL || process.env.DPDP_WEBHOOK_URL || '').trim();
  const effectiveUrl = stored.webhookUrl || envUrl || undefined;
  const provider = effectiveUrl
    ? { configured: true, providerName: 'HTTP_WEBHOOK', webhookUrl: effectiveUrl }
    : resolveConfiguredProvider('WEBHOOK');
  const now = new Date().toISOString();
  let entry: DpdpDeliveryLogEntry;

  if (!provider.configured || !provider.webhookUrl) {
    entry = {
      id: `PING-${Date.now()}`,
      event: 'DPDP_TEST_PING',
      status: 'NOT_CONFIGURED',
      attempts: 0,
      signed: false,
      deliveredAt: now,
      error: 'DPDP webhook URL is not configured. Save a webhook URL in Platform Privacy settings or set DPDP_INCIDENT_WEBHOOK_URL.',
    };
  } else {
    try {
      const res = await postJsonWithBackoff(
        provider.webhookUrl,
        {
          event: 'DPDP_TEST_PING',
          tenantId,
          triggeredByUserId: triggeredByUserId || null,
          timestamp: now,
          message: 'Enterprise HMS DPDP webhook verification ping',
        },
        3,
        stored.secret
      );
      entry = {
        id: `PING-${Date.now()}`,
        event: 'DPDP_TEST_PING',
        status: 'SENT',
        httpStatus: res.status,
        responseSnippet: res.responseSnippet,
        attempts: res.attempts,
        signed: res.signed,
        deliveredAt: now,
        providerReference: res.requestId,
      };
    } catch (err: unknown) {
      entry = {
        id: `PING-${Date.now()}`,
        event: 'DPDP_TEST_PING',
        status: 'FAILED',
        attempts: 3,
        signed: Boolean(getWebhookSigningSecret(stored.secret)),
        deliveredAt: now,
        error: err instanceof Error ? err.message : 'Test ping failed',
      };
    }
  }

  // Persist last 10 test pings in SystemSetting for audit/history
  const existing = await prisma.systemSetting.findFirst({
    where: { tenantId, key: 'dpdp_webhook_delivery_log' },
  });
  let logs: DpdpDeliveryLogEntry[] = [];
  if (existing?.value) {
    try {
      const parsed = JSON.parse(existing.value);
      if (Array.isArray(parsed)) logs = parsed;
    } catch {}
  }
  logs = [entry, ...logs].slice(0, 10);

  if (existing) {
    await prisma.systemSetting.update({
      where: { id: existing.id },
      data: { value: JSON.stringify(logs) },
    });
  } else {
    await prisma.systemSetting.create({
      data: { tenantId, key: 'dpdp_webhook_delivery_log', value: JSON.stringify(logs) },
    });
  }

  return entry;
}
