/**
 * Financial rounding & line calculation helpers.
 * Uses integer paise arithmetic to avoid IEEE-754 floating-point drift.
 */
export function toPaise(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100);
}

export function fromPaise(paise: number): number {
  if (!Number.isFinite(paise)) return 0;
  return Math.round(paise) / 100;
}

export function roundMoney(value: number): number {
  return fromPaise(toPaise(value));
}

export function calculateLineTotal(
  quantity: number,
  unitPrice: number,
  discountAmount = 0,
  taxAmount = 0
): number {
  const grossPaise = toPaise(quantity * unitPrice);
  const netPaise = grossPaise - toPaise(discountAmount) + toPaise(taxAmount);
  return fromPaise(Math.max(0, netPaise));
}

export function computeBillTotals(
  items: Array<{
    quantity: number;
    unitPrice: number;
    discountAmount?: number;
    taxAmount?: number;
    lineTotal?: number;
  }>,
  paidAmount = 0,
  payerExpected = 0
) {
  const subTotalPaise = items.reduce((sum, item) => sum + toPaise(item.quantity * item.unitPrice), 0);
  const totalDiscountPaise = items.reduce((sum, item) => sum + toPaise(item.discountAmount || 0), 0);
  const totalTaxPaise = items.reduce((sum, item) => sum + toPaise(item.taxAmount || 0), 0);
  const grossTotalPaise = Math.max(0, subTotalPaise - totalDiscountPaise + totalTaxPaise);
  const paidPaise = toPaise(paidAmount);
  const payerPaise = toPaise(payerExpected);
  const outstandingPaise = Math.max(0, grossTotalPaise - paidPaise);
  const patientPayablePaise = Math.max(0, grossTotalPaise - paidPaise - payerPaise);

  return {
    subTotal: fromPaise(subTotalPaise),
    totalDiscount: fromPaise(totalDiscountPaise),
    totalTax: fromPaise(totalTaxPaise),
    grossTotal: fromPaise(grossTotalPaise),
    paidAmount: fromPaise(paidPaise),
    outstandingAmount: fromPaise(outstandingPaise),
    patientPayable: fromPaise(patientPayablePaise),
  };
}
