import fs from 'fs';
import os from 'os';
import path from 'path';
import { notificationService } from '../services/notifications';

export interface DiskHealth {
  path: string;
  totalMb: number;
  freeMb: number;
  usedPercent: number;
  status: 'ok' | 'warning' | 'critical' | 'unknown';
}

export interface MemoryHealth {
  rssMb: number;
  heapUsedMb: number;
  systemTotalMb: number;
  systemFreeMb: number;
  systemUsedPercent: number;
  uptimeSeconds: number;
}

const DISK_WARN_PERCENT = Number(process.env.DISK_ALERT_PERCENT || 80);
const DISK_CRIT_PERCENT = Number(process.env.DISK_CRITICAL_PERCENT || 90);

export function checkDiskUsage(targetPath: string = process.cwd()): DiskHealth {
  const resolved = path.resolve(targetPath);
  try {
    const stats = fs.statfsSync(resolved);
    const blockSize = Number(stats.bsize || 4096);
    const totalBytes = Number(stats.blocks || 0) * blockSize;
    const freeBytes = Number(stats.bavail ?? stats.bfree ?? 0) * blockSize;
    const totalMb = Math.round(totalBytes / (1024 * 1024));
    const freeMb = Math.round(freeBytes / (1024 * 1024));
    const usedPercent =
      totalBytes > 0 ? Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10 : 0;
    const status: DiskHealth['status'] =
      usedPercent >= DISK_CRIT_PERCENT
        ? 'critical'
        : usedPercent >= DISK_WARN_PERCENT
          ? 'warning'
          : 'ok';
    return { path: resolved, totalMb, freeMb, usedPercent, status };
  } catch {
    return { path: resolved, totalMb: 0, freeMb: 0, usedPercent: 0, status: 'unknown' };
  }
}

export function getMemoryHealth(): MemoryHealth {
  const mem = process.memoryUsage();
  const sysTotal = os.totalmem();
  const sysFree = os.freemem();
  return {
    rssMb: Math.round(mem.rss / (1024 * 1024)),
    heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
    systemTotalMb: Math.round(sysTotal / (1024 * 1024)),
    systemFreeMb: Math.round(sysFree / (1024 * 1024)),
    systemUsedPercent: sysTotal > 0 ? Math.round(((sysTotal - sysFree) / sysTotal) * 1000) / 10 : 0,
    uptimeSeconds: Math.round(process.uptime()),
  };
}

export interface WatchdogSnapshot {
  healthy: boolean;
  reason?: string;
  diskUsedPercent?: number;
  nowMs?: number;
}

export class UptimeWatchdog {
  private downSinceMs: number | null = null;
  private lastDownAlertMs = 0;
  private lastDiskAlertMs = 0;
  private readonly downThresholdMs: number;
  private readonly alertCooldownMs: number;

  constructor(
    downThresholdMs = 2 * 60 * 1000, // >2 min down triggers alert
    alertCooldownMs = 15 * 60 * 1000
  ) {
    this.downThresholdMs = downThresholdMs;
    this.alertCooldownMs = alertCooldownMs;
  }

  async evaluate(snapshot: WatchdogSnapshot): Promise<{ downAlertSent: boolean; diskAlertSent: boolean }> {
    const now = snapshot.nowMs ?? Date.now();
    let downAlertSent = false;
    let diskAlertSent = false;
    const recipient = process.env.OPS_ALERT_EMAIL || process.env.OPS_ALERT_WHATSAPP || 'ops-oncall';

    if (!snapshot.healthy) {
      if (this.downSinceMs === null) {
        this.downSinceMs = now;
      }
      if (now - this.downSinceMs >= this.downThresholdMs && now - this.lastDownAlertMs >= this.alertCooldownMs) {
        this.lastDownAlertMs = now;
        downAlertSent = true;
        const msg = `HMS outage alert: service unhealthy for >2m (${snapshot.reason || 'health check failed'}).`;
        await Promise.all([
          notificationService.dispatch({
            tenantId: 'platform',
            recipientId: 'ops-oncall',
            recipientContact: recipient,
            channel: 'EMAIL',
            priority: 'CRITICAL',
            title: 'CRITICAL: Enterprise HMS Health Alert',
            message: msg,
          }),
          notificationService.dispatch({
            tenantId: 'platform',
            recipientId: 'ops-oncall',
            recipientContact: process.env.OPS_ALERT_WHATSAPP || recipient,
            channel: 'WHATSAPP',
            priority: 'CRITICAL',
            title: 'CRITICAL: Enterprise HMS Health Alert',
            message: msg,
          }),
        ]);
      }
    } else {
      this.downSinceMs = null;
    }

    if (
      typeof snapshot.diskUsedPercent === 'number' &&
      snapshot.diskUsedPercent >= DISK_WARN_PERCENT &&
      now - this.lastDiskAlertMs >= this.alertCooldownMs
    ) {
      this.lastDiskAlertMs = now;
      diskAlertSent = true;
      const msg = `HMS disk alert: usage at ${snapshot.diskUsedPercent}% (threshold ${DISK_WARN_PERCENT}%).`;
      await notificationService.dispatch({
        tenantId: 'platform',
        recipientId: 'ops-oncall',
        recipientContact: recipient,
        channel: 'EMAIL',
        priority: 'HIGH',
        title: 'WARNING: HMS Disk Usage >= 80%',
        message: msg,
      });
    }

    return { downAlertSent, diskAlertSent };
  }
}

export const uptimeWatchdog = new UptimeWatchdog();
