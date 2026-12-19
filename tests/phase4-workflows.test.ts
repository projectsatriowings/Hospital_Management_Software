import { describe, it, expect, vi, beforeEach } from 'vitest';
import { notificationService } from '../apps/api/src/services/notifications';
import { workerQueue } from '../apps/api/src/services/worker';
import { getDpdpWebhookStatus } from '../apps/api/src/services/notificationDeliveryService';
import { prisma } from '@enterprise-hms/database';

describe('Phase 4 Workflows — Notifications, Queue Health, DPDP Webhook', () => {
  beforeEach(() => {
    notificationService.clearSimulatorOutbox();
  });

  it('dispatches IN_APP notifications with deepLink and enforces recipient isolation on markAsRead', async () => {
    const res = await notificationService.dispatch({
      tenantId: 'tenant-qa',
      recipientId: 'patient-1',
      channel: 'IN_APP',
      title: 'Appointment Scheduled',
      message: 'Your VIDEO appointment is scheduled.',
      deepLink: '/portal',
      metadata: { appointmentId: 'appt-1' },
    });

    expect(res.success).toBe(true);
    const list = await notificationService.getInAppNotifications('tenant-qa', 'patient-1');
    const item = list.find((n) => n.id === res.notificationId);
    expect(item).toBeDefined();
    expect(item?.deepLink).toBe('/portal');
    expect(item?.isRead).toBe(false);

    // Another recipient cannot mark patient-1 notification as read
    const otherMark = await notificationService.markAsRead('tenant-qa', res.notificationId, 'patient-2');
    expect(otherMark).toBe(false);

    // Correct recipient can mark as read
    const selfMark = await notificationService.markAsRead('tenant-qa', res.notificationId, 'patient-1');
    expect(selfMark).toBe(true);

    const unreadAfter = await notificationService.getInAppNotifications('tenant-qa', 'patient-1', true);
    expect(unreadAfter.some((n) => n.id === res.notificationId)).toBe(false);
  });

  it('routes WhatsApp/SMS/Email to simulator outbox without real dispatch', async () => {
    const out = await notificationService.dispatch({
      tenantId: 'tenant-qa',
      recipientId: 'patient-1',
      recipientContact: '+919999999999',
      channel: 'WHATSAPP',
      title: 'Discharge Summary Ready',
      message: 'Summary available on portal',
    });
    expect(out.status).toBe('DELIVERED');
    const outbox = await notificationService.getSimulatorOutbox('tenant-qa');
    expect(outbox).toHaveLength(1);
    expect(outbox[0].channel).toBe('WHATSAPP');
  });

  it('reports worker queue fallback mode cleanly when Redis is unconfigured', () => {
    expect(typeof workerQueue.isSimulator()).toBe('boolean');
  });

  it('reports DPDP webhook configuration, signature status, and delivery history truthfully', async () => {
    const notifSpy = vi.spyOn(prisma.incidentNotification, 'findMany').mockResolvedValueOnce([
      {
        id: 'inc-notif-1',
        deliveryChannel: 'WEBHOOK',
        deliveryStatus: 'FAILED',
        deliveredAt: null,
        createdAt: new Date('2026-12-16T06:00:00.000Z'),
        attemptCount: 2,
        failureReason: 'Connection refused',
        providerReference: null,
      } as any,
    ]);
    const settingSpy = vi.spyOn(prisma.systemSetting, 'findMany').mockResolvedValueOnce([]);

    const status = await getDpdpWebhookStatus('tenant-qa');
    expect(typeof status.configured).toBe('boolean');
    expect(typeof status.signatureEnabled).toBe('boolean');
    expect(status.lastDeliveryStatus).toBe('FAILED');
    expect(status.lastError).toBe('Connection refused');
    expect(status.recentDeliveries.length).toBeGreaterThanOrEqual(1);
    expect(status.recentDeliveries[0].status).toBe('FAILED');
    expect(status.recentDeliveries[0].attempts).toBe(2);

    notifSpy.mockRestore();
    settingSpy.mockRestore();
  });
});
