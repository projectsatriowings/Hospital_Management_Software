import crypto from 'crypto';
import { prisma } from '@enterprise-hms/database';
import { sendEmail } from './mailer';

const INAPP_KEY_PREFIX = 'inapp_notif:';
const MAX_INAPP_PER_RECIPIENT = 100;

export type NotificationChannel = 'IN_APP' | 'EMAIL' | 'SMS' | 'WHATSAPP';
export type NotificationPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';

export interface NotificationPayload {
  tenantId: string;
  recipientId: string;
  recipientContact?: string; // phone or email
  title: string;
  message: string;
  channel: NotificationChannel;
  priority?: NotificationPriority;
  deepLink?: string;
  metadata?: Record<string, any>;
}

export interface InAppNotification {
  id: string;
  tenantId: string;
  recipientId: string;
  title: string;
  message: string;
  priority: NotificationPriority;
  isRead: boolean;
  createdAt: string;
  readAt?: string;
  deepLink?: string;
  metadata?: Record<string, any>;
}

export interface OutboundSimulatorLog {
  id: string;
  tenantId: string;
  channel: NotificationChannel;
  recipientContact: string;
  title: string;
  message: string;
  timestamp: string;
  provider: string;
  status: 'DELIVERED' | 'SIMULATED' | 'FAILED';
  error?: string;
}

export interface INotificationService {
  dispatch(payload: NotificationPayload): Promise<{ success: boolean; notificationId: string; status: string }>;
  getInAppNotifications(tenantId: string, recipientId: string, unreadOnly?: boolean): Promise<InAppNotification[]>;
  getUnreadCount(tenantId: string, recipientId: string): Promise<number>;
  markAsRead(tenantId: string, notificationId: string): Promise<boolean>;
  getSimulatorOutbox(tenantId?: string): Promise<OutboundSimulatorLog[]>;
  clearSimulatorOutbox(): void;
  isSimulator(): boolean;
}

class NotificationService implements INotificationService {
  private inAppNotifications: Map<string, InAppNotification> = new Map();
  private simulatorOutbox: OutboundSimulatorLog[] = [];

  private async loadRecipientFromDb(tenantId: string, recipientId: string): Promise<InAppNotification[]> {
    try {
      const row = await prisma.systemSetting.findUnique({
        where: { tenantId_key: { tenantId, key: `${INAPP_KEY_PREFIX}${recipientId}` } },
        select: { value: true },
      });
      if (!row?.value) return [];
      const parsed = JSON.parse(row.value);
      if (!Array.isArray(parsed)) return [];
      for (const item of parsed) {
        if (item?.id) this.inAppNotifications.set(item.id, item);
      }
      return parsed;
    } catch {
      return [];
    }
  }

  private async saveRecipientToDb(tenantId: string, recipientId: string): Promise<void> {
    try {
      const items = Array.from(this.inAppNotifications.values())
        .filter((n) => n.tenantId === tenantId && n.recipientId === recipientId)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, MAX_INAPP_PER_RECIPIENT);
      await prisma.systemSetting.upsert({
        where: { tenantId_key: { tenantId, key: `${INAPP_KEY_PREFIX}${recipientId}` } },
        create: { tenantId, key: `${INAPP_KEY_PREFIX}${recipientId}`, value: JSON.stringify(items) },
        update: { value: JSON.stringify(items) },
      });
    } catch {
      // Non-blocking fallback when DB is unavailable (e.g., offline unit tests)
    }
  }

  isSimulator(): boolean {
    return true;
  }

  async dispatch(payload: NotificationPayload): Promise<{ success: boolean; notificationId: string; status: string }> {
    const id = 'notif-' + Date.now() + '-' + crypto.randomUUID().slice(0, 8);
    const priority = payload.priority || 'NORMAL';

    if (payload.channel === 'IN_APP') {
      const record: InAppNotification = {
        id,
        tenantId: payload.tenantId,
        recipientId: payload.recipientId,
        title: payload.title,
        message: payload.message,
        priority,
        isRead: false,
        createdAt: new Date().toISOString(),
        deepLink: payload.deepLink || payload.metadata?.link || payload.metadata?.deepLink,
        metadata: payload.metadata,
      };
      this.inAppNotifications.set(id, record);
      await this.saveRecipientToDb(payload.tenantId, payload.recipientId);
      return { success: true, notificationId: id, status: 'STORED' };
    }

    // External channels: EMAIL (real SMTP when configured + valid email), SMS, WHATSAPP
    if (payload.channel === 'EMAIL' && payload.recipientContact?.includes('@')) {
      try {
        const sent = await sendEmail(payload.tenantId, {
          to: payload.recipientContact,
          subject: payload.title,
          text: payload.message,
          webhookPayload: {
            id,
            tenantId: payload.tenantId,
            title: payload.title,
            message: payload.message,
            metadata: payload.metadata,
          },
        });
        if (sent) {
          this.simulatorOutbox.push({
            id,
            tenantId: payload.tenantId,
            channel: 'EMAIL',
            recipientContact: payload.recipientContact,
            title: payload.title,
            message: payload.message,
            timestamp: new Date().toISOString(),
            provider: 'SMTP',
            status: 'DELIVERED',
          });
          return { success: true, notificationId: id, status: 'DELIVERED' };
        }
      } catch (err: any) {
        const reason = err?.message || 'SMTP delivery failed';
        this.simulatorOutbox.push({
          id,
          tenantId: payload.tenantId,
          channel: 'EMAIL',
          recipientContact: payload.recipientContact,
          title: payload.title,
          message: payload.message,
          timestamp: new Date().toISOString(),
          provider: 'SMTP',
          status: 'FAILED',
          error: reason,
        });
        return { success: false, notificationId: id, status: 'FAILED' };
      }
    }

    const outboundRecord: OutboundSimulatorLog = {
      id,
      tenantId: payload.tenantId,
      channel: payload.channel,
      recipientContact: payload.recipientContact || payload.recipientId,
      title: payload.title,
      message: payload.message,
      timestamp: new Date().toISOString(),
      provider: payload.channel === 'EMAIL' ? 'SMTP_SIMULATOR' : 'TWILIO_SIMULATOR',
      status: 'SIMULATED',
    };

    this.simulatorOutbox.push(outboundRecord);
    return { success: true, notificationId: id, status: 'SIMULATED' };
  }

  async getInAppNotifications(tenantId: string, recipientId: string, unreadOnly: boolean = false): Promise<InAppNotification[]> {
    await this.loadRecipientFromDb(tenantId, recipientId);
    const list = Array.from(this.inAppNotifications.values())
      .filter((n) => n.tenantId === tenantId && n.recipientId === recipientId)
      .filter((n) => (!unreadOnly ? true : !n.isRead))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return list;
  }

  async getUnreadCount(tenantId: string, recipientId: string): Promise<number> {
    const list = await this.getInAppNotifications(tenantId, recipientId, true);
    return list.length;
  }

  async supersedeByDeepLink(tenantId: string, deepLink: string, titleIncludes?: string): Promise<number> {
    let count = 0;
    const now = new Date().toISOString();
    const touchedRecipients = new Set<string>();
    for (const item of this.inAppNotifications.values()) {
      if (
        item.tenantId === tenantId &&
        !item.isRead &&
        item.deepLink === deepLink &&
        (!titleIncludes || item.title.includes(titleIncludes))
      ) {
        item.isRead = true;
        item.readAt = now;
        touchedRecipients.add(item.recipientId);
        count++;
      }
    }
    await Promise.all(Array.from(touchedRecipients).map((rid) => this.saveRecipientToDb(tenantId, rid)));
    return count;
  }

  async resolveByPatientId(tenantId: string, patientId: string, titleIncludes = 'NEWS2'): Promise<number> {
    let count = 0;
    const now = new Date().toISOString();
    const touchedRecipients = new Set<string>();
    for (const item of this.inAppNotifications.values()) {
      if (
        item.tenantId === tenantId &&
        !item.isRead &&
        item.metadata?.patientId === patientId &&
        (!titleIncludes || item.title.includes(titleIncludes))
      ) {
        item.isRead = true;
        item.readAt = now;
        touchedRecipients.add(item.recipientId);
        count++;
      }
    }
    await Promise.all(Array.from(touchedRecipients).map((rid) => this.saveRecipientToDb(tenantId, rid)));
    return count;
  }

  async markAsRead(tenantId: string, notificationId: string, requiredRecipientId?: string): Promise<boolean> {
    if (!this.inAppNotifications.has(notificationId) && requiredRecipientId) {
      await this.loadRecipientFromDb(tenantId, requiredRecipientId);
    }
    const item = this.inAppNotifications.get(notificationId);
    if (!item || item.tenantId !== tenantId) return false;
    if (requiredRecipientId && item.recipientId !== requiredRecipientId) return false;

    item.isRead = true;
    item.readAt = new Date().toISOString();
    await this.saveRecipientToDb(tenantId, item.recipientId);
    return true;
  }

  async getSimulatorOutbox(tenantId?: string): Promise<OutboundSimulatorLog[]> {
    if (!tenantId) return [...this.simulatorOutbox];
    return this.simulatorOutbox.filter((log) => log.tenantId === tenantId);
  }

  clearSimulatorOutbox(): void {
    this.simulatorOutbox = [];
  }
}

export const notificationService = new NotificationService();
