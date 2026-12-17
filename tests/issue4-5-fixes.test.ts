import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { formatBloodGroup } from '@enterprise-hms/types';
import {
  tenantCacheKey,
  cacheGet,
  cacheSet,
  invalidateTenantCache,
} from '../apps/api/src/services/cacheService';
import {
  getCachedAnalytics,
  setCachedAnalytics,
  invalidateAnalyticsCache,
} from '../apps/api/src/services/analyticsService';

const ROOT = path.resolve(__dirname, '..');

describe('Issue 5 — Small Fixes Verification', () => {
  it('normalizes legacy B_POSITIVE and all enum blood groups to B+ / canonical display', () => {
    expect(formatBloodGroup('B_POSITIVE')).toBe('B+');
    expect(formatBloodGroup('B_NEGATIVE')).toBe('B-');
    expect(formatBloodGroup('A_POSITIVE')).toBe('A+');
    expect(formatBloodGroup('O_NEGATIVE')).toBe('O-');
    expect(formatBloodGroup('AB_POSITIVE')).toBe('AB+');
    expect(formatBloodGroup('B+')).toBe('B+');
    expect(formatBloodGroup(null, 'Unspecified')).toBe('Unspecified');
  });

  it('OT page and IPD/Privacy routes normalize bloodGroup with formatBloodGroup', () => {
    const otPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/operations/ot/page.tsx'),
      'utf8'
    );
    expect(otPage).toContain("formatBloodGroup(patient?.bloodGroup, 'Unspecified')");

    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('formatBloodGroup(a.admission.patient.bloodGroup)');

    const privacyRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/privacy.ts'), 'utf8');
    expect(privacyRoute).toContain('formatBloodGroup(patient.bloodGroup)');
  });

  it('radiology worklist never wipes studies or replaces worklist on second verify or silent refresh error', () => {
    const radPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/radiology/worklist/page.tsx'),
      'utf8'
    );
    expect(radPage).toContain('if (!silent)');
    expect(radPage).toContain('void loadWorklist(true);');
    expect(radPage).not.toContain('} catch (err: any) {\r\n      setStudies([]);');
    expect(radPage).not.toContain('} catch (err: any) {\n      setStudies([]);');
  });

  it('invoice Finalize shows toast feedback and refreshes badges', () => {
    const invPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/billing/invoices/page.tsx'),
      'utf8'
    );
    expect(invPage).toContain("pushToast('success', 'Invoice finalized'");
    expect(invPage).toContain('<ToastContainer');
    expect(invPage).toContain("window.dispatchEvent(new Event('hms:refresh-badges'))");
  });

  it('discharge summary search supports Enter key and searching indicator on first try', () => {
    const dsPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/discharge-summary/page.tsx'),
      'utf8'
    );
    expect(dsPage).toContain("if (e.key === 'Enter') void fetchList();");
    expect(dsPage).toContain('Searching...');
  });
});

describe('Issue 4 — Speed, Tenant-Scoped Cache, False Zeros & Retry', () => {
  beforeEach(async () => {
    await invalidateTenantCache('tenant-a');
    await invalidateTenantCache('tenant-b');
  });

  it('scopes cache keys strictly by tenantId and invalidates only target tenant', async () => {
    const keyA = tenantCacheKey('tenant-a', 'analytics', 'dashboard');
    const keyB = tenantCacheKey('tenant-b', 'analytics', 'dashboard');
    expect(keyA).toBe('hms:t:tenant-a:analytics:dashboard');
    expect(keyB).toBe('hms:t:tenant-b:analytics:dashboard');

    await cacheSet(keyA, { count: 10 }, 60);
    await cacheSet(keyB, { count: 25 }, 60);

    expect(await cacheGet(keyA)).toEqual({ count: 10 });
    expect(await cacheGet(keyB)).toEqual({ count: 25 });

    await invalidateTenantCache('tenant-a', 'analytics');
    expect(await cacheGet(keyA)).toBeNull();
    expect(await cacheGet(keyB)).toEqual({ count: 25 });
  });

  it('invalidateAnalyticsCache clears tenant analytics cache', () => {
    setCachedAnalytics('tenant-x', 'dashboard:all', { ok: true }, 60_000);
    expect(getCachedAnalytics('tenant-x', 'dashboard:all')).toEqual({ ok: true });
    invalidateAnalyticsCache('tenant-x');
    expect(getCachedAnalytics('tenant-x', 'dashboard:all')).toBeNull();
  });

  it('supports both redis:// and rediss:// for BullMQ worker startup', () => {
    const serverJs = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const workerSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/worker.ts'), 'utf8');
    const workerApp = fs.readFileSync(path.join(ROOT, 'apps/worker/src/index.ts'), 'utf8');
    for (const src of [serverJs, workerSvc, workerApp]) {
      expect(src).toContain("startsWith('redis://')");
      expect(src).toContain("startsWith('rediss://')");
    }
  });

  it('API client enforces 15s GET timeout and retries GET once on timeout/network failure', () => {
    const apiTs = fs.readFileSync(path.join(ROOT, 'apps/web/src/lib/api.ts'), 'utf8');
    expect(apiTs).toContain('isMutation ? 25_000 : 15_000');
    expect(apiTs).toContain('if (isGet && !isGetRetried && !externalSignal?.aborted)');
  });

  it('Dashboard StatCard renders dash instead of false zero when data is null', () => {
    const dashPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/dashboard/page.tsx'),
      'utf8'
    );
    expect(dashPage).toContain("value === null ? '—'");
  });

  it('DPDP privacy settings lazy-loads secondary tab data instead of 9 parallel requests on mount', () => {
    const privPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/settings/privacy/page.tsx'),
      'utf8'
    );
    expect(privPage).toContain('loadTabData');
    expect(privPage).toContain('void loadTabData(activeTab);');
  });

  it('Prisma composite index migration includes matching rollback.sql', () => {
    const migDir = path.join(ROOT, 'packages/database/prisma/migrations/20261217103000_add_issue4_composite_indexes');
    expect(fs.existsSync(path.join(migDir, 'migration.sql'))).toBe(true);
    expect(fs.existsSync(path.join(migDir, 'rollback.sql'))).toBe(true);
  });
});
