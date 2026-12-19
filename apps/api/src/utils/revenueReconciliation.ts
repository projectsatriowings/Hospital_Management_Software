import { toPaise, fromPaise, roundMoney } from './money';

export interface BillForReconciliation {
  id?: string;
  grossTotal?: number | null;
  paidAmount?: number | null;
  totalDiscount?: number | null;
  status?: string | null;
}

export interface PaymentForReconciliation {
  id?: string;
  billId?: string | null;
  paymentMethod?: string | null;
  paymentType?: string | null;
  status?: string | null;
  amount?: number | null;
  refunds?: Array<{ amount?: number | null; status?: string | null }> | null;
}

export interface RefundForReconciliation {
  amount?: number | null;
  status?: string | null;
}

export interface ClaimSettlementForReconciliation {
  amount?: number | null;
}

export interface ReconciledRevenueResult {
  totalBills: number;
  billedRevenue: number;
  collectedRevenue: number;
  grossCollectedReceipts: number;
  overpaidCreditTotal: number;
  outstandingBalance: number;
  totalDiscounts: number;
  totalRefunded: number;
  netCollections: number;
  advancePaymentsTotal: number;
  byPaymentMethod: Record<string, number>;
  outstandingCount: number;
  partiallyPaidCount: number;
}

/**
 * Single canonical revenue reconciliation engine shared across Reports & Analytics,
 * Executive Overview, Hospital Dashboard, and Billing Hub.
 *
 * Guarantees exact paise invariants:
 *   1. billedRevenue - collectedRevenue === outstandingBalance
 *   2. sum(Object.values(byPaymentMethod)) === collectedRevenue
 *   3. All totals rounded to 2 decimal places via integer paise arithmetic
 */
export function reconcileRevenueMetrics(params: {
  bills: BillForReconciliation[];
  payments?: PaymentForReconciliation[];
  refunds?: RefundForReconciliation[];
  claimSettlements?: ClaimSettlementForReconciliation[];
}): ReconciledRevenueResult {
  const activeBills = (params.bills || []).filter((b) =>
    ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID'].includes(String(b.status || '').toUpperCase())
  );

  let billedPaise = 0;
  let collectedOnBillsPaise = 0;
  let outstandingPaise = 0;
  let overpaidCreditPaise = 0;
  let discountPaise = 0;
  let outstandingCount = 0;
  let partiallyPaidCount = 0;

  for (const b of activeBills) {
    const grossP = Math.max(0, toPaise(Number(b.grossTotal || 0)));
    const paidRawP = Math.max(0, toPaise(Number(b.paidAmount || 0)));
    const discP = Math.max(0, toPaise(Number(b.totalDiscount || 0)));

    const appliedP = Math.min(grossP, paidRawP);
    const outP = grossP - appliedP;
    const excessP = paidRawP - appliedP;

    billedPaise += grossP;
    collectedOnBillsPaise += appliedP;
    outstandingPaise += outP;
    overpaidCreditPaise += excessP;
    discountPaise += discP;

    if (outP > 0) outstandingCount += 1;
    if (appliedP > 0 && outP > 0) partiallyPaidCount += 1;
  }

  let refundedPaise = 0;
  for (const r of params.refunds || []) {
    if (r.status && r.status !== 'COMPLETED') continue;
    refundedPaise += Math.max(0, toPaise(Number(r.amount || 0)));
  }

  const methodPaise: Record<string, number> = {};
  let advancePaise = 0;
  let paymentReceiptsPaise = 0;

  for (const p of params.payments || []) {
    if (p.status && !['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED', 'COMPLETED'].includes(p.status)) {
      continue;
    }
    const amtP = Math.max(0, toPaise(Number(p.amount || 0)));
    if (p.paymentType === 'ADVANCE') {
      advancePaise += amtP;
      continue;
    }
    // Subtract completed refunds already attached to this payment so refunded amounts aren't double-counted
    const paymentRefundedP = Array.isArray(p.refunds)
      ? p.refunds
          .filter((rf) => !rf.status || rf.status === 'COMPLETED')
          .reduce((acc, rf) => acc + Math.max(0, toPaise(Number(rf.amount || 0))), 0)
      : 0;
    const netPaymentP = Math.max(0, amtP - paymentRefundedP);
    if (netPaymentP === 0) continue;

    const methodKey = String(p.paymentMethod || 'OTHER').toUpperCase();
    methodPaise[methodKey] = (methodPaise[methodKey] || 0) + netPaymentP;
    paymentReceiptsPaise += netPaymentP;
  }

  let settlementPaise = 0;
  for (const cs of params.claimSettlements || []) {
    settlementPaise += Math.max(0, toPaise(Number(cs.amount || 0)));
  }
  if (settlementPaise > 0) {
    methodPaise['INSURANCE'] = (methodPaise['INSURANCE'] || 0) + settlementPaise;
  }

  // Reconcile payment method sum strictly to collectedRevenue (collectedOnBillsPaise)
  let currentMethodSumP = Object.values(methodPaise).reduce((s, v) => s + v, 0);
  if (currentMethodSumP < collectedOnBillsPaise) {
    const gapP = collectedOnBillsPaise - currentMethodSumP;
    const fallbackKey = settlementPaise > 0 ? 'INSURANCE' : 'ADVANCE_APPLIED';
    methodPaise[fallbackKey] = (methodPaise[fallbackKey] || 0) + gapP;
  } else if (currentMethodSumP > collectedOnBillsPaise) {
    // Trim unapplied/overpaid/unlinked excess proportionally from largest buckets down to exact paisa
    let excessToTrim = currentMethodSumP - collectedOnBillsPaise;
    const entries = Object.entries(methodPaise).sort((a, b) => b[1] - a[1]);
    for (const [k, val] of entries) {
      if (excessToTrim <= 0) break;
      const take = Math.min(val, excessToTrim);
      methodPaise[k] = val - take;
      excessToTrim -= take;
    }
  }

  const byPaymentMethod: Record<string, number> = {};
  for (const [k, pVal] of Object.entries(methodPaise)) {
    if (pVal > 0) {
      byPaymentMethod[k] = fromPaise(pVal);
    }
  }

  const billedRevenue = fromPaise(billedPaise);
  const collectedRevenue = fromPaise(collectedOnBillsPaise);
  const outstandingBalance = fromPaise(outstandingPaise);
  const grossCollectedReceipts = fromPaise(collectedOnBillsPaise + overpaidCreditPaise);

  return {
    totalBills: activeBills.length,
    billedRevenue,
    collectedRevenue,
    grossCollectedReceipts,
    overpaidCreditTotal: fromPaise(overpaidCreditPaise),
    outstandingBalance,
    totalDiscounts: fromPaise(discountPaise),
    totalRefunded: fromPaise(refundedPaise),
    // Net collections = collected revenue minus completed refunds
    netCollections: Math.max(0, fromPaise(collectedOnBillsPaise - refundedPaise)),
    advancePaymentsTotal: fromPaise(advancePaise),
    byPaymentMethod,
    outstandingCount,
    partiallyPaidCount,
  };
}

export async function loadReconciledRevenueMetrics(
  db: any,
  tenantId: string,
  options: {
    from?: Date;
    to?: Date;
    hospitalId?: string;
    branchId?: string;
    departmentId?: string;
  } = {}
): Promise<ReconciledRevenueResult> {
  const dateWhere =
    options.from || options.to
      ? {
          ...(options.from ? { gte: options.from } : {}),
          ...(options.to ? { lte: options.to } : {}),
        }
      : undefined;

  const billWhere: any = {
    tenantId,
    status: { not: 'CANCELLED' },
    ...(options.hospitalId ? { hospitalId: options.hospitalId } : {}),
    ...(options.branchId ? { branchId: options.branchId } : {}),
    ...(options.departmentId ? { encounter: { departmentId: options.departmentId } } : {}),
    ...(dateWhere ? { billDate: dateWhere } : {}),
  };

  const scopeToFilteredBills = Boolean(
    options.hospitalId || options.branchId || options.departmentId || dateWhere
  );

  const [bills, payments, refunds, claimSettlements] = await Promise.all([
    db.bill.findMany({
      where: billWhere,
      select: {
        id: true,
        grossTotal: true,
        paidAmount: true,
        totalDiscount: true,
        status: true,
      },
    }),
    db.payment.findMany({
      where: {
        tenantId,
        status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
        ...(scopeToFilteredBills
          ? {
              bill: {
                status: { not: 'CANCELLED' },
                ...(options.hospitalId ? { hospitalId: options.hospitalId } : {}),
                ...(options.branchId ? { branchId: options.branchId } : {}),
                ...(options.departmentId ? { encounter: { departmentId: options.departmentId } } : {}),
                ...(dateWhere ? { billDate: dateWhere } : {}),
              },
            }
          : {}),
      },
      select: {
        id: true,
        billId: true,
        paymentMethod: true,
        paymentType: true,
        status: true,
        amount: true,
        refunds: { select: { amount: true, status: true } },
      },
    }),
    db.refund.findMany({
      where: {
        tenantId,
        status: 'COMPLETED',
        ...(scopeToFilteredBills
          ? {
              payment: {
                bill: {
                  ...(options.hospitalId ? { hospitalId: options.hospitalId } : {}),
                  ...(options.branchId ? { branchId: options.branchId } : {}),
                  ...(options.departmentId ? { encounter: { departmentId: options.departmentId } } : {}),
                  ...(dateWhere ? { billDate: dateWhere } : {}),
                },
              },
            }
          : {}),
      },
      select: { amount: true, status: true },
    }),
    db.claimSettlement
      .findMany({
        where: {
          claim: {
            tenantId,
            ...(scopeToFilteredBills
              ? {
                  bill: {
                    ...(options.hospitalId ? { hospitalId: options.hospitalId } : {}),
                    ...(options.branchId ? { branchId: options.branchId } : {}),
                    ...(options.departmentId ? { encounter: { departmentId: options.departmentId } } : {}),
                    ...(dateWhere ? { billDate: dateWhere } : {}),
                  },
                }
              : {}),
          },
        },
        select: { amount: true },
      })
      .catch(() => []),
  ]);

  return reconcileRevenueMetrics({ bills, payments, refunds, claimSettlements });
}

