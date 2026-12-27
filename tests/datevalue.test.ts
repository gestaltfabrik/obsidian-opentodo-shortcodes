import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { resolveDateValue } from "../src/filter/datevalue";
import { nextWeekdayDate, weekdayIndex } from "../src/localized-dates";

// Freeze "today" at Saturday 2026-12-05, 12:00 local - fake timers mock
// both Date.now() and new Date(), which the source code uses.
beforeAll(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 5, 12, 0, 0) });
});

afterAll(() => {
  vi.useRealTimers();
});

describe("resolveDateValue", () => {
  it("resolves today, tomorrow and yesterday", () => {
    expect(resolveDateValue({ kind: "relative", name: "today" })).toEqual({
      type: "single",
      date: "2026-12-05",
    });
    expect(resolveDateValue({ kind: "relative", name: "tomorrow" })).toEqual({
      type: "single",
      date: "2026-12-06",
    });
    expect(resolveDateValue({ kind: "relative", name: "yesterday" })).toEqual({
      type: "single",
      date: "2026-12-04",
    });
  });

  it("a weekday is its next occurrence, today included", () => {
    // Today is a Saturday: "saturday" is today here (the quick add reads the
    // same word as next week, see tests/quickadd.test.ts).
    expect(resolveDateValue({ kind: "relative", name: "saturday" })).toEqual({
      type: "single",
      date: "2026-12-05",
    });
    expect(resolveDateValue({ kind: "relative", name: "friday" })).toEqual({
      type: "single",
      date: "2026-12-11",
    });
    expect(resolveDateValue({ kind: "relative", name: "sunday" })).toEqual({
      type: "single",
      date: "2026-12-06",
    });
  });

  it("returns null for a relative value it does not know", () => {
    expect(resolveDateValue({ kind: "relative", name: "someday" })).toBeNull();
  });

  it("keeps an absolute date as is", () => {
    expect(resolveDateValue({ kind: "absolute", date: "2026-12-24" })).toEqual({
      type: "single",
      date: "2026-12-24",
    });
  });

  it("resolves offsets in both directions", () => {
    expect(resolveDateValue({ kind: "offset", days: 3, direction: "future" })).toEqual({
      type: "single",
      date: "2026-12-08",
    });
    expect(resolveDateValue({ kind: "offset", days: 7, direction: "past" })).toEqual({
      type: "single",
      date: "2026-11-28",
    });
  });

  it("resolves this/last/next week, month and quarter to ranges", () => {
    expect(resolveDateValue({ kind: "period", name: "this week" })).toEqual({
      type: "range",
      start: "2026-11-30",
      end: "2026-12-06",
    });
    expect(resolveDateValue({ kind: "period", name: "next week" })).toEqual({
      type: "range",
      start: "2026-12-07",
      end: "2026-12-13",
    });
    expect(resolveDateValue({ kind: "period", name: "last week" })).toEqual({
      type: "range",
      start: "2026-11-23",
      end: "2026-11-29",
    });
    expect(resolveDateValue({ kind: "period", name: "this month" })).toEqual({
      type: "range",
      start: "2026-12-01",
      end: "2026-12-31",
    });
    expect(resolveDateValue({ kind: "period", name: "last month" })).toEqual({
      type: "range",
      start: "2026-11-01",
      end: "2026-11-30",
    });
    expect(resolveDateValue({ kind: "period", name: "next quarter" })).toEqual({
      type: "range",
      start: "2027-01-01",
      end: "2027-03-31",
    });
    expect(resolveDateValue({ kind: "period", name: "this quarter" })).toEqual({
      type: "range",
      start: "2026-10-01",
      end: "2026-12-31",
    });
  });

  it("resolves an explicit month YYYY-MM", () => {
    expect(resolveDateValue({ kind: "period", name: "2026-02" })).toEqual({
      type: "range",
      start: "2026-02-01",
      end: "2026-02-28",
    });
    expect(resolveDateValue({ kind: "period", name: "2026-13" })).toBeNull();
    expect(resolveDateValue({ kind: "period", name: "2026-00" })).toBeNull();
  });

  it("resolves an explicit ISO week YYYY-Www", () => {
    // 2026-12-05 (a Saturday) is in ISO week 49, Monday 30 November to
    // Sunday 6 December: the same range as "this week".
    expect(resolveDateValue({ kind: "period", name: "2026-W49" })).toEqual({
      type: "range",
      start: "2026-11-30",
      end: "2026-12-06",
    });
    // 2026 starts on a Thursday: it has a week 53.
    expect(resolveDateValue({ kind: "period", name: "2026-W53" })).toEqual({
      type: "range",
      start: "2026-12-28",
      end: "2027-01-03",
    });
    // 2025 starts on a Wednesday: week 53 does not exist there.
    expect(resolveDateValue({ kind: "period", name: "2025-W53" })).toBeNull();
    expect(resolveDateValue({ kind: "period", name: "2026-W54" })).toBeNull();
  });

  it("reads the ISO week in a timezone with a daylight saving change", () => {
    // Sydney: the change of April falls between 1 January and the Monday of
    // 2021-W14, so counting calendar days is the only way to get 14 (a
    // difference of instants made it 15, and the week did not resolve at all).
    const savedTz = process.env.TZ;
    process.env.TZ = "Australia/Sydney";
    try {
      expect(resolveDateValue({ kind: "period", name: "2021-W14" })).toEqual({
        type: "range",
        start: "2021-04-05",
        end: "2021-04-11",
      });
      expect(resolveDateValue({ kind: "period", name: "2021-W15" })).toEqual({
        type: "range",
        start: "2021-04-12",
        end: "2021-04-18",
      });
    } finally {
      process.env.TZ = savedTz;
    }
  });

  it("returns null for a period it does not know", () => {
    expect(resolveDateValue({ kind: "period", name: "someday" })).toBeNull();
  });
});

describe("weekday helpers", () => {
  it("weekdayIndex reads English and French names, -1 otherwise", () => {
    expect(weekdayIndex("friday")).toBe(5);
    expect(weekdayIndex("FRIDAY")).toBe(5);
    expect(weekdayIndex("vendredi")).toBe(5);
    expect(weekdayIndex("sunday")).toBe(0);
    expect(weekdayIndex("dimanche")).toBe(0);
    expect(weekdayIndex("someday")).toBe(-1);
  });

  it("nextWeekdayDate excludes today unless asked to include it", () => {
    // Today is Saturday 2026-12-05.
    expect(nextWeekdayDate(6, false)).toBe("2026-12-12");
    expect(nextWeekdayDate(6, true)).toBe("2026-12-05");
    expect(nextWeekdayDate(5, false)).toBe("2026-12-11");
    expect(nextWeekdayDate(5, true)).toBe("2026-12-11");
    expect(nextWeekdayDate(0, true)).toBe("2026-12-06");
    expect(nextWeekdayDate(0, false)).toBe("2026-12-06");
  });
});
