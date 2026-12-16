import { describe, it, expect } from 'vitest';
import { parseIstToUtcDate, formatIstTimeRange } from '../apps/api/src/utils/otTime';

describe('OT Scheduling IST/UTC Conversion', () => {
  it('parses naive datetime-local string as Asia/Kolkata (UTC+05:30) without double-shifting', () => {
    const start = parseIstToUtcDate('2026-12-16T10:00');
    const end = parseIstToUtcDate('2026-12-16T11:00');

    expect(start.toISOString()).toBe('2026-12-16T04:30:00.000Z');
    expect(end.toISOString()).toBe('2026-12-16T05:30:00.000Z');

    const formatted = formatIstTimeRange(start, end);
    expect(formatted).toContain('10:00');
    expect(formatted).toContain('11:00');
    expect(formatted).toContain('IST');
  });

  it('preserves explicit ISO offset without shifting again', () => {
    const explicitIst = parseIstToUtcDate('2026-12-16T10:00:00+05:30');
    const explicitUtc = parseIstToUtcDate('2026-12-16T04:30:00.000Z');
    expect(explicitIst.toISOString()).toBe('2026-12-16T04:30:00.000Z');
    expect(explicitUtc.toISOString()).toBe('2026-12-16T04:30:00.000Z');
  });
});
