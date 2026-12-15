import { prisma } from '@enterprise-hms/database';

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
  if (channel === 'WEBHOOK' && dpdpWebhook) {
    return {
      configured: true,
      providerName: 'HTTP_WEBHOOK',
      webhookUrl: dpdpWebhook,
    };
  }
  if (channel === 'EMAIL' && process.env.EMAIL_WEBHOOK_URL) {
    return {
      configured: true,
      providerName: 'EMAIL_WEBHOOK',
      webhookUrl: process.env.EMAIL_WEBHOOK_URL,
    };
  }
  if (channel === 'SMS' && process.env.SMS_WEBHOOK_URL) {
    return {
      configured: true,
      providerName: 'SMS_WEBHOOK',
      webhookUrl: process.env.SMS_WEBHOOK_URL,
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
  const provider = resolveConfiguredProvider(channel);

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

  const provider = resolveConfiguredProvider(notification.deliveryChannel);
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
    if (!provider.webhookUrl) {
      throw new Error(`Provider ${provider.providerName} transport requires webhook URL or SMTP mailer.`);
    }
    const resp = await fetch(provider.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        incidentId: incident.id,
        incidentNumber: incident.incidentNumber,
        severity: incident.severity,
        title: incident.title,
        recipientCategory: existing?.recipientCategory,
        recipientTarget: existing?.recipientTarget,
        detectedAt: incident.detectedAt,
        dpbNotificationDueAt: incident.dpbNotificationDueAt,
      }),
    });

    if (!resp.ok) {
      throw new Error(`Delivery provider returned HTTP ${resp.status}`);
    }

    const now = new Date();
    const providerRef = resp.headers.get('x-request-id') || `DEL-${Date.now()}`;
    history.push({ attempt: Math.max(attemptNum, 1), at: now.toISOString(), status: 'SENT', providerRef });

    const updated = await prisma.incidentNotification.update({
      where: { id: notificationId },
      data: {
        deliveryStatus: 'SENT',
        deliveredAt: now,
        providerReference: providerRef,
        failureReason: null,
        attemptCount: Math.max(attemptNum, 1),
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
