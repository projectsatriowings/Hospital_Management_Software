import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { maskDdMmYyyy, parseDdMmYyyyToIso } from '../packages/ui/src/DateInput';
import { reconcileRevenueMetrics } from '../apps/api/src/utils/revenueReconciliation';
import { computeClaimBalances } from '../apps/api/src/routes/insurance';
import { roundMoney } from '../apps/api/src/utils/money';

const repoRoot = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

describe('P0 Deployment & Chunk Regression Hardening', () => {
  it('configures unified build commit tracking in turbo.json and next.config.ts', () => {
    const turboJson = JSON.parse(readRepoFile('turbo.json'));
    expect(turboJson.globalDependencies).toContain('.git/HEAD');
    expect(turboJson.globalEnv).toContain('NEXT_PUBLIC_BUILD_COMMIT');
    expect(turboJson.globalEnv).toContain('BUILD_COMMIT');

    const nextConfig = readRepoFile('apps/web/next.config.ts');
    expect(nextConfig).toContain('cleanDistDir: true');
    expect(nextConfig).toContain('generateBuildId:');
  });

  it('exposes /version and /api/v1/version and guards client chunk errors', () => {
    const apiIndex = readRepoFile('apps/api/src/index.ts');
    expect(apiIndex).toContain("app.get('/version'");
    expect(apiIndex).toContain("app.get('/api/v1/version'");

    const chunkRecovery = readRepoFile('apps/web/src/components/ChunkRecovery.tsx');
    expect(chunkRecovery).toContain('isChunkLoadError');
    expect(chunkRecovery).toContain('/api/v1/version');
    expect(chunkRecovery).toContain('RELOAD_COOLDOWN_MS');

    const dashErr = readRepoFile('apps/web/src/app/(dashboard)/error.tsx');
    expect(dashErr).toContain('isChunkLoadError');
    expect(dashErr).toContain('triggerChunkHardReload');

    const globalErr = readRepoFile('apps/web/src/app/global-error.tsx');
    expect(globalErr).toContain('isChunkLoadError');
    expect(globalErr).toContain('triggerChunkHardReload');
  });
});

describe('P0 Typed Dates & Appointment Booking Guards', () => {
  it('handles typed DD/MM/YYYY, D/M/YYYY zero-padding, and rejects partial/invalid dates', () => {
    expect(maskDdMmYyyy('21122026')).toBe('21/12/2026');
    expect(maskDdMmYyyy('19/12')).toBe('19/12');
    expect(maskDdMmYyyy('5/1/2026')).toBe('5/1/2026');
    expect(parseDdMmYyyyToIso('5/1/2026')).toBe('2026-01-05');
    expect(parseDdMmYyyyToIso('21/12/2026')).toBe('2026-12-21');
    expect(parseDdMmYyyyToIso('19/12')).toBeNull();
    expect(parseDdMmYyyyToIso('31/02/2026')).toBeNull();
  });

  it('clears stale slots on incomplete/invalid date and enforces date-slot alignment', () => {
    const apptPage = readRepoFile('apps/web/src/app/(dashboard)/appointments/page.tsx');
    expect(apptPage).toContain('localDateStr(new Date(startIso)) !== normalizedBookDate');
    expect(apptPage).toContain('setBookSlots([])');

    const schedApi = readRepoFile('apps/api/src/routes/scheduling.ts');
    expect(schedApi).toContain('APPOINTMENT_DATE_MISMATCH');
  });
});

describe('P0 Reports Money Reconciliation Invariants', () => {
  it('maintains billed - collected = outstanding even when a bill has overpayment/credit (+₹800 scenario)', () => {
    const result = reconcileRevenueMetrics({
      bills: [
        { id: 'b1', grossTotal: 1000.0, paidAmount: 1800.0, status: 'PAID' }, // +800 excess
        { id: 'b2', grossTotal: 10857.1, paidAmount: 3443.2, status: 'PARTIALLY_PAID' },
        { id: 'b3', grossTotal: 999.0, paidAmount: 0, status: 'CANCELLED' },
      ],
      payments: [
        {
          id: 'p1',
          billId: 'b1',
          paymentMethod: 'UPI',
          paymentType: 'BILL_PAYMENT',
          status: 'SUCCESS',
          amount: 1800.0,
        },
        {
          id: 'p2',
          billId: 'b2',
          paymentMethod: 'CASH',
          paymentType: 'BILL_PAYMENT',
          status: 'PARTIALLY_REFUNDED',
          amount: 3153.2,
          refunds: [{ amount: 500.0, status: 'COMPLETED' }],
        },
        {
          id: 'p-adv',
          billId: null,
          paymentMethod: 'CASH',
          paymentType: 'ADVANCE',
          status: 'SUCCESS',
          amount: 200.0,
        },
      ],
      refunds: [{ amount: 500.0, status: 'COMPLETED' }],
      claimSettlements: [{ amount: 790.0 }],
    });

    expect(result.totalBills).toBe(2);
    expect(result.billedRevenue).toBe(11857.1);
    expect(result.collectedRevenue).toBe(4443.2);
    expect(result.outstandingBalance).toBe(7413.9);
    expect(result.overpaidCreditTotal).toBe(800.0);
    // Core accounting invariant
    expect(roundMoney(result.billedRevenue - result.collectedRevenue)).toBe(result.outstandingBalance);

    // Payment method sum strictly equals collectedRevenue
    const methodSum = roundMoney(
      Object.values(result.byPaymentMethod).reduce((sum, amt) => sum + amt, 0)
    );
    expect(methodSum).toBe(result.collectedRevenue);
    expect(result.advancePaymentsTotal).toBe(200.0);
  });

  it('wires Reports, Dashboard, and Billing Hub to the canonical reconciliation helper', () => {
    const analyticsSvc = readRepoFile('apps/api/src/services/analyticsService.ts');
    const analyticsRoute = readRepoFile('apps/api/src/routes/analytics.ts');
    const billingRoute = readRepoFile('apps/api/src/routes/billing.ts');

    expect(analyticsSvc).toContain('loadReconciledRevenueMetrics');
    expect(analyticsSvc).toContain('reconcileRevenueMetrics');
    expect(analyticsRoute).toContain('loadReconciledRevenueMetrics');
    expect(billingRoute).toMatch(/router\.get\(\s*'\/summary'/);
  });
});

describe('P0 Insurance Balance, Status & Audit Filters', () => {
  it('marks partially settled claims as SETTLED when remaining invoice balance reaches ₹0.00', () => {
    const claim = {
      status: 'PARTIALLY_SETTLED',
      claimedAmount: 1000,
      approvedAmount: 1000,
      settlements: [{ amount: 400 }],
      bill: { grossTotal: 1000, paidAmount: 1000 }, // 600 paid by patient, 400 by insurer -> 0 left
    };
    const balances = computeClaimBalances(claim);
    expect(balances.billOutstanding).toBe(0);
    expect(balances.settleableBalance).toBe(0);
    expect(balances.effectiveStatus).toBe('SETTLED');
  });

  it('guards exact/duplicate/over-settlement and normalizes audit search queries', () => {
    const insRoute = readRepoFile('apps/api/src/routes/insurance.ts');
    expect(insRoute).toContain('cumulativeSettled + 0.01 < maxCap && newOutstanding > 0.009');
    expect(insRoute).toContain('DUPLICATE_SETTLEMENT');
    expect(insRoute).toContain('OVERPAYMENT_NOT_ALLOWED');

    const insPage = readRepoFile('apps/web/src/app/(dashboard)/billing/insurance/page.tsx');
    expect(insPage).toContain('getClaimSettleableBalance(c) > 0.009');

    const platformRoute = readRepoFile('apps/api/src/routes/platform.ts');
    expect(platformRoute).toContain("action.trim().replace(/\\s+/g, '_')");
  });
});

describe('P0 Lab Criticals / Counts & P1 Fixes', () => {
  it('uses valid laboratory permissions and includes CRITICAL flag in dashboard counts', () => {
    const labHub = readRepoFile('apps/web/src/app/(dashboard)/laboratory/page.tsx');
    expect(labHub).not.toContain('laboratory.results.verify');
    expect(labHub).not.toContain('laboratory.results.create');
    expect(labHub).toContain("can('laboratory.results.read')");
    expect(labHub).toContain("can('laboratory.validate')");

    const analyticsRoute = readRepoFile('apps/api/src/routes/analytics.ts');
    expect(analyticsRoute).toContain('prisma.criticalResult');

    const labRoute = readRepoFile('apps/api/src/routes/laboratory.ts');
    expect(labRoute).toContain("'/stats'");
    expect(labRoute).toContain("'CRITICAL', 'CRITICAL_LOW', 'CRITICAL_HIGH'");
  });

  it('cleans OT diagnosis table, fixes TV branch label, adds module filter clear, and caches PACS probe', () => {
    const otPage = readRepoFile('apps/web/src/app/(dashboard)/operations/ot/page.tsx');
    expect(otPage).toContain('cleanDiagnosisDisplay');

    const tvPage = readRepoFile('apps/web/src/app/(dashboard)/queue/display/page.tsx');
    expect(tvPage).toContain('board?.branchName');

    const modulesPage = readRepoFile('apps/web/src/app/(platform)/platform/modules/page.tsx');
    expect(modulesPage).toContain('Clear module filter');
    expect(modulesPage).toContain('Clear organization search');

    const radRoute = readRepoFile('apps/api/src/routes/radiology.ts');
    expect(radRoute).toContain('pacsConfigCache');
  });
});
