import http from 'http';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { checkDiskUsage, getMemoryHealth, uptimeWatchdog } from '../apps/api/src/utils/systemHealth';
import { createRateLimiter, resetInMemoryRateLimits } from '../apps/api/src/middleware/rateLimit';

describe('Outage Prevention — Health, Disk, Watchdog & Rate Limiting', () => {
  beforeEach(() => {
    resetInMemoryRateLimits();
    uptimeWatchdog.downSinceMs = null;
    uptimeWatchdog.lastAlertMs = 0;
  });

  it('reports real disk usage and process memory metrics', () => {
    const disk = checkDiskUsage();
    expect(disk.totalMb).toBeGreaterThan(0);
    expect(disk.usedPercent).toBeGreaterThanOrEqual(0);
    expect(disk.usedPercent).toBeLessThanOrEqual(100);
    expect(['ok', 'warning', 'critical']).toContain(disk.status);

    const mem = getMemoryHealth();
    expect(mem.rssMb).toBeGreaterThan(0);
    expect(mem.heapUsedMb).toBeGreaterThan(0);
    expect(mem.heapTotalMb).toBeGreaterThan(0);
    expect(mem.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it('uptimeWatchdog logs degraded alert only after >2 min downtime and resets on recovery', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // First failure -> starts timer, no alert yet
    await uptimeWatchdog.evaluate({ healthy: false, reason: 'db timeout' });
    expect(uptimeWatchdog.downSinceMs).not.toBeNull();
    expect(errSpy).not.toHaveBeenCalled();

    // Simulate >2 min elapsed downtime
    uptimeWatchdog.downSinceMs = Date.now() - 125_000;
    await uptimeWatchdog.evaluate({ healthy: false, reason: 'db timeout' });
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[UPTIME-WATCHDOG] Degraded >2m'));

    // Recovery resets downtime window
    await uptimeWatchdog.evaluate({ healthy: true });
    expect(uptimeWatchdog.downSinceMs).toBeNull();

    errSpy.mockRestore();
  });

  it('uptimeWatchdog logs disk warning alert at >=80% usage', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await uptimeWatchdog.evaluate({ healthy: true, diskUsedPercent: 82.4 });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[UPTIME-WATCHDOG] Disk usage 82.4% >= 80%'));

    warnSpy.mockRestore();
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
