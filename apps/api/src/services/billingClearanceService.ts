import { AppError } from '../utils/errors';
import { roundMoney } from '../utils/money';
import { syncAdmissionBedCharges } from './ipdBedService';

export const UNPAID_BILL_STATUSES = new Set([
  'DRAFT',
  'INVOICED',
  'FINALIZED',
  'PARTIALLY_PAID',
]);

export interface OutstandingBillSummary {
  id: string;
  billNumber: string;
  billType: string;
  status: string;
  grossTotal: number;
  paidAmount: number;
  outstandingAmount: number;
}

export interface BillingClearanceResult {
  cleared: boolean;
  outstandingAmount: number;
  outstandingBills: OutstandingBillSummary[];
  draftBillsCount: number;
  pendingMarCount?: number;
  pendingMarOrders?: Array<{ id: string; medicationName: string; pendingDoses: number }>;
  summaryComplete?: boolean;
  blockers?: Array<{ code: string; message: string; target?: BlockerTarget }>;
}

export type BlockerTarget = 'MAR' | 'BILLING' | 'SUMMARY' | 'RESULTS';

export function computeBillOutstanding(bill: {
  grossTotal?: number | null;
  paidAmount?: number | null;
  outstandingAmount?: number | null;
}): number {
  const derived = roundMoney(Math.max(0, (bill.grossTotal || 0) - (bill.paidAmount || 0)));
  if (bill.outstandingAmount == null) return derived;
  return roundMoney(Math.max(derived, bill.outstandingAmount));
}

export function evaluateBillsClearance(bills: Array<any>): BillingClearanceResult {
  const outstandingBills: OutstandingBillSummary[] = [];

  for (const bill of bills || []) {
    if (!bill || bill.status === 'CANCELLED' || bill.status === 'PAID') continue;
    if (!UNPAID_BILL_STATUSES.has(bill.status)) continue;

    const outstanding = computeBillOutstanding(bill);
    if (outstanding > 0) {
      outstandingBills.push({
        id: bill.id,
        billNumber: bill.billNumber,
        billType: bill.billType,
        status: bill.status,
        grossTotal: roundMoney(bill.grossTotal || 0),
        paidAmount: roundMoney(bill.paidAmount || 0),
        outstandingAmount: outstanding,
      });
    }
  }

  const outstandingAmount = roundMoney(
    outstandingBills.reduce((sum, b) => sum + b.outstandingAmount, 0)
  );
  const draftBillsCount = outstandingBills.filter((b) => b.status === 'DRAFT').length;

  return {
    cleared: outstandingBills.length === 0,
    outstandingAmount,
    outstandingBills,
    draftBillsCount,
  };
}

export function evaluateDischargeBlockers(params: {
  bills: Array<any>;
  medicationOrders?: Array<any>;
  dischargeSummary?: any;
  /** Critical results nobody has acknowledged yet */
  criticalResults?: Array<any>;
  /** The person asking is a doctor, so confirming the discharge also signs the summary */
  canApproveSummary?: boolean;
  /** Set when bed charges could not be posted: the bill total cannot be trusted */
  billingSyncError?: string;
}) {
  const billing = evaluateBillsClearance(params.bills || []);
  const pendingMarOrders: Array<{ id: string; medicationName: string; pendingDoses: number }> = [];
  for (const ord of params.medicationOrders || []) {
    if (!ord || ord.status !== 'ACTIVE') continue;
    const freq = String(ord.frequency || '').toUpperCase();
    if (/\b(PRN|SOS|AS\s*NEEDED)\b/.test(freq)) continue;
    const admins = ord.administrations || [];
    const pendingDoses = admins.filter((a: any) => ['SCHEDULED', 'DELAYED'].includes(a.status)).length;
    if (pendingDoses > 0) {
      pendingMarOrders.push({
        id: ord.id,
        medicationName: ord.medicationName || 'Medication',
        pendingDoses,
      });
    }
  }
  const pendingMarCount = pendingMarOrders.reduce((s, o) => s + o.pendingDoses, 0);

  const summary = params.dischargeSummary;
  const summaryComplete = Boolean(
    summary &&
      String(summary.finalDiagnosis || '').trim().length > 0 &&
      String(summary.hospitalCourse || '').trim().length > 0
  );

  const summaryApproved = ['COMPLETED', 'AMENDED'].includes(summary?.status);

  const blockers: Array<{ code: string; message: string; target: BlockerTarget }> = [];
  if (pendingMarCount > 0) {
    blockers.push({
      code: 'PENDING_MAR_DOSES',
      message: `${pendingMarCount} pending MAR dose(s) across ${pendingMarOrders.map((o) => o.medicationName).join(', ')} must be administered or cancelled/discontinued before discharge.`,
      target: 'MAR',
    });
  }
  if (!billing.cleared) {
    const draftLabel = billing.draftBillsCount > 0 ? ` (${billing.draftBillsCount} unfinalised draft bill)` : '';
    blockers.push({
      code: 'BILLING_CLEARANCE_REQUIRED',
      message: `Outstanding/unfinalised IPD balance: Rs. ${billing.outstandingAmount.toFixed(2)} across ${billing.outstandingBills.length} invoice(s)${draftLabel}. Finalise and settle before discharge.`,
      target: 'BILLING',
    });
  }
  if (params.billingSyncError) {
    blockers.push({ code: 'BILLING_SYNC_FAILED', message: params.billingSyncError, target: 'BILLING' });
  }
  const criticalResults = params.criticalResults || [];
  if (criticalResults.length > 0) {
    const labels = criticalResults
      .map((c: any) => `${c.orderItem?.testName || 'Lab result'} (${c.resultValue ?? 'critical'})`)
      .join(', ');
    blockers.push({
      code: 'CRITICAL_RESULTS_PENDING',
      message: `${criticalResults.length} critical result(s) not acknowledged yet: ${labels}. Acknowledge them in Laboratory before discharge.`,
      target: 'RESULTS',
    });
  }
  if (!summaryComplete) {
    blockers.push({
      code: 'DISCHARGE_SUMMARY_INCOMPLETE',
      message: 'Complete Discharge Summary (Final Diagnosis and Hospital Course) before confirming discharge.',
      target: 'SUMMARY',
    });
  } else if (!summaryApproved && !params.canApproveSummary) {
    blockers.push({
      code: 'DISCHARGE_SUMMARY_NOT_APPROVED',
      message: 'A doctor must approve the Discharge Summary before the patient is discharged.',
      target: 'SUMMARY',
    });
  }

  return {
    ...billing,
    pendingMarCount,
    pendingMarOrders,
    summaryComplete,
    summaryApproved,
    pendingCriticalCount: criticalResults.length,
    blockers,
    canDischarge: blockers.length === 0,
  };
}

/**
 * The one discharge check, used by the clearance panel and by both ways of confirming a discharge.
 * Bed charges are brought up to date first so the balance is the real one.
 */
export async function getDischargeClearance(
  db: any,
  opts: { tenantId: string; admissionId: string; userId: string; canApproveSummary: boolean }
) {
  const found = await db.admission.findFirst({
    where: { id: opts.admissionId, tenantId: opts.tenantId },
    select: { status: true },
  });
  if (!found) throw AppError.notFound('Admission not found');
  const isOpen = !['DISCHARGED', 'CANCELLED'].includes(found.status);
  const billingSync = isOpen ? await syncAdmissionBedCharges(db, opts.admissionId, opts.userId) : null;

  const admission = await db.admission.findFirst({
    where: { id: opts.admissionId, tenantId: opts.tenantId },
    include: {
      bedAllocations: { where: { status: 'ACTIVE' }, include: { bed: { include: { ward: true } } } },
      encounter: { include: { bills: true } },
      medicationOrders: { where: { status: 'ACTIVE' }, include: { administrations: true } },
      dischargeSummary: true,
    },
  });
  const criticalResults = isOpen
    ? await db.criticalResult.findMany({
        where: {
          tenantId: opts.tenantId,
          patientId: admission.patientId,
          status: 'PENDING',
          OR: [
            { orderItem: { order: { encounterId: admission.encounterId } } },
            { createdAt: { gte: admission.admissionDate } },
          ],
        },
        select: { id: true, resultValue: true, orderItem: { select: { testName: true } } },
      })
    : [];

  const clearance = evaluateDischargeBlockers({
    bills: admission.encounter?.bills || [],
    medicationOrders: admission.medicationOrders,
    dischargeSummary: admission.dischargeSummary,
    criticalResults,
    canApproveSummary: opts.canApproveSummary,
    billingSyncError: billingSync?.status === 'FAILED' ? billingSync.message : undefined,
  });
  return { admission, clearance };
}

export async function getAdmissionBillingClearance(
  prismaClient: any,
  tenantId: string,
  admissionId: string,
  userId?: string
): Promise<{ admissionId: string } & BillingClearanceResult> {
  // The billing desk must see the same amount as the ward chart, bed days included
  if (userId) {
    const found = await prismaClient.admission.findFirst({
      where: { id: admissionId, tenantId },
      select: { status: true },
    });
    if (found && !['DISCHARGED', 'CANCELLED'].includes(found.status)) {
      await syncAdmissionBedCharges(prismaClient, admissionId, userId);
    }
  }
  const admission = await prismaClient.admission.findFirst({
    where: { id: admissionId, tenantId },
    include: {
      encounter: {
        include: {
          bills: true,
        },
      },
    },
  });

  if (!admission) {
    throw AppError.notFound('Admission not found');
  }

  const result = evaluateBillsClearance(admission.encounter?.bills || []);
  return {
    admissionId: admission.id,
    ...result,
  };
}
