import { randomInt } from 'crypto';
import { AppError } from './errors';
import { roundMoney } from './money';

/** Discounts above this share of the bill subtotal need a supervisor (approvals.decide). */
export const DISCOUNT_APPROVAL_THRESHOLD_PERCENT = 25;

export interface BillDiscountInput {
  discountType: 'FIXED' | 'PERCENTAGE';
  value: number;
  category: string;
  reason: string;
  approvedBy?: string | null;
}

/** Amount and percentage a discount would take off this bill, checking the bill can take one. */
export function measureBillDiscount(bill: any, input: Pick<BillDiscountInput, 'discountType' | 'value'>) {
  if (bill.status === 'CANCELLED') {
    throw AppError.badRequest('Cannot apply discount to a cancelled bill', 'BILL_CANCELLED');
  }
  const baseAmount = roundMoney(bill.subTotal || bill.grossTotal || 0);
  if (baseAmount <= 0) {
    throw AppError.badRequest('Bill has no billable subtotal for discount');
  }
  const discountAmount =
    input.discountType === 'PERCENTAGE'
      ? roundMoney((baseAmount * Math.min(100, input.value)) / 100)
      : roundMoney(input.value);
  const discountPercent = (discountAmount / baseAmount) * 100;
  // The 25% limit is on the bill's total discount, so two 20% discounts cannot add up past it
  const totalDiscountPercent = ((roundMoney(bill.totalDiscount || 0) + discountAmount) / baseAmount) * 100;
  return { discountAmount, discountPercent, totalDiscountPercent };
}

/**
 * Writes a discount onto a bill (totals, outstanding, status) and audits it, inside the caller's
 * transaction. Used both for direct discounts and for ones a supervisor approved in the inbox.
 */
export async function applyBillDiscount(
  tx: any,
  bill: any,
  input: BillDiscountInput,
  ctx: { tenantId: string; userId: string; approvalId?: string }
) {
  const { discountAmount } = measureBillDiscount(bill, input);

  const newTotalDiscount = roundMoney((bill.totalDiscount || 0) + discountAmount);
  const newGrossTotal = Math.max(0, roundMoney((bill.subTotal || 0) - newTotalDiscount + (bill.totalTax || 0)));
  const paidAmount = roundMoney(bill.paidAmount || 0);

  if (newGrossTotal < paidAmount - 0.01) {
    throw AppError.badRequest(
      `Discount would reduce gross total (${newGrossTotal.toFixed(2)}) below paid amount (${paidAmount.toFixed(2)})`,
      'DISCOUNT_EXCEEDS_BALANCE'
    );
  }

  const outstandingAmount = Math.max(0, roundMoney(newGrossTotal - paidAmount));
  const patientPayable = Math.max(0, roundMoney(newGrossTotal - paidAmount - (bill.payerExpected || 0)));
  const nextStatus = outstandingAmount === 0 && paidAmount > 0 ? 'PAID' : bill.status;

  const updatedBill = await tx.bill.update({
    where: { id: bill.id },
    data: {
      totalDiscount: newTotalDiscount,
      grossTotal: newGrossTotal,
      outstandingAmount,
      patientPayable,
      status: nextStatus,
    },
    include: { items: true, payments: true },
  });

  await tx.auditLog.create({
    data: {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'BILL_DISCOUNT_APPLIED',
      entity: 'Bill',
      entityId: bill.id,
      after: {
        discountType: input.discountType,
        value: input.value,
        discountAmount,
        category: input.category,
        reason: input.reason,
        approvedBy: input.approvedBy || null,
        approvalId: ctx.approvalId || null,
        resultingGrossTotal: newGrossTotal,
        resultingOutstanding: outstandingAmount,
      },
    },
  });

  return updatedBill;
}

/**
 * Files a "discount above 25%" request in the hospital approvals inbox, carrying what is needed
 * to apply the discount once a supervisor approves it. Reuses an open request for the same bill
 * and discount so pressing the button twice does not queue two.
 */
export async function requestDiscountApproval(
  prismaClient: any,
  bill: any,
  input: BillDiscountInput,
  ctx: { tenantId: string; userId: string; hospitalId?: string | null },
  measured: { discountAmount: number; discountPercent: number }
) {
  const open = await prismaClient.systemSetting.findMany({
    where: { tenantId: ctx.tenantId, key: { startsWith: 'approval_req_' } },
  });
  for (const s of open) {
    try {
      const r = JSON.parse(s.value);
      if (
        r.type === 'DISCOUNT_ABOVE_25' &&
        r.status === 'PENDING' &&
        r.metadata?.billId === bill.id &&
        r.metadata?.discountType === input.discountType &&
        r.metadata?.value === input.value
      ) {
        return r;
      }
    } catch {}
  }

  const id = `APR-${Date.now()}-${randomInt(100, 1000)}`;
  const record = {
    id,
    tenantId: ctx.tenantId,
    hospitalId: ctx.hospitalId || bill.hospitalId || null,
    type: 'DISCOUNT_ABOVE_25',
    entityId: bill.id,
    reference: bill.billNumber,
    title: `Discount ${measured.discountPercent.toFixed(1)}% on ${bill.billNumber}`,
    amount: measured.discountAmount,
    reason: input.reason,
    metadata: {
      billId: bill.id,
      discountType: input.discountType,
      value: input.value,
      category: input.category,
      discountPercent: Math.round(measured.discountPercent * 10) / 10,
    },
    requestedById: ctx.userId,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    decidedAt: null,
    approvedById: null,
    comments: null,
  };
  await prismaClient.systemSetting.create({
    data: { tenantId: ctx.tenantId, key: `approval_req_${id}`, value: JSON.stringify(record) },
  });
  return record;
}
