import { describe, it, expect } from 'vitest';
import {
  toPaise,
  fromPaise,
  roundMoney,
  calculateLineTotal,
  computeBillTotals,
} from '../apps/api/src/utils/money';
import {
  formatDateIN,
  formatDateTimeIN,
  formatStatusLabel,
} from '../apps/web/src/lib/dateFormat';

describe('Phase 1 Financial Integrity (Integer Paise Arithmetic)', () => {
  it('avoids IEEE-754 floating-point drift on classic decimal edge cases', () => {
    expect(fromPaise(toPaise(0.1) + toPaise(0.2))).toBe(0.3);
    expect(fromPaise(toPaise(10.1) + toPaise(20.2))).toBe(30.3);
    expect(fromPaise(toPaise(19.99) + toPaise(0.01))).toBe(20);
    expect(roundMoney(100.005)).toBe(100.01);
  });

  it('computes line totals and bill totals exact to paisa', () => {
    const line = calculateLineTotal(3, 33.33, 0.09, 5.99);
    // 3 * 33.33 = 99.99; 99.99 - 0.09 + 5.99 = 105.89
    expect(line).toBe(105.89);

    const totals = computeBillTotals(
      [
        { quantity: 1, unitPrice: 19.99, discountAmount: 0, taxAmount: 0.01 },
        { quantity: 1, unitPrice: 10.1, discountAmount: 0.1, taxAmount: 20.2 },
      ],
      30.0,
      0
    );
    expect(totals.subTotal).toBe(30.09);
    expect(totals.totalDiscount).toBe(0.1);
    expect(totals.totalTax).toBe(20.21);
    expect(totals.grossTotal).toBe(50.2);
    expect(totals.paidAmount).toBe(30.0);
    expect(totals.outstandingAmount).toBe(20.2);
  });

  it('formats IST dates as DD/MM/YYYY and humanizes raw status codes', () => {
    expect(formatDateIN('2026-03-31T20:00:00.000Z')).toBe('01/04/2026');
    expect(formatDateTimeIN('2026-03-31T20:00:00.000Z')).toMatch(/^01\/04\/2026, 01:30\s?am(?:\s+IST)?$/i);
    expect(formatStatusLabel('IN_CONSULTATION')).toBe('In Consultation');
    expect(formatStatusLabel('PARTIALLY_SETTLED')).toBe('Partially Settled');
    expect(formatStatusLabel('IN_PROGRESS')).toBe('In Progress');
  });
});
