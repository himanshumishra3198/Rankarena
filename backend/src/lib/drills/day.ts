/**
 * The drill day.
 *
 * A drill belongs to a calendar day in Asia/Kolkata, not to a 24-hour window
 * from whenever it was generated. UTC midnight is 5:30am in India — halfway
 * through the early-morning study slot — so cutting the day there would roll
 * a candidate's drill over while they were sitting it. The daily challenge
 * already cuts its day this way; this is the same rule, shared.
 *
 * Days are strings throughout: YYYY-MM-DD is the identity of a drill, it
 * sorts lexicographically, and it carries no timezone to misread at either
 * end. Anything needing arithmetic converts to a UTC-midnight Date, which is
 * safe because the string has already fixed which day is meant.
 */

export const DRILL_TIMEZONE = "Asia/Kolkata";

const DAY_MS = 86_400_000;

/** Today in IST, as YYYY-MM-DD. */
export function istDay(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: DRILL_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** A YYYY-MM-DD day as a Date at UTC midnight, for day arithmetic only. */
export function dayToDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

export function addDays(day: string, delta: number): string {
  return new Date(dayToDate(day).getTime() + delta * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to`; negative when `to` is the earlier one. */
export function daysBetween(from: string, to: string): number {
  return Math.round((dayToDate(to).getTime() - dayToDate(from).getTime()) / DAY_MS);
}

export function isValidDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}
