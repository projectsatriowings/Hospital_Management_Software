import { AppError } from '../utils/errors';
import { roundMoney } from '../utils/money';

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
}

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

  return {
    cleared: outstandingBills.length === 0,
    outstandingAmount,
    outstandingBills,
  };
}

export async function getAdmissionBillingClearance(
  prismaClient: any,
  tenantId: string,
  admissionId: string
): Promise<{ admissionId: string } & BillingClearanceResult> {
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
