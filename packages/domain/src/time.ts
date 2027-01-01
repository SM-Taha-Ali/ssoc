import { DomainError } from './errors.js';

export function assertValidZone(zone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    throw new DomainError('INVALID_INPUT', `Invalid IANA timezone: ${zone}`);
  }
}

export function parseIsoUtc(dt: string, label = 'timestamp'): Date {
  const d = new Date(dt);
  if (Number.isNaN(d.getTime())) {
    throw new DomainError('INVALID_INPUT', `Invalid ISO date-time for ${label}: ${dt}`);
  }
  return d;
}

export function assertStartBeforeEnd(startIso: string, endIso: string): { start: Date; end: Date } {
  const start = parseIsoUtc(startIso, 'start');
  const end = parseIsoUtc(endIso, 'end');
  if (start.getTime() >= end.getTime()) {
    throw new DomainError('INVALID_INPUT', 'start must be strictly before end');
  }
  return { start, end };
}

export function formatDateInZone(date: Date, zone: string): string {
  assertValidZone(zone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '0000';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function formatTimeInZone(date: Date, zone: string): string {
  assertValidZone(zone);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(date);
}

/**
 * Compute day-of-week (0=Sun..6=Sat) in a given IANA zone for a UTC Date.
 */
export function dayOfWeekInZone(date: Date, zone: string): number {
  const short = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' }).format(date);
  const map: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return map[short] ?? 0;
}

/**
 * Add business days (Mon-Fri by default, excluding optional holiday dates YYYY-MM-DD)
 * starting from an anchor UTC date, evaluated in the given IANA zone.
 */
export function addBusinessDays(
  anchor: Date,
  businessDays: number,
  zone: string,
  holidays: ReadonlySet<string> = new Set(),
  weekendDays: ReadonlySet<number> = new Set([0, 6])
): Date {
  assertValidZone(zone);
  const cursor = new Date(anchor.getTime());
  let remaining = Math.abs(businessDays);
  const step = businessDays >= 0 ? 1 : -1;
  while (remaining > 0) {
    cursor.setUTCDate(cursor.getUTCDate() + step);
    const localDate = formatDateInZone(cursor, zone);
    const dow = dayOfWeekInZone(cursor, zone);
    if (!weekendDays.has(dow) && !holidays.has(localDate)) {
      remaining -= 1;
    }
  }
  return cursor;
}

/**
 * Computes direct outreach cadence offsets anchored to the first confirmed send.
 * D1 verified send -> D4 useful observation -> D8 proof -> D15 polite close -> D16 dormant.
 * Skips weekends/holidays/leave dates so attempts do not bunch after breaks.
 */
export function computeCadenceSchedule(params: {
  firstConfirmedSendAt: Date;
  zone: string;
  holidays?: ReadonlySet<string>;
  leaveDates?: ReadonlySet<string>;
}): Array<{ step: 'd4' | 'd8' | 'd15' | 'd16_dormant'; dueAt: Date; localDate: string }> {
  const excluded = new Set([...(params.holidays ?? []), ...(params.leaveDates ?? [])]);
  const offsets: Array<{ step: 'd4' | 'd8' | 'd15' | 'd16_dormant'; days: number }> = [
    { step: 'd4', days: 3 },
    { step: 'd8', days: 7 },
    { step: 'd15', days: 14 },
    { step: 'd16_dormant', days: 15 }
  ];
  return offsets.map(({ step, days }) => {
    const dueAt = addBusinessDays(params.firstConfirmedSendAt, days, params.zone, excluded);
    return { step, dueAt, localDate: formatDateInZone(dueAt, params.zone) };
  });
}

/**
 * Returns the UTC timestamp for a local HH:MM wall-clock time on YYYY-MM-DD in an IANA zone.
 * Handles DST cleanly via offset probing.
 */
export function localDateTimeToUtc(localDate: string, hhmm: string, zone: string): Date {
  assertValidZone(zone);
  const [y, m, d] = localDate.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const guessUtc = new Date(Date.UTC(y, m - 1, d, hh, mm, 0));
  const localParts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(guessUtc);
  const val = (t: string) => Number(localParts.find((p) => p.type === t)?.value ?? '0');
  const rawHour = val('hour') === 24 ? 0 : val('hour');
  const asUtc = Date.UTC(val('year'), val('month') - 1, val('day'), rawHour, val('minute'), val('second'));
  const offsetMs = asUtc - guessUtc.getTime();
  return new Date(guessUtc.getTime() - offsetMs);
}

export function isBeforeDeadline(now: Date, localDate: string, hhmm: string, zone: string): boolean {
  return now.getTime() < localDateTimeToUtc(localDate, hhmm, zone).getTime();
}
