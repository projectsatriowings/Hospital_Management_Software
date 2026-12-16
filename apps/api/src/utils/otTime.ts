/**
 * Parses an ISO-like date/time string into a UTC Date.
 * Naive strings without a timezone offset (e.g. from <input type="datetime-local">)
 * are interpreted as Asia/Kolkata (IST, UTC+05:30) — single conversion only.
 */
export function parseIstToUtcDate(input: string): Date {
  const trimmed = String(input || '').trim();
  if (!trimmed) return new Date(NaN);
  const hasExplicitOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  if (hasExplicitOffset) {
    return new Date(trimmed);
  }
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed}:00+05:30`
    : `${trimmed}+05:30`;
  return new Date(normalized);
}

/**
 * Formats a UTC Date range in Asia/Kolkata (IST) for conflict messages and logs.
 */
export function formatIstTimeRange(start: Date, end: Date): string {
  const fmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${fmt.format(start)} – ${new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(end)} IST`;
}
