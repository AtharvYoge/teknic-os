/**
 * Indian business dates.
 *
 * India Standard Time is UTC+05:30 all year (no daylight saving), so the business date of an
 * instant is its UTC time shifted by 5 h 30 min. This does not depend on the computer's time zone.
 * A business date is a calendar date string, YYYY-MM-DD, with no time zone.
 *
 * The Indian financial year runs 1 April → 31 March. 31 March 2027 is in FY 2026-27;
 * 1 April 2027 is in FY 2027-28. The label is "2026-27".
 */

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The calendar date in India at `instant`. 2027-03-31T18:30:00Z is 2027-04-01 in India. */
export function businessDateOf(instant: Date): string {
  if (Number.isNaN(instant.getTime())) throw new RangeError("Invalid Date");
  return new Date(instant.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** True for a real calendar date written as YYYY-MM-DD (2027-02-29 is false). */
export function isCalendarDate(value: string): boolean {
  const match = CALENDAR_DATE.exec(value);
  if (!match) return false;
  const [, y, m, d] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** "2026-27" for any date from 2026-04-01 to 2027-03-31. */
export function fiscalYearOf(businessDate: string): string {
  if (!isCalendarDate(businessDate)) throw new RangeError(`Not a calendar date: "${businessDate}"`);
  const year = Number(businessDate.slice(0, 4));
  const month = Number(businessDate.slice(5, 7));
  const start = month >= 4 ? year : year - 1;
  return `${String(start)}-${String((start + 1) % 100).padStart(2, "0")}`;
}
