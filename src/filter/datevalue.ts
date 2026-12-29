import type { DateValue } from "./parser";
import type { PeriodPrefix, PeriodUnit } from "../localized-dates";
import { todayStr, addDays, msToDate } from "../dates";
import { weekdayIndex, nextWeekdayDate, dayWordOffset } from "../localized-dates";

/**
 * Resolution of the right-hand side of a filter comparison ("today",
 * "friday", "dans 3 jours", "this week", "2026-12"…) to actual dates.
 *
 * Single home for that resolution: the evaluator compares against it, and
 * the block's "defaults" (what a new task created from the block inherits)
 * reads the very same values. Kept free of Obsidian imports so it can be
 * unit-tested directly.
 */

export type ResolvedDate =
  | { type: "single"; date: string }
  | { type: "range"; start: string; end: string };

export function resolveDateValue(value: DateValue): ResolvedDate | null {
  switch (value.kind) {
    case "relative": {
      // A day word ("today", "demain", "day after tomorrow") takes its offset
      // from the shared DAY_WORDS table; a weekday is its next occurrence,
      // today included.
      const offset = dayWordOffset(value.name);
      if (offset !== null) return { type: "single", date: addDays(todayStr(), offset) };
      const dayIndex = weekdayIndex(value.name);
      if (dayIndex >= 0) return { type: "single", date: nextWeekdayDate(dayIndex, true) };
      return null;
    }

    case "absolute":
      return { type: "single", date: value.date };

    case "offset": {
      const today = todayStr();
      const days = value.direction === "past" ? -value.days : value.days;
      return { type: "single", date: addDays(today, days) };
    }

    case "period":
      return resolvePeriod(value.prefix, value.unit);

    case "month":
      return resolveMonth(value.year, value.month);

    case "week":
      return resolveWeek(value.year, value.week);
  }
}

function resolvePeriod(prefix: PeriodPrefix, unit: PeriodUnit): ResolvedDate {
  const now = new Date();
  const offset = prefix === "last" ? -1 : prefix === "next" ? 1 : 0;

  if (unit === "week") {
    const day = now.getDay();
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((day + 6) % 7) + offset * 7);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return { type: "range", start: msToDate(monday.getTime()), end: msToDate(sunday.getTime()) };
  }

  if (unit === "month") {
    const year = now.getFullYear();
    const month = now.getMonth() + offset;
    const start = new Date(year, month, 1);
    const end = new Date(year, month + 1, 0);
    return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
  }

  // Quarters are numbered 1 to 4 here; the sum can leave that range (next
  // quarter of Q4, last quarter of Q1): Date() rolls the month over into the
  // neighbouring year.
  const quarter = Math.floor(now.getMonth() / 3) + 1 + offset;
  return resolveQuarter(now.getFullYear(), quarter);
}

/** The date range of a quarter (1 to 4) of a year, from its first to its last day. */
function resolveQuarter(year: number, quarter: number): ResolvedDate {
  const startMonth = (quarter - 1) * 3;
  const start = new Date(year, startMonth, 1);
  const end = new Date(year, startMonth + 3, 0);
  return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
}

/** A stored sector period, read once: "2026-W44", "2026-11" or "2026-Q4". */
interface StoredSector {
  unit: PeriodUnit;
  year: number;
  /** Week, month (1 to 12) or quarter (1 to 4), by unit. */
  value: number;
}

/**
 * Reads the three stored forms a `sector:` value may take, or null when the
 * string names none. The one parse both the range (`resolveSector`) and the
 * unit comparison (`sectorUnit`) read (R23): three regexes served one caller
 * each, so adding a form meant three coordinated edits.
 */
function parseStoredSector(period: string): StoredSector | null {
  const upper = period.trim().toUpperCase();
  let m = upper.match(/^(\d{4})-W(\d{2})$/);
  if (m) return { unit: "week", year: Number(m[1]), value: Number(m[2]) };
  m = upper.match(/^(\d{4})-(\d{2})$/);
  if (m) return { unit: "month", year: Number(m[1]), value: Number(m[2]) };
  m = upper.match(/^(\d{4})-Q([1-4])$/);
  if (m) return { unit: "quarter", year: Number(m[1]), value: Number(m[2]) };
  return null;
}

/**
 * Date range a stored time sector covers: "2026-W44" (ISO week), "2026-11"
 * (month) or "2026-Q4" (quarter), or null when the string names none.
 */
export function resolveSector(period: string): ResolvedDate | null {
  const sector = parseStoredSector(period);
  if (!sector) return null;
  switch (sector.unit) {
    case "week":
      return resolveWeek(sector.year, sector.value);
    case "month":
      return resolveMonth(sector.year, sector.value);
    case "quarter":
      return resolveQuarter(sector.year, sector.value);
  }
}

/** The kind of period a stored sector names, or null. */
function sectorUnit(period: string): PeriodUnit | null {
  return parseStoredSector(period)?.unit ?? null;
}

/**
 * The stored form the sectors use for a relative period: this/next week is
 * its ISO week ("2026-W44"), a month "2026-11", a quarter "2026-Q4". The
 * app resolves those on each device from today's date, so `sector: this week`
 * follows the weeks without editing the filter.
 */
export function sectorPeriodFor(prefix: PeriodPrefix, unit: PeriodUnit): string | null {
  const range = resolvePeriod(prefix, unit);
  if (range.type !== "range") return null;
  const start = new Date(`${range.start}T00:00:00`);
  if (unit === "week") {
    const info = isoWeekInfo(start);
    return `${info.year}-W${String(info.week).padStart(2, "0")}`;
  }
  if (unit === "month") {
    return `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}`;
  }
  return `${start.getFullYear()}-Q${Math.floor(start.getMonth() / 3) + 1}`;
}

/**
 * True when the sector's period ended before today's period of the same kind
 * (the "carried over" tasks of the app): last week's tasks on this week.
 */
export function sectorIsCarried(period: string): boolean {
  const range = resolveSector(period);
  if (!range || range.type !== "range") return false;
  const unit = sectorUnit(period);
  if (!unit) return false;
  const current = resolvePeriod("this", unit);
  if (current.type !== "range") return false;
  return range.end < current.start;
}

/** An explicit month YYYY-MM, or null when the month does not exist. */
function resolveMonth(year: number, month: number): ResolvedDate | null {
  if (month < 1 || month > 12) return null;
  const start = new Date(year, month - 1, 1);
  const end = new Date(year, month, 0);
  return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
}

/**
 * Whether YYYY-Www names a real ISO week: 1 to 52, or 53 in a long year. The
 * filter parser refuses the others at parse time, like an impossible date
 * (B93), instead of accepting them and matching nothing in silence.
 */
export function isValidIsoWeek(year: number, week: number): boolean {
  return isoWeekStart(year, week) !== null;
}

/** An explicit ISO week YYYY-Www (Monday to Sunday), or null when it does not exist. */
function resolveWeek(year: number, week: number): ResolvedDate | null {
  const start = isoWeekStart(year, week);
  if (!start) return null;
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
}

/**
 * Monday of ISO week `week` of `year`, or null when that week does not exist
 * (1 to 52, or 53 in a long year). ISO 8601: week 1 is the one holding the
 * year's first Thursday, so it can start in December of the year before.
 */
function isoWeekStart(year: number, week: number): Date | null {
  if (week < 1 || week > 53) return null;
  const jan4 = new Date(year, 0, 4);
  const jan4Day = jan4.getDay() === 0 ? 7 : jan4.getDay();
  const monday = new Date(year, 0, 4 - (jan4Day - 1) + (week - 1) * 7);
  // Week 53 of a short year rolls into the next year's week 1: the week
  // number read back is the check.
  const info = isoWeekInfo(monday);
  if (info.year !== year || info.week !== week) return null;
  return monday;
}

/** ISO week number and week-year of a date (the Thursday decides both). */
function isoWeekInfo(date: Date): { year: number; week: number } {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay() === 0 ? 7 : d.getDay();
  d.setDate(d.getDate() + 4 - day);
  const year = d.getFullYear();
  // Calendar days, not a difference of instants: when a daylight saving
  // change falls between the two dates, two local midnights are not a
  // multiple of 86 400 000 ms apart, and the week read back was off by one
  // (a whole half of the year, in Sydney).
  const dayOfYear = Math.round(
    (Date.UTC(year, d.getMonth(), d.getDate()) - Date.UTC(year, 0, 1)) / 86400000,
  ) + 1;
  const week = Math.ceil(dayOfYear / 7);
  return { year, week };
}
