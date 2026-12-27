/**
 * Local-date helpers.
 *
 * The whole plugin deals with calendar dates (YYYY-MM-DD) as seen by the
 * user, not UTC instants. Every "today" computation must therefore use the
 * local timezone: `new Date().toISOString()` yields a UTC date and shifts
 * "today" for any user outside UTC (e.g. UTC+2 in the evening).
 */

import type { DueDate } from "./types";

export function localDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Local calendar date of an epoch timestamp in milliseconds. */
export function msToDate(ms: number): string {
  return localDateStr(new Date(ms));
}

/** Today's date in the user's local timezone (YYYY-MM-DD). */
export function todayStr(): string {
  return localDateStr(new Date());
}

/** Date n days from `dateStr` (local calendar arithmetic). */
export function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + n);
  return localDateStr(d);
}

/**
 * Whether `YYYY-MM-DD` names a real calendar day. Typed dates used to be taken
 * as they came: `31/02/2026` became `2026-02-31`, which compares as a string
 * (so `due < 31/02/2026` matched everything before March) and equals nothing.
 */
export function isValidDateStr(dateStr: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  // What the calendar gives back: 31 February comes out as 3 March.
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * Same due date: same day and same time (an absent time is an all-day date,
 * the same as an explicit null). Used by the "did the user change this
 * field?" checks: a PATCH is only sent when the answer is false.
 */
export function dueEquals(
  a: DueDate | null | undefined,
  b: DueDate | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  return a.date === b.date && (a.time ?? null) === (b.time ?? null);
}
