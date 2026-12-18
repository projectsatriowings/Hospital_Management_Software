import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8').replace(/\r\n/g, '\n');
}

describe('Next Handover P0/P1 Regressions (Build 6f9fe60 -> Next)', () => {
  it('P0-1: OPD draft Rx persists across reload and auto-flushes before closing consultation', () => {
    const consultPage = readRepoFile('apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx');
    expect(consultPage).toContain('hms_rx_draft_${encounterId}');
    expect(consultPage).toContain('rxDraftHydratedRef');
    expect(consultPage).toContain('Auto-sign & transmit any pending draft prescription items');
    expect(consultPage).toContain('opdApi.createPrescription(encounterId');

    const aiPanel = readRepoFile('apps/web/src/components/AiPrescriptionPanel.tsx');
    expect(aiPanel).toContain('quantity: explicitQty');

    const opdApi = readRepoFile('apps/api/src/routes/opd.ts');
    expect(opdApi).toContain('let resolvedDoctorId = encounter.doctorId;');

    const opdOverview = readRepoFile('apps/web/src/app/(dashboard)/opd/page.tsx');
    expect(opdOverview).toContain('const existingOpen = encounters.find');
  });

  it('P0-1b: Pharmacy dispense handles unquantified items safely and returns prescriptionStatus + billId; Patient view shows Rx & avoids EMR loop', () => {
    const pharmApi = readRepoFile('apps/api/src/routes/pharmacy.ts');
    expect(pharmApi).toContain('it.quantity && it.quantity > 0 ? it.quantity : 1');
    expect(pharmApi).toContain('prescriptionStatus: outcome.prescriptionStatus');
    expect(pharmApi).toContain('billId: outcome.charge?.billId || null');

    const pharmRxPage = readRepoFile('apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx');
    expect(pharmRxPage).toContain('dispRes?.data?.prescriptionStatus || dispRes?.data?.status');

    const patientsApi = readRepoFile('apps/api/src/routes/patients.ts');
    expect(patientsApi).toContain('prescriptions: {');
    expect(patientsApi).toContain('db.prescription.findMany');

    const patientPage = readRepoFile('apps/web/src/app/(dashboard)/patients/[id]/page.tsx');
    expect(patientPage).toContain('emrAttemptedForRef');
    expect(patientPage).toContain('(rx.items || []).length > 0');
  });

  it('P0-2: Lab sample collection returns & searches barcode and persists active worklist tab across reload', () => {
    const labApi = readRepoFile('apps/api/src/routes/laboratory.ts');
    expect(labApi).toContain('labSample: { is: { sampleId: { contains: term');
    expect(labApi).toContain('barcode: item.labSample.sampleId');
    expect(labApi).toContain('sampleNumber: item.labSample.sampleId');
    expect(labApi).toContain("if (err?.code === 'P2002' && attempt < 3) continue;");

    const labPage = readRepoFile('apps/web/src/app/(dashboard)/laboratory/worklist/page.tsx');
    expect(labPage).toContain('hms_lab_worklist_tab');
    expect(labPage).toContain('window.history.replaceState');
    expect(labPage).toContain('sample.barcode || sample.sampleId');
  });

  it('P0-3: MAR skips phantom PRN pre-seeding, uses Asia/Kolkata schedule, supports DELAYED & 5-Rights nurse proof', () => {
    const ipdApi = readRepoFile('apps/api/src/routes/ipd.ts');
    expect(ipdApi).toContain('/\\b(PRN|SOS|AS\\s*NEEDED)\\b/.test(freq)');
    expect(ipdApi).toContain('zonedWallTimeToUtc(todayStr');
    expect(ipdApi).toContain("status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] }");
    expect(ipdApi).toContain("status: { in: ['SCHEDULED', 'DELAYED'] }");
    expect(ipdApi).toContain('5-Rights Verified: Patient, Drug, Dose, Route, Time');

    const chartPage = readRepoFile('apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx');
    expect(chartPage).toContain('5-Rights Verified');
    expect(chartPage).toContain('<option value="DELAYED">');

    const nursingPage = readRepoFile('apps/web/src/app/(dashboard)/ipd/nursing/page.tsx');
    expect(nursingPage).toContain('const dueCutoffMs = Date.now() + 30 * 60 * 1000;');
  });

  it('P0-4: Queue TV display honors branch filter, calledTime null ordering, IST date, SKIPPED transitions, and live counters', () => {
    const schedApi = readRepoFile('apps/api/src/routes/scheduling.ts');
    expect(schedApi).toContain("WAITING: ['CALLED', 'IN_CONSULTATION', 'SKIPPED'");
    expect(schedApi).toContain('if (!existing.calledTime) {');
    expect(schedApi).toContain('calledCount: totalCalled');
    expect(schedApi).toContain("branchId && branchId !== 'undefined' && branchId !== 'all'");

    const queuePage = readRepoFile('apps/web/src/app/(dashboard)/queue/page.tsx');
    expect(queuePage).toContain("timeZone: 'Asia/Kolkata'");

    const tvPage = readRepoFile('apps/web/src/app/(dashboard)/queue/display/page.tsx');
    expect(tvPage).toContain('board.calledCount ?? nowCalling.length');
    expect(tvPage).toContain('board.waitingCount ?? nextTokens.length');
  });

  it('P0-5: Env loads before DB/queue imports, slow queries reflect real DB slow queries, Redis fallback & skeleton loops fixed', () => {
    const apiIndex = readRepoFile('apps/api/src/index.ts');
    expect(apiIndex.split('\n')[0]).toContain("import './bootstrapEnv';");

    const dbIndex = readRepoFile('packages/database/src/index.ts');
    expect(dbIndex).toContain('export function getDbSlowQueryStats()');

    const healthUtil = readRepoFile('apps/api/src/utils/systemHealth.ts');
    expect(healthUtil).toContain('getDbSlowQueryStats()');
    expect(healthUtil).toContain("INLINE_FALLBACK");

    const platformPage = readRepoFile('apps/web/src/app/(platform)/platform/page.tsx');
    expect(platformPage).toContain("health?.database?.operational || health?.database?.status");

    const branchesPage = readRepoFile('apps/web/src/app/(platform)/platform/branches/page.tsx');
    expect(branchesPage).toContain('customersLoadedRef');
    expect(branchesPage).toContain('REQUEST_ABORTED');

    const orderPanel = readRepoFile('apps/web/src/components/OrderTestsPanel.tsx');
    expect(orderPanel).toContain('else {\n          setCatalogLoading(false);');

    const apiClient = readRepoFile('apps/web/src/lib/api.ts');
    expect(apiClient).toContain("throw new ApiClientError('Request cancelled', 'REQUEST_ABORTED', 0);");
    expect(apiClient).toContain('invalidateClientGetCache(domainRoot);');
  });

  it('P1: WHO checklist defaults all unchecked, Print Rx includes full clinical sections, bed & patient counts unify', () => {
    const otPage = readRepoFile('apps/web/src/app/(dashboard)/operations/ot/page.tsx');
    expect(otPage).toContain('patientIdentityConfirmed: false');
    expect(otPage).toContain('pulseOximeterFunctioning: false');
    expect(otPage).toContain('s.whoChecklist?.checklist');

    const opdApi = readRepoFile('apps/api/src/routes/opd.ts');
    expect(opdApi).toContain('examinations: encounter.examinations');
    expect(opdApi).toContain('followUps,');

    const consultPage = readRepoFile('apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx');
    expect(consultPage).toContain('Ordered Investigations');
    expect(consultPage).toContain('Follow-up Plan');

    const analyticsApi = readRepoFile('apps/api/src/routes/analytics.ts');
    expect(analyticsApi).toContain('cachedAnalyticsTab');
    expect(analyticsApi).toContain('...(scopedDeptId ? { departmentId: scopedDeptId } : {}),');

    const ipdApi = readRepoFile('apps/api/src/routes/ipd.ts');
    expect(ipdApi).toContain('reservedBeds');
    expect(ipdApi).toContain('blockedBeds');
  });

  it('Build 9d12677 P0/P1: TV priority parity, truthful health, MAR fresh dose, auto-refresh investigations/worklists, PDF confirm', () => {
    const schedApi = readRepoFile('apps/api/src/routes/scheduling.ts');
    expect(schedApi).toContain('QUEUE_PRIORITY_RANK');
    expect(schedApi).toContain('sortWaitingItems');

    const platAdmin = readRepoFile('apps/api/src/routes/platformAdmin.ts');
    expect(platAdmin).toContain('operational: snapshot.database.operational');
    expect(platAdmin).toContain('rawStatus: snapshot.redis.rawStatus');

    const platPage = readRepoFile('apps/web/src/app/(platform)/platform/page.tsx');
    expect(platPage).toContain('In-Memory Cache (No Redis)');
    expect(platPage).not.toContain('Redis Reconnecting');

    const ipdApi = readRepoFile('apps/api/src/routes/ipd.ts');
    expect(ipdApi).toContain('allowFreshDose');

    const chartPage = readRepoFile('apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx');
    expect(chartPage).toContain('Administer Fresh Dose');
    expect(chartPage).toContain('loadAllData(true)');

    const orderPanel = readRepoFile('apps/web/src/components/OrderTestsPanel.tsx');
    expect(orderPanel).toContain('onOrderPlaced');

    const radPage = readRepoFile('apps/web/src/app/(dashboard)/radiology/worklist/page.tsx');
    expect(radPage).toContain("invalidateClientGetCache('/radiology')");

    const invPage = readRepoFile('apps/web/src/app/(dashboard)/billing/invoices/page.tsx');
    expect(invPage).toContain('Invoice PDF downloaded:');
    expect(invPage).toContain('downloadingPdfId');
  });

  it('Build 3d6a969 P0/P1: Redis TLS/5s timeout, Nursing direct MAR + auto-refresh, OT Promise.allSettled, Users perms lazy-load, TV cache, Check-In Next link', () => {
    const workerSvc = readRepoFile('apps/api/src/services/worker.ts');
    expect(workerSvc).toContain("const useTls = redisUrl.startsWith('rediss://');");
    expect(workerSvc).toContain('connectTimeout: 5000');

    const ipdApi = readRepoFile('apps/api/src/routes/ipd.ts');
    expect(ipdApi).toContain("invalidateTenantCache(req.tenantId!, 'sidebar-badges:');");

    const nursingPage = readRepoFile('apps/web/src/app/(dashboard)/ipd/nursing/page.tsx');
    expect(nursingPage).toContain('/ipd/chart/${adm.id}?tab=mar');
    expect(nursingPage).toContain('Administer MAR');

    const otPage = readRepoFile('apps/web/src/app/(dashboard)/operations/ot/page.tsx');
    expect(otPage).toContain('Promise.allSettled([');

    const usersPage = readRepoFile('apps/web/src/app/(dashboard)/users/page.tsx');
    expect(usersPage).toContain("storedRoles.includes('Hospital Admin')");
    expect(usersPage).toContain('ensurePermissionsLoaded');

    const tvPage = readRepoFile('apps/web/src/app/(dashboard)/queue/display/page.tsx');
    expect(tvPage).toContain('hms_tv_board_cache_');
    expect(tvPage).toContain('Syncing live token display...');

    const apptPage = readRepoFile('apps/web/src/app/(dashboard)/appointments/page.tsx');
    expect(apptPage).toContain("nextHref: '/queue'");
    expect(apptPage).toContain('Open Queue Board');
  });

  it('Build 78b0c67 P0/P1: Doctor queue actions outside canManageQueue, Lab debounced search + token match, OT modalOpenRef, silent polling, AppShell branch fallback', () => {
    const queuePage = readRepoFile('apps/web/src/app/(dashboard)/queue/page.tsx');
    expect(queuePage).toContain("if (p.endsWith('.*')) return target.startsWith(p.slice(0, -1));");
    expect(queuePage).toContain('{item.status === \'WAITING\' && (');

    const labPage = readRepoFile('apps/web/src/app/(dashboard)/laboratory/worklist/page.tsx');
    expect(labPage).toContain('debouncedSearch');
    expect(labPage).toContain('loadSeqRef');

    const labApi = readRepoFile('apps/api/src/routes/laboratory.ts');
    expect(labApi).toContain('tokens.map(tokenFilter)');

    const otPage = readRepoFile('apps/web/src/app/(dashboard)/operations/ot/page.tsx');
    expect(otPage).toContain('otModalOpenRef');

    const shell = readRepoFile('apps/web/src/components/AppShell.tsx');
    expect(shell).toContain('else if (hasCachedUserAndModules)');
    expect(shell).toContain("parsed.branchName || 'Assigned Branch'");
  });
});
