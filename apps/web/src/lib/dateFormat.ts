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
