import http from 'http';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { checkDiskUsage, getMemoryHealth, UptimeWatchdog } from '../apps/api/src/utils/systemHealth';
import { notificationService } from '../apps/api/src/services/notifications';
import { createRateLimiter, resetInMemoryRateLimits } from '../apps/api/src/middleware/rateLimit';

describe('Outage Prevention — Health, Disk, Watchdog & Rate Limiting', () => {
  beforeEach(() => {
    notificationService.clearSimulatorOutbox();
    resetInMemoryRateLimits();
  });

  it('reports real disk usage and process memory metrics', () => {
    const disk = checkDiskUsage(process.cwd());
    expect(disk.totalMb).toBeGreaterThan(0);
    expect(disk.usedPercent).toBeGreaterThanOrEqual(0);
    expect(disk.usedPercent).toBeLessThanOrEqual(100);
    expect(['ok', 'warning', 'critical']).toContain(disk.status);

    const mem = getMemoryHealth();
    expect(mem.rssMb).toBeGreaterThan(0);
    expect(mem.systemTotalMb).toBeGreaterThan(0);
    expect(mem.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it('UptimeWatchdog alerts via Email and WhatsApp only after >2 min downtime and resets on recovery', async () => {
    const dog = new UptimeWatchdog(120_000, 900_000);
    const t0 = 1_700_000_000_000;

    // t=0: first failure -> no alert yet
    const r1 = await dog.evaluate({ healthy: false, reason: 'db timeout', nowMs: t0 });
    expect(r1.downAlertSent).toBe(false);

    // t=90s: still under 2 min -> no alert
    const r2 = await dog.evaluate({ healthy: false, reason: 'db timeout', nowMs: t0 + 90_000 });
    expect(r2.downAlertSent).toBe(false);

    // t=125s (>2 min): triggers EMAIL + WHATSAPP alert
    const r3 = await dog.evaluate({ healthy: false, reason: 'db timeout', nowMs: t0 + 125_000 });
    expect(r3.downAlertSent).toBe(true);
    const outbox = await notificationService.getSimulatorOutbox('platform');
    expect(outbox.map((o) => o.channel).sort()).toEqual(['EMAIL', 'WHATSAPP']);

    // Recovery resets downtime window
    const r4 = await dog.evaluate({ healthy: true, nowMs: t0 + 130_000 });
    expect(r4.downAlertSent).toBe(false);
  });

  it('UptimeWatchdog triggers disk warning alert at >=80% usage', async () => {
    const dog = new UptimeWatchdog();
    const res = await dog.evaluate({ healthy: true, diskUsedPercent: 82.4, nowMs: 1_700_000_000_000 });
    expect(res.diskAlertSent).toBe(true);
    const outbox = await notificationService.getSimulatorOutbox('platform');
    expect(outbox.some((o) => o.title.includes('Disk Usage >= 80%'))).toBe(true);
  });

  it('handles concurrent burst requests cleanly and enforces rate limit threshold', async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 20, keyPrefix: 'test_burst' });
    const server = http.createServer((req, res) => {
      limiter(req as any, res as any, (err?: any) => {
        if (err) {
          res.statusCode = err.statusCode || 429;
          res.end(JSON.stringify({ error: err.message }));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/`;

    const statuses = await Promise.all(
      Array.from({ length: 25 }, () => fetch(url).then((r) => r.status))
    );
    expect(statuses.filter((s) => s === 200)).toHaveLength(20);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
