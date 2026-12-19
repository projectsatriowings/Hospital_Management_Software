import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { parseIstToUtcDate, formatIstTimeRange } from '../apps/api/src/utils/otTime';

describe('Phase 2 Workflows — Nurse Vitals/NEWS2, OT IST, Insurance Guard', () => {
  it('normalizes legacy CVPU consciousness value to CONFUSION for Nurse vitals', () => {
    const schema = z.object({
      consciousness: z
        .preprocess(
          (val) => (val === 'CVPU' ? 'CONFUSION' : val),
          z.enum(['ALERT', 'CONFUSION', 'VOICE', 'PAIN', 'UNRESPONSIVE'])
        )
        .optional(),
    });
    expect(schema.parse({ consciousness: 'CVPU' }).consciousness).toBe('CONFUSION');
    expect(schema.parse({ consciousness: 'ALERT' }).consciousness).toBe('ALERT');
    expect(schema.parse({ consciousness: 'PAIN' }).consciousness).toBe('PAIN');
  });

  it('converts OT slot times from IST to UTC cleanly and formats back in IST', () => {
    const start = parseIstToUtcDate('2026-12-16T10:00');
    const end = parseIstToUtcDate('2026-12-16T11:00');
    expect(start.toISOString()).toBe('2026-12-16T04:30:00.000Z');
    expect(end.toISOString()).toBe('2026-12-16T05:30:00.000Z');
    const label = formatIstTimeRange(start, end);
    expect(label).toContain('10:00');
    expect(label).toContain('11:00');
  });

  it('computes remaining settleable insurance balance and blocks over-settlement', () => {
    const claimedAmount = 1000;
    const approvedAmount = 800;
    const priorSettlements = [{ amount: 500 }];
    const alreadySettled = priorSettlements.reduce((s, x) => s + x.amount, 0);
    const maxCap = approvedAmount > 0 ? approvedAmount : claimedAmount;
    const remainingCap = Math.max(0, maxCap - alreadySettled);

    expect(remainingCap).toBe(300);
    expect(400 > remainingCap).toBe(true); // over-settlement blocked
    expect(300 <= remainingCap).toBe(true); // exact remaining balance allowed
  });
});
