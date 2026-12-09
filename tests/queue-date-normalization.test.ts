import { describe, it, expect } from 'vitest';
import { normalizeQueueDate } from '../apps/api/src/routes/scheduling';

describe('Queue Date & Timezone Normalization', () => {
  it('defaults to current UTC calendar day when date is omitted, empty, or "undefined"', () => {
    const now = new Date();
    const expected = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    expect(normalizeQueueDate(undefined).toISOString()).toBe(expected.toISOString());
    expect(normalizeQueueDate('').toISOString()).toBe(expected.toISOString());
    expect(normalizeQueueDate('undefined').toISOString()).toBe(expected.toISOString());
  });

  it('normalizes date-only YYYY-MM-DD inputs to exact UTC midnight', () => {
    expect(normalizeQueueDate('2026-12-09').toISOString()).toBe('2026-12-09T00:00:00.000Z');
  });

  it('respects positive and negative timezone-offset ISO timestamps across UTC day boundaries', () => {
    // 2026-12-10 01:30 +05:30 (IST) is 2026-12-09 20:00 UTC -> UTC day 2026-12-09
    expect(normalizeQueueDate('2026-12-10T01:30:00+05:30').toISOString()).toBe(
      '2026-12-09T00:00:00.000Z'
    );

    // 2026-12-09 22:30 -05:00 (EST) is 2026-12-10 03:30 UTC -> UTC day 2026-12-10
    expect(normalizeQueueDate('2026-12-09T22:30:00-05:00').toISOString()).toBe(
      '2026-12-10T00:00:00.000Z'
    );
  });

  it('rejects invalid calendar dates and malformed strings', () => {
    expect(() => normalizeQueueDate('2026-02-30')).toThrow('Invalid queue date');
    expect(() => normalizeQueueDate('not-a-date')).toThrow('Invalid date format');
  });
});
