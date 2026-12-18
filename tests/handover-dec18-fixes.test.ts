import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { getCanonicalCatalog, MODULE_CATALOG, COMPANION_MODULES } from '@enterprise-hms/modules';

const ROOT = path.resolve(__dirname, '..');

describe('18 Dec 2026 HMS Handover P0 & P1 Fixes', () => {
  it('P0-Redis/Queue: deploy script enforces Redis/BullMQ in production and /health awaits live Redis + no-store headers', () => {
    const deploySh = fs.readFileSync(path.join(ROOT, 'deploy/deploy.sh'), 'utf8');
    expect(deploySh).toContain('systemctl start redis-server');
    expect(deploySh).toContain('ALLOW_INLINE_QUEUE_FALLBACK');
    expect(deploySh).toContain('"redis":"connected"');
    expect(deploySh).toContain('"queue":"bullmq_redis"');

    const apiIndex = fs.readFileSync(path.join(ROOT, 'apps/api/src/index.ts'), 'utf8');
    expect(apiIndex).toContain('workerQueue.getMetrics()');
    expect(apiIndex).toContain("'Cache-Control', 'no-store");

    const sysHealth = fs.readFileSync(path.join(ROOT, 'apps/api/src/utils/systemHealth.ts'), 'utf8');
    expect(sysHealth).toContain('ensureCacheRedisReady()');
  });

  it('P0-Pharmacy Print & Blank Reload: synchronous popup print from queue items, batched FEFO detail lookup, and AppErrorBoundary', () => {
    const rxPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx'),
      'utf8'
    );
    expect(rxPage).toContain('buildPrescriptionPrintHtml');
    expect(rxPage).toContain('writePrintWindow');
    expect(rxPage).toContain('Array.isArray(rx.items)');
    expect(rxPage).toContain('timeoutMs: 8000');

    const pharmacyRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/pharmacy.ts'), 'utf8');
    expect(pharmacyRoute).toContain('catalogProducts');
    expect(pharmacyRoute).toContain('findMatchingProduct');

    const appShell = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(appShell).toContain('AppContentErrorBoundary');
    expect(appShell).toContain('initial={false}');
    expect(fs.existsSync(path.join(ROOT, 'apps/web/src/app/error.tsx'))).toBe(true);
  });

  it('P0-Lab Instant Search: immediate searching state shown even when rows are present, stats skipped per keystroke', () => {
    const labWorklist = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/laboratory/worklist/page.tsx'),
      'utf8'
    );
    expect(labWorklist).toContain('isSearchPending');
    expect(labWorklist).toContain('lastStatsTabRef');
    expect(labWorklist).toContain('loading || isSearchPending');
    expect(labWorklist).toContain('Searching...');
  });

  it('P0-Counts Reconcile: canonical 29 modules (26+3), HR employees vs users separated, ER active count, upcoming range unified, billing cache invalidation', () => {
    const catalog = getCanonicalCatalog();
    expect(catalog.length).toBe(Object.keys(MODULE_CATALOG).length + 1 + COMPANION_MODULES.length);
    expect(catalog.length).toBe(29);
    expect(Object.keys(MODULE_CATALOG).length + 1).toBe(26);
    expect(COMPANION_MODULES.length).toBe(3);

    const platformAdmin = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/platformAdmin.ts'), 'utf8');
    expect(platformAdmin).toContain('totalCatalogModules: canonicalCatalog.length');
    expect(platformAdmin).toContain('activeCatalogModules: Object.keys(MODULE_CATALOG).length + 1');
    expect(platformAdmin).toContain('entitlementService.invalidateCache(tenantId)');

    const analyticsRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/analytics.ts'), 'utf8');
    // Upcoming rows & count both use upcomingRange
    expect(analyticsRoute).toContain('upcomingTotalCount');
    expect(analyticsRoute).not.toContain('startTime: { gte: dayEnd, lt: next7DaysEnd }');
    // ER active count exposed alongside period erVisits; HR employees no longer silently conflated with user count
    expect(analyticsRoute).toContain('activeErCount');
    expect(analyticsRoute).not.toContain('prisma.user.count({ where: { tenantId, isActive: true } })');

    const billingRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/billing.ts'), 'utf8');
    expect(billingRoute).toContain("invalidateTenantCache(req.tenantId, 'analytics')");
    expect(billingRoute).toContain("invalidateTenantCache(req.tenantId, 'dashboard')");

    const financeRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/finance.ts'), 'utf8');
    expect(financeRoute).toContain("status: { not: 'CANCELLED' }");

    const myDayUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/MyDayDashboard.tsx'), 'utf8');
    expect(myDayUi).toContain('upcomingTotalCount');
  });

  it('P1-Modules PACS & Scope: Module save toast + immediate count + PACS encrypted integration decryption + explicit scope labels', () => {
    const modulesPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(platform)/platform/modules/page.tsx'),
      'utf8'
    );
    expect(modulesPage).toContain('ToastContainer');
    expect(modulesPage).toContain('resolvedPreview.all.length');
    expect(modulesPage).toContain('Unsaved changes');

    const radiologyRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/radiology.ts'), 'utf8');
    expect(radiologyRoute).toContain("integration_config:pacs");
    expect(radiologyRoute).toContain('invalidatePacsConfigCache');

    const radWorklistUi = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/radiology/worklist/page.tsx'),
      'utf8'
    );
    expect(radWorklistUi).toContain('PACS Viewer Disabled');
    expect(radWorklistUi).toContain('External PACS: Disabled');

    const catalog = getCanonicalCatalog();
    const portal = catalog.find((m) => m.id === 'patient_portal');
    const comms = catalog.find((m) => m.id === 'communications');
    const ai = catalog.find((m) => m.id === 'ai_assistant');
    expect(portal?.status).toBe('ENABLED');
    expect(comms?.status).toBe('DEFERRED');
    expect(ai?.status).toBe('DEFERRED');
  });
});
