/**
 * Financial rounding & line calculation helpers.
 * Rounds all monetary amounts to 2 decimal places (standard half-away-from-zero for currency).
 */
export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculateLineTotal(
  quantity: number,
  unitPrice: number,
  discountAmount = 0,
  taxAmount = 0
): number {
  const gross = roundMoney(quantity * unitPrice);
  const net = roundMoney(gross - discountAmount + taxAmount);
  return Math.max(0, net);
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
  const subTotal = roundMoney(
    items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0)
  );
  const totalDiscount = roundMoney(
    items.reduce((sum, item) => sum + (item.discountAmount || 0), 0)
  );
  const totalTax = roundMoney(
    items.reduce((sum, item) => sum + (item.taxAmount || 0), 0)
  );
  const grossTotal = Math.max(0, roundMoney(subTotal - totalDiscount + totalTax));
  const paid = roundMoney(paidAmount);
  const outstandingAmount = Math.max(0, roundMoney(grossTotal - paid));
  const patientPayable = Math.max(0, roundMoney(grossTotal - paid - payerExpected));

  return {
    subTotal,
    totalDiscount,
    totalTax,
    grossTotal,
    paidAmount: paid,
    outstandingAmount,
    patientPayable,
  };
}
