export const HOSPITAL_TIMEZONE = 'Asia/Kolkata';

function toValidDate(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Format a date as dd/MM/yyyy in Asia/Kolkata (IST). */
export function formatDateIN(value: Date | string | number | null | undefined, fallback = '—'): string {
  const d = toValidDate(value);
  if (!d) return fallback;
  return d.toLocaleDateString('en-GB', {
    timeZone: HOSPITAL_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/** Format a time in Asia/Kolkata (IST), e.g. 04:45 PM. */
export function formatTimeIN(value: Date | string | number | null | undefined, fallback = '—'): string {
  const d = toValidDate(value);
  if (!d) return fallback;
  return d
    .toLocaleTimeString('en-IN', {
      timeZone: HOSPITAL_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })
    .toUpperCase();
}

/** Format a date and time as dd/MM/yyyy, hh:mm AM/PM IST in Asia/Kolkata. */
export function formatDateTimeIN(value: Date | string | number | null | undefined, fallback = '—'): string {
  const d = toValidDate(value);
  if (!d) return fallback;
  return `${formatDateIN(d)}, ${formatTimeIN(d)} IST`;
}

/** Humanize raw enum/status codes (e.g. IN_CONSULTATION -> In Consultation). */
export function formatStatusLabel(status?: string | null, fallback = '—'): string {
  if (!status) return fallback;
  return String(status)
    .trim()
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Parse either YYYY-MM-DD (from <input type="date">) or DD/MM/YYYY (typed Indian date)
 * into canonical YYYY-MM-DD, returning null if invalid.
 */
export function parseDateInputIN(value: string | null | undefined): string | null {
  const raw = (value || '').trim();
  if (!raw) return null;
  let y: number;
  let m: number;
  let d: number;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const inMatch = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(raw);
  if (isoMatch) {
    y = Number(isoMatch[1]);
    m = Number(isoMatch[2]);
    d = Number(isoMatch[3]);
  } else if (inMatch) {
    d = Number(inMatch[1]);
    m = Number(inMatch[2]);
    y = Number(inMatch[3]);
  } else {
    return null;
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function maskPhoneIN(raw: string | null | undefined, fallback = '—'): string {
  const s = String(raw || '').trim();
  if (!s || s === '0000000000') return fallback;
  if (s.length <= 4) return s;
  return `${'*'.repeat(Math.max(4, s.length - 4))}${s.slice(-4)}`;
}
