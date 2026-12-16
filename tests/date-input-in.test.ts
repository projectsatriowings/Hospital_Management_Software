import { describe, it, expect } from 'vitest';
import { isoToDdMmYyyy, parseDdMmYyyyToIso } from '../packages/ui/src/DateInput';
import { formatBloodGroup } from '@enterprise-hms/types';

describe('dd/MM/yyyy DateInput parsing & formatting', () => {
  it('converts ISO YYYY-MM-DD to dd/MM/yyyy display', () => {
    expect(isoToDdMmYyyy('2026-12-16')).toBe('16/12/2026');
    expect(isoToDdMmYyyy('2026-12-16T10:30:00.000Z')).toBe('16/12/2026');
    expect(isoToDdMmYyyy('')).toBe('');
    expect(isoToDdMmYyyy(null)).toBe('');
  });

  it('parses valid dd/MM/yyyy to ISO YYYY-MM-DD without month/day swap', () => {
    expect(parseDdMmYyyyToIso('16/12/2026')).toBe('2026-12-16');
    expect(parseDdMmYyyyToIso('01/02/2026')).toBe('2026-02-01');
    expect(parseDdMmYyyyToIso('29/02/2024')).toBe('2024-02-29'); // leap year
  });

  it('rejects impossible or malformed dates', () => {
    expect(parseDdMmYyyyToIso('31/02/2026')).toBeNull();
    expect(parseDdMmYyyyToIso('29/02/2026')).toBeNull(); // non-leap year
    expect(parseDdMmYyyyToIso('16/13/2026')).toBeNull(); // month 13
    expect(parseDdMmYyyyToIso('00/12/2026')).toBeNull();
    expect(parseDdMmYyyyToIso('12-16-2026')).toBeNull();
  });

  it('normalizes legacy enum blood group values to human labels', () => {
    expect(formatBloodGroup('B_POSITIVE')).toBe('B+');
    expect(formatBloodGroup('O_NEGATIVE')).toBe('O-');
    expect(formatBloodGroup('AB_POSITIVE')).toBe('AB+');
    expect(formatBloodGroup('A_NEGATIVE')).toBe('A-');
    expect(formatBloodGroup('B+')).toBe('B+');
    expect(formatBloodGroup(null, 'Unknown')).toBe('Unknown');
    expect(formatBloodGroup('UNKNOWN', 'Unspecified')).toBe('Unspecified');
  });
});
