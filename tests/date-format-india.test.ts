import { describe, it, expect } from 'vitest';
import { formatDateIN, formatTimeIN, formatDateTimeIN } from '../apps/web/src/lib/dateFormat';

describe('India Date & Time Formatting Utility (dd/MM/yyyy, hh:mm AM/PM IST)', () => {
  it('formats dates as dd/MM/yyyy with zero-padded day and month in Asia/Kolkata', () => {
    expect(formatDateIN('1990-01-01T00:00:00.000Z')).toBe('01/01/1990');
    expect(formatDateIN('2026-12-16T10:00:00.000Z')).toBe('16/12/2026');
    // Late UTC crosses midnight into next IST day (2026-12-16T20:00:00Z = 17/12/2026 01:30 AM IST)
    expect(formatDateIN('2026-12-16T20:00:00.000Z')).toBe('17/12/2026');
  });

  it('formats times as hh:mm AM/PM in Asia/Kolkata', () => {
    expect(formatTimeIN('2026-12-16T07:00:00.000Z')).toBe('12:30 PM');
    expect(formatTimeIN('2026-12-16T03:05:00.000Z')).toBe('08:35 AM');
  });

  it('formats full datetime as dd/MM/yyyy, hh:mm AM/PM IST and handles empty/invalid inputs', () => {
    expect(formatDateTimeIN('2026-12-16T07:00:00.000Z')).toBe('16/12/2026, 12:30 PM IST');
    expect(formatDateIN(null)).toBe('—');
    expect(formatDateIN('not-a-date', 'N/A')).toBe('N/A');
  });
});
