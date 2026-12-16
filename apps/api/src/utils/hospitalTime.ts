/**
 * Doctor schedules are stored as wall-clock times ("09:00") in the hospital's own timezone.
 * These helpers turn such a time on a calendar date into the UTC instant stored in the
 * database, so a 09:00 OPD in India is 03:30Z, not 09:00Z (14:30 IST).
 */

export const DEFAULT_HOSPITAL_TIMEZONE = 'Asia/Kolkata';

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Offset of `timeZone` from UTC at `date`, in milliseconds (IST = +19800000). */
function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** "2026-12-10" + "09:30" in `timeZone` → UTC Date. */
export function zonedWallTimeToUtc(dateStr: string, hhmm: string, timeZone: string): Date {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_HOSPITAL_TIMEZONE;
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const wallAsUtc = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
  let result = wallAsUtc - timeZoneOffsetMs(new Date(wallAsUtc), tz);
  // Second pass corrects the offset across daylight-saving transitions
  const corrected = wallAsUtc - timeZoneOffsetMs(new Date(result), tz);
  if (corrected !== result) result = corrected;
  return new Date(result);
}

/** Today's calendar date ("YYYY-MM-DD") in `timeZone`. */
export function todayInTimeZone(timeZone: string, now: Date = new Date()): string {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_HOSPITAL_TIMEZONE;
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Format a Date/ISO value as dd/MM/yyyy in `Asia/Kolkata` (IST). */
export function formatDateIN(value: Date | string | number | null | undefined, fallback = '—'): string {
  if (value === null || value === undefined || value === '') return fallback;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return fallback;
  return d.toLocaleDateString('en-GB', {
    timeZone: DEFAULT_HOSPITAL_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/** Format a Date/ISO value as dd/MM/yyyy, hh:mm am/pm IST. */
export function formatDateTimeIN(value: Date | string | number | null | undefined, fallback = '—'): string {
  if (value === null || value === undefined || value === '') return fallback;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return fallback;
  const datePart = formatDateIN(d, fallback);
  const timePart = d.toLocaleTimeString('en-IN', {
    timeZone: DEFAULT_HOSPITAL_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  return `${datePart}, ${timePart} IST`;
}

const tzCache = new Map<string, { tz: string; expiresAt: number }>();
const TZ_CACHE_TTL_MS = 60_000;

export function invalidateHospitalTimeZoneCache() {
  tzCache.clear();
}

/**
 * Timezone of the hospital that owns `branchId` (or the caller's hospital).
 * Falls back to India Standard Time, the platform's default market.
 */
export async function resolveHospitalTimeZone(req: any, branchId?: string | null): Promise<string> {
  const cacheKey = `${req.tenantId || ''}:${branchId || req.hospitalId || 'default'}`;
  if (process.env.NODE_ENV !== 'test') {
    const cached = tzCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.tz;
    }
  }

  let resolved = DEFAULT_HOSPITAL_TIMEZONE;
  try {
    if (branchId) {
      const branch = await req.prismaTenant.branch.findFirst({
        where: { id: branchId },
        select: { hospital: { select: { timezone: true } } },
      });
      if (branch?.hospital?.timezone && branch.hospital.timezone !== 'UTC') {
        resolved = branch.hospital.timezone;
        if (process.env.NODE_ENV !== 'test') {
          tzCache.set(cacheKey, { tz: resolved, expiresAt: Date.now() + TZ_CACHE_TTL_MS });
        }
        return resolved;
      }
    }
    if (req.hospitalId) {
      const hospital = await req.prismaTenant.hospital.findFirst({
        where: { id: req.hospitalId },
        select: { timezone: true },
      });
      if (hospital?.timezone && hospital.timezone !== 'UTC') {
        resolved = hospital.timezone;
        if (process.env.NODE_ENV !== 'test') {
          tzCache.set(cacheKey, { tz: resolved, expiresAt: Date.now() + TZ_CACHE_TTL_MS });
        }
        return resolved;
      }
    }
  } catch {
    // fall through to the default
  }
  if (process.env.NODE_ENV !== 'test') {
    tzCache.set(cacheKey, { tz: resolved, expiresAt: Date.now() + TZ_CACHE_TTL_MS });
  }
  return resolved;
}
