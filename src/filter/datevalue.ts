import type { DateValue } from "./parser";
import { todayStr, addDays, msToDate } from "../dates";
import { weekdayIndex, nextWeekdayDate } from "../localized-dates";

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
      const today = todayStr();
      if (value.name === "today") return { type: "single", date: today };
      if (value.name === "tomorrow") return { type: "single", date: addDays(today, 1) };
      if (value.name === "yesterday") return { type: "single", date: addDays(today, -1) };
      // Weekday: next occurrence including today
      const dayIndex = weekdayIndex(value.name);
      if (dayIndex >= 0) {
        return { type: "single", date: nextWeekdayDate(dayIndex, true) };
      }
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
      return resolvePeriod(value.name);
  }
}

function resolvePeriod(name: string): ResolvedDate | null {
  const now = new Date();
  const lower = name.toLowerCase();

  if (lower.startsWith("this ") || lower.startsWith("last ") || lower.startsWith("next ")) {
    const [prefix, unit] = lower.split(" ");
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

    if (unit === "quarter") {
      const currentQuarter = Math.floor(now.getMonth() / 3);
      const targetQuarter = currentQuarter + offset;
      const year = now.getFullYear();
      const startMonth = targetQuarter * 3;
      const start = new Date(year, startMonth, 1);
      const end = new Date(year, startMonth + 3, 0);
      return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
    }
  }

  // Explicit periods: YYYY-MM (a whole month) and YYYY-Www (an ISO week,
  // Monday to Sunday). Both parse as `{ kind: "period" }` in the parser.
  const month = lower.match(/^(\d{4})-(\d{2})$/);
  if (month) {
    const year = Number(month[1]);
    const m = Number(month[2]);
    if (m < 1 || m > 12) return null;
    const start = new Date(year, m - 1, 1);
    const end = new Date(year, m, 0);
    return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
  }

  const week = lower.match(/^(\d{4})-w(\d{2})$/);
  if (week) {
    const start = isoWeekStart(Number(week[1]), Number(week[2]));
    if (!start) return null;
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
  }

  return null;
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
