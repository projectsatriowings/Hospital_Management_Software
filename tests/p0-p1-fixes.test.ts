import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { calculateNews2 } from '@enterprise-hms/types';

const ROOT = path.resolve(__dirname, '..');

describe('P0 & P1 Handover Fixes Verification', () => {
  it('P0-1: Redis cache TLS/eager init, BullMQ API_NO_LISTEN worker guard, queue metrics, health test-job, and deploy check', () => {
    const cacheSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/cacheService.ts'), 'utf8');
    expect(cacheSvc).toContain("url.startsWith('rediss://')");
    expect(cacheSvc).toContain('process.env.REDIS_URL');
    expect(cacheSvc).toContain('getRedisClient()');

    const workerSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/worker.ts'), 'utf8');
    expect(workerSvc).toContain("process.env.API_NO_LISTEN !== 'true'");
    expect(workerSvc).toContain('getMetrics()');
    expect(workerSvc).toContain('getJobCounts');

    const sysHealth = fs.readFileSync(path.join(ROOT, 'apps/api/src/utils/systemHealth.ts'), 'utf8');
    expect(sysHealth).toContain('workerQueue.getMetrics()');
    expect(sysHealth).toContain('!queueMetrics.isSimulator');

    const platformAdmin = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/platformAdmin.ts'), 'utf8');
    expect(platformAdmin).toContain("router.post('/health/test-job'");

    const deploySh = fs.readFileSync(path.join(ROOT, 'deploy/deploy.sh'), 'utf8');
    expect(deploySh).toContain('REDIS_URL');
    expect(deploySh).toContain('"redis":"connected"');
    expect(deploySh).toContain('"queue":"bullmq_redis"');
  });

  it('P0-2: Lab worklist uses AbortController, clears stale tab items, sets loading on every user fetch, supports Enter + Clear', () => {
    const labWorklist = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/laboratory/worklist/page.tsx'),
      'utf8'
    );
    expect(labWorklist).toContain('new AbortController()');
    expect(labWorklist).toContain('controller.signal');
    expect(labWorklist).toContain("e.key === 'Enter'");
    expect(labWorklist).toContain('aria-label="Clear search"');
    expect(labWorklist).toContain('setItems([])');
    expect(labWorklist).toContain("err?.code === 'REQUEST_ABORTED'");

    const apiTs = fs.readFileSync(path.join(ROOT, 'apps/web/src/lib/api.ts'), 'utf8');
    expect(apiTs).toContain('getStats: async (signal?: AbortSignal)');
    expect(apiTs).toContain('getWorklist: async (params?: any, signal?: AbortSignal)');
  });

  it('P0-3: AutoSyncBadge and active polling are wired across OT, Nursing, IPD Chart, Lab, Radiology, Pharmacy, and Billing', () => {
    const autoSyncPath = path.join(ROOT, 'apps/web/src/components/AutoSyncBadge.tsx');
    expect(fs.existsSync(autoSyncPath)).toBe(true);
    const autoSyncSrc = fs.readFileSync(autoSyncPath, 'utf8');
    expect(autoSyncSrc).toContain("label = 'Auto-sync active'");

    const pages = [
      'apps/web/src/app/(dashboard)/operations/ot/page.tsx',
      'apps/web/src/app/(dashboard)/ipd/nursing/page.tsx',
      'apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx',
      'apps/web/src/app/(dashboard)/laboratory/page.tsx',
      'apps/web/src/app/(dashboard)/laboratory/worklist/page.tsx',
      'apps/web/src/app/(dashboard)/radiology/worklist/page.tsx',
      'apps/web/src/app/(dashboard)/pharmacy/page.tsx',
      'apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx',
      'apps/web/src/app/(dashboard)/billing/page.tsx',
      'apps/web/src/app/(dashboard)/billing/invoices/page.tsx',
      'apps/web/src/app/(dashboard)/billing/payments/page.tsx',
    ];

    for (const rel of pages) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src, `${rel} missing AutoSyncBadge`).toContain('AutoSyncBadge');
      expect(src, `${rel} missing setInterval polling`).toContain('setInterval');
    }
  });

  it('P0-4: Platform Module Management uses compact org query, fetches modules inside loadAll, handles REQUEST_ABORTED, and matches case-insensitively', () => {
    const platformAdmin = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/platformAdmin.ts'), 'utf8');
    expect(platformAdmin).toContain('compact');
    expect(platformAdmin).toContain("mode: 'insensitive'");

    const modulesPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(platform)/platform/modules/page.tsx'),
      'utf8'
    );
    expect(modulesPage).toContain('compact: true');
    expect(modulesPage).toContain('platformAdminApi.getModules()');
    expect(modulesPage).toContain("err?.code === 'REQUEST_ABORTED'");
    expect(modulesPage).toContain('-- Loading organizations... --');
    expect(modulesPage).toContain("e.key === 'Enter'");
  });

  it('P0-5: Download returns filename + sizeBytes, validates non-empty blobs, and Print controls exist for Lab, Invoices, Receipts, and Pharmacy', () => {
    const apiTs = fs.readFileSync(path.join(ROOT, 'apps/web/src/lib/api.ts'), 'utf8');
    expect(apiTs).toContain('if (blob.size === 0)');
    expect(apiTs).toContain('return { filename: resolvedFilename, sizeBytes: blob.size, previewOpened }');

    const labWorklist = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/laboratory/worklist/page.tsx'),
      'utf8'
    );
    expect(labWorklist).toContain('openLabReportPrintWindow');
    expect(labWorklist).toContain('Print Report');

    const invoices = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/billing/invoices/page.tsx'),
      'utf8'
    );
    expect(invoices).toContain('openInvoicePrintWindow');
    expect(invoices).toContain('Invoice PDF downloaded');

    const payments = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/billing/payments/page.tsx'),
      'utf8'
    );
    expect(payments).toContain('openReceiptPrintWindow');
    expect(payments).toContain('Receipt PDF downloaded');

    const rxQueue = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx'),
      'utf8'
    );
    expect(rxQueue).toContain('openPrescriptionPrintWindow');

    const pharmacyDash = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/pharmacy/page.tsx'),
      'utf8'
    );
    expect(pharmacyDash).toContain('openPharmacyDispensingPrintWindow');
  });

  it('P1: Billing summary uses IST boundaries matching Dashboard, scopes are labelled on screen, and NEWS2 computes fallback from vitalSigns', () => {
    const billingRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/billing.ts'), 'utf8');
    expect(billingRoute).toContain('T00:00:00.000+05:30');
    expect(billingRoute).toContain('T23:59:59.999+05:30');

    const dashboard = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/dashboard/page.tsx'),
      'utf8'
    );
    expect(dashboard).toContain('Financial Overview');
    expect(dashboard).toContain('isCurrency');
    expect(dashboard).toContain("minimumFractionDigits: 2, maximumFractionDigits: 2");

    const billingHub = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/billing/page.tsx'),
      'utf8'
    );
    expect(billingHub).toContain('Scope: {scopeMeta.label}');

    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('const computed = calculateNews2(a.vitalSigns as any)');

    const chartPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx'),
      'utf8'
    );
    expect(chartPage).toContain('calculateNews2(a.vitalSigns)');

    const news2 = calculateNews2({
      respRate: 16,
      spo2: 98,
      bpSystolic: 120,
      pulse: 72,
      temperature: 36.8,
      consciousness: 'ALERT',
      onOxygen: false,
    });
    expect(news2.score).toBe(0);
    expect(news2.risk).toBe('LOW');
  });
});
