#!/usr/bin/env node
/**
 * Lightweight external/sidecar uptime & disk watchdog for Enterprise HMS.
 * Polls HEALTH_URL every POLL_INTERVAL_MS (default 30s).
 * Alerts via OPS_ALERT_WEBHOOK_URL (email/WhatsApp relay) when down > 2 min or disk >= 80%.
 */

const HEALTH_URL = process.env.HEALTH_URL || 'http://127.0.0.1:5024/health';
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 30_000);
const DOWN_ALERT_AFTER_MS = Number(process.env.DOWN_ALERT_AFTER_MS || 120_000);
const DISK_ALERT_PERCENT = Number(process.env.DISK_ALERT_PERCENT || 80);
const ALERT_COOLDOWN_MS = Number(process.env.ALERT_COOLDOWN_MS || 15 * 60_000);

let downSinceMs = null;
let lastDownAlertMs = 0;
let lastDiskAlertMs = 0;

async function sendAlert(severity, title, message) {
  const timestamp = new Date().toISOString();
  console.error(`[UPTIME-ALERT][${severity}] ${timestamp} | ${title} — ${message}`);
  const webhookUrl = process.env.OPS_ALERT_WEBHOOK_URL;
  if (!webhookUrl) return;
  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        severity,
        title,
        message,
        service: 'enterprise-hms',
        timestamp,
        email: process.env.OPS_ALERT_EMAIL || undefined,
        whatsapp: process.env.OPS_ALERT_WHATSAPP || undefined,
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    console.error('[UPTIME-ALERT] Failed to deliver webhook alert:', err?.message || err);
  }
}

async function pollOnce() {
  const now = Date.now();
  try {
    const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(8000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body?.database === 'disconnected') {
      throw new Error(`HTTP ${res.status} (${body?.status || 'unhealthy'})`);
    }
    if (downSinceMs !== null) {
      console.log(`[UPTIME-MONITOR] Recovered at ${new Date(now).toISOString()} (${body?.displayVersion || ''})`);
      downSinceMs = null;
    }
    const diskUsed = Number(body?.disk?.usedPercent || 0);
    if (diskUsed >= DISK_ALERT_PERCENT && now - lastDiskAlertMs >= ALERT_COOLDOWN_MS) {
      lastDiskAlertMs = now;
      await sendAlert(
        'WARNING',
        `Disk usage ${diskUsed}% >= ${DISK_ALERT_PERCENT}%`,
        `Host disk free: ${body?.disk?.freeMb ?? '?'} MB. Run log/build cleanup per runbook.`
      );
    }
  } catch (err) {
    if (downSinceMs === null) {
      downSinceMs = now;
    }
    const downForMs = now - downSinceMs;
    if (downForMs >= DOWN_ALERT_AFTER_MS && now - lastDownAlertMs >= ALERT_COOLDOWN_MS) {
      lastDownAlertMs = now;
      await sendAlert(
        'CRITICAL',
        'Enterprise HMS Down > 2 Minutes',
        `Health probe ${HEALTH_URL} failing for ${Math.round(downForMs / 1000)}s: ${err?.message || err}`
      );
    }
  }
}

console.log(`[UPTIME-MONITOR] Polling ${HEALTH_URL} every ${POLL_INTERVAL_MS}ms (alert threshold ${DOWN_ALERT_AFTER_MS}ms)`);
void pollOnce();
setInterval(() => void pollOnce(), POLL_INTERVAL_MS);
