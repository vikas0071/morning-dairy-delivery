const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // UTC+5:30

export interface ISTDateTimeParts {
  dateStr: string; // YYYY-MM-DD
  timeStr: string; // HH:mm
  fullIsoIst: string; // YYYY-MM-DDTHH:mm:ss+05:30
  minutesSinceMidnight: number;
  dayOfWeek: number; // 0 (Sun) - 6 (Sat)
  utcDate: Date;
}

/**
 * Converts a Date (default: now) into Asia/Kolkata (IST) calendar & clock parts,
 * completely independent of the host or device timezone.
 */
export function getISTParts(now: Date = new Date()): ISTDateTimeParts {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  const hours = String(shifted.getUTCHours()).padStart(2, '0');
  const minutes = String(shifted.getUTCMinutes()).padStart(2, '0');
  const seconds = String(shifted.getUTCSeconds()).padStart(2, '0');

  const dateStr = `${year}-${month}-${day}`;
  const timeStr = `${hours}:${minutes}`;
  return {
    dateStr,
    timeStr,
    fullIsoIst: `${dateStr}T${timeStr}:${seconds}+05:30`,
    minutesSinceMidnight: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
    dayOfWeek: shifted.getUTCDay(),
    utcDate: now,
  };
}

/**
 * Parses "HH:mm" into minutes since midnight.
 */
export function parseHHMM(hhmm: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) {
    throw new Error(`Invalid HH:mm time format: ${hhmm}`);
  }
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) {
    throw new Error(`Out-of-range HH:mm time: ${hhmm}`);
  }
  return h * 60 + m;
}

/**
 * Adds signed days to a YYYY-MM-DD calendar date string in IST-safe UTC calendar math.
 */
export function addDaysToDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Returns day of week (0 = Sunday .. 6 = Saturday) for a YYYY-MM-DD string.
 */
export function getDayOfWeek(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * Signed day difference (dateB - dateA) in whole calendar days.
 */
export function diffDays(dateA: string, dateB: string): number {
  const [y1, m1, d1] = dateA.split('-').map(Number);
  const [y2, m2, d2] = dateB.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / (24 * 60 * 60 * 1000));
}

/**
 * Determines whether tomorrow's orders are locked right now in IST,
 * and returns the earliest effective date for consumer changes.
 */
export function getCutoffInfo(cutoffHHMM: string, now: Date = new Date()) {
  const ist = getISTParts(now);
  const cutoffMinutes = parseHHMM(cutoffHHMM);
  const isTomorrowLocked = ist.minutesSinceMidnight >= cutoffMinutes;
  const todayStr = ist.dateStr;
  const tomorrowStr = addDaysToDateStr(todayStr, 1);
  const dayAfterTomorrowStr = addDaysToDateStr(todayStr, 2);

  return {
    nowIst: ist.fullIsoIst,
    todayStr,
    tomorrowStr,
    dayAfterTomorrowStr,
    cutoffTime: cutoffHHMM,
    isTomorrowLocked,
    earliestEditableDate: isTomorrowLocked ? dayAfterTomorrowStr : tomorrowStr,
    minutesUntilCutoff: isTomorrowLocked ? 0 : cutoffMinutes - ist.minutesSinceMidnight,
  };
}

/**
 * Determines whether the rider lockout (default 07:00 IST) is currently active for today.
 */
export function getLockoutInfo(lockoutHHMM: string, now: Date = new Date()) {
  const ist = getISTParts(now);
  const lockoutMinutes = parseHHMM(lockoutHHMM);
  const isLockedOut = ist.minutesSinceMidnight >= lockoutMinutes;
  return {
    nowIst: ist.fullIsoIst,
    todayStr: ist.dateStr,
    lockoutTime: lockoutHHMM,
    isLockedOut,
    minutesUntilLockout: isLockedOut ? 0 : lockoutMinutes - ist.minutesSinceMidnight,
    minutesPastLockout: isLockedOut ? ist.minutesSinceMidnight - lockoutMinutes : 0,
  };
}
