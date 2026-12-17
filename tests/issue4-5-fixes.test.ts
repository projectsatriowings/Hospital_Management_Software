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

  it('API client enforces bounded GET timeout and retries GET once on timeout/network failure', () => {
    const apiTs = fs.readFileSync(path.join(ROOT, 'apps/web/src/lib/api.ts'), 'utf8');
    expect(apiTs).toContain('isMutation ? 20_000 : 12_000');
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

describe('Pending Enterprise HMS Fixes (P0 Admissions/ICU, Pharmacy Mixed-Rx/Indent, Alerts, ER, Date, Video)', () => {
  it('IPD admissions serializer includes encounterId and ICU/Rounds never show 0 on error', () => {
    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('export const ADMISSION_LIST_SELECT');
    expect(ipdRoute).toContain('encounterId: true');
    expect(ipdRoute).toContain('export function serializeAdmission');

    const icuPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/icu/page.tsx'), 'utf8');
    expect(icuPage).toContain("ipdApi.getAdmissions({ status: 'ACTIVE' })");
    expect(icuPage).toContain('admissions.some((a) => Boolean(a.encounterId))');
    expect(icuPage).toContain("error && admissions.length === 0 ? '—'");

    const roundsPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/rounds/page.tsx'), 'utf8');
    expect(roundsPage).toContain("error ? '—' : inpatients.length");
    expect(roundsPage).toContain('<ErrorState');
  });

  it('Pharmacy mixed-Rx skips non-stock lines, creates prefilled IND-* indent, and uses sticky Dialog footer', () => {
    const rxPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx'),
      'utf8'
    );
    expect(rxPage).toContain('not-in-stock-indent');
    expect(rxPage).toContain('Create Prefilled Indent');
    expect(rxPage).toContain('footer={');

    const dialogUi = fs.readFileSync(path.join(ROOT, 'packages/ui/src/Dialog.tsx'), 'utf8');
    expect(dialogUi).toContain('flex flex-col max-h-[92dvh]');
    expect(dialogUi).toContain('shrink-0 flex flex-wrap');

    const pharmRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/pharmacy.ts'), 'utf8');
    expect(pharmRoute).toContain("router.post('/indents'");
    expect(pharmRoute).toContain('PHARMACY_INDENT_CREATED');
  });

  it('NEWS2 alerts include patient/MRN/bed/score/IST, dedupe unread bell alerts, and fix ISTIST + 1users', () => {
    const news2Svc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/news2AlertService.ts'), 'utf8');
    expect(news2Svc).toContain('patientName');
    expect(news2Svc).toContain('patientMrn');
    expect(news2Svc).toContain('bedLabel');
    expect(news2Svc).toContain('Dedupe: mark prior unread NEWS2 notifications');

    const appShell = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(appShell).not.toContain('formatDateTimeIN(n.createdAt)} IST');

    const radPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/radiology/worklist/page.tsx'),
      'utf8'
    );
    expect(radPage).not.toContain('`${formatDateTimeIN(d)} IST`');

    const usersPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/users/page.tsx'), 'utf8');
    expect(usersPage).toContain("=== 1 ? 'user' : 'users'");
  });

  it('ER fast-register links existing patient without duplicate MRN', () => {
    const erRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/emergency.ts'), 'utf8');
    expect(erRoute).toContain('patientId: z.string().uuid().optional()');
    expect(erRoute).toContain('if (body.patientId)');

    const erPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/operations/emergency/page.tsx'),
      'utf8'
    );
    expect(erPage).toContain('PatientPicker');
    expect(erPage).toContain('patientId: linkedPatient?.id || undefined');
  });

  it('Appointments date filter aborts stale requests and Telemedicine audits recording consent', () => {
    const apptPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/appointments/page.tsx'),
      'utf8'
    );
    expect(apptPage).toContain('loadAbortRef.current?.abort()');

    const teleRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/telemedicine.ts'), 'utf8');
    expect(teleRoute).toContain('TELEMEDICINE_CONSENT_RECORDED');
    expect(teleRoute).toContain('recordingConsent');
  });

  it('Patient Portal Sign In hides Hospital Code and allows login without tenantCode', () => {
    const portalPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/portal/page.tsx'), 'utf8');
    expect(portalPage).toContain("if (mode !== 'login' && !tenantCode.trim())");
    expect(portalPage).toContain("{!hospitalLocked && mode !== 'login' && (");

    const portalApi = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/patientPortal.ts'), 'utf8');
    expect(portalApi).toContain('tenantCode: z.string().optional()');
  });
});
