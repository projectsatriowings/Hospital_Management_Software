import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { getBuildInfo } from '../apps/api/src/utils/buildInfo';
import { getSystemHealthSnapshot } from '../apps/api/src/utils/systemHealth';

describe('Build Version Visibility & /health Endpoint', () => {
  it('returns version, commit, buildDate, displayVersion, database, redis, queue, disk, and uptime from GET /health', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(['ok', 'warning']).toContain(res.body.status);
    expect(res.body.service).toBe('enterprise-hms-api');
    expect(typeof res.body.version).toBe('string');
    expect(res.body.version.length).toBeGreaterThan(0);
    expect(typeof res.body.commit).toBe('string');
    expect(res.body.commit.length).toBeGreaterThan(0);
    expect(typeof res.body.buildDate).toBe('string');
    expect(Number.isNaN(Date.parse(res.body.buildDate))).toBe(false);
    expect(res.body.displayVersion).toBe(`v${res.body.version} (${res.body.commit})`);
    expect(res.body.database).toBe('connected');
    expect(['connected', 'disconnected', 'not_configured']).toContain(res.body.redis);
    expect(res.body.queue).toBeDefined();
    expect(res.body.disk).toBeDefined();
    expect(typeof res.body.uptimeSeconds).toBe('number');
  });

  it('collects complete system health snapshot for Tenant Admin & Platform status panels', async () => {
    const snap = await getSystemHealthSnapshot();
    expect(snap.database.operational).toBe('OPERATIONAL');
    expect(typeof snap.database.latencyMs).toBe('number');
    expect(typeof snap.database.slowQueriesLast15m).toBe('number');
    expect(typeof snap.uptime.uptimeSeconds).toBe('number');
    expect(typeof snap.uptime.memoryRssMb).toBe('number');
    expect(snap.queue.backend).toMatch(/bullmq-redis|inline-fallback/);
    expect(snap.disk.alertThresholdPercent).toBe(80);
  });

  it('exposes consistent build metadata via getBuildInfo()', () => {
    const info = getBuildInfo();
    expect(info.displayVersion).toMatch(/^v\d+\.\d+\.\d+ \(.+\)$/);
    expect(Number.isNaN(Date.parse(info.buildDate))).toBe(false);
  });
});
