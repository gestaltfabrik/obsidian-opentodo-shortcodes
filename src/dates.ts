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
