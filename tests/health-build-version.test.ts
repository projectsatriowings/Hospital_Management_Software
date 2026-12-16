import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { getBuildInfo } from '../apps/api/src/utils/buildInfo';

describe('Build Version Visibility & /health Endpoint', () => {
  it('returns version, commit, buildDate, displayVersion, database, and redis status from GET /health', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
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
  });

  it('exposes consistent build metadata via getBuildInfo()', () => {
    const info = getBuildInfo();
    expect(info.displayVersion).toMatch(/^v\d+\.\d+\.\d+ \(.+\)$/);
    expect(Number.isNaN(Date.parse(info.buildDate))).toBe(false);
  });
});
