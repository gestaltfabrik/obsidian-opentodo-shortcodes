import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { formatDueLabel, memoByKey } from "../src/duelabel";

// Freeze "today" at Sunday 2026-12-27, 12:00 local. The Obsidian stub
// reports the "en" locale, so the labels below are the English ones.
beforeAll(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 27, 12, 0, 0) });
});

afterAll(() => {
  vi.useRealTimers();
});

describe("formatDueLabel", () => {
  it("names today, tomorrow and yesterday", () => {
    expect(formatDueLabel("2026-12-27")).toBe("today");
    expect(formatDueLabel("2026-12-28")).toBe("tomorrow");
    expect(formatDueLabel("2026-12-26")).toBe("yesterday");
  });

  it("names the weekday of the coming week", () => {
    expect(formatDueLabel("2026-12-29")).toBe("Tuesday");
    // six days ahead is still a weekday name, seven is not
    expect(formatDueLabel("2027-01-02")).toBe("Saturday");
  });

  it("falls back to a short day-month beyond a week, past or future", () => {
    expect(formatDueLabel("2027-01-03")).toBe("Jan 3");
    expect(formatDueLabel("2026-12-20")).toBe("Dec 20");
  });
});

describe("memoByKey", () => {
  it("builds once per key and hands back the same value", () => {
    let built = 0;
    const format = memoByKey((key) => {
      built++;
      return { key };
    });
    const en = format("en");
    expect(format("en")).toBe(en);
    expect(built).toBe(1);
    expect(format("fr")).not.toBe(en);
    expect(built).toBe(2);
  });

  it("keeps one entry per key, not one for all of them", () => {
    let built = 0;
    const format = memoByKey((key) => {
      built++;
      return key.toUpperCase();
    });
    expect(format("a")).toBe("A");
    expect(format("b")).toBe("B");
    expect(format("a")).toBe("A");
    expect(built).toBe(2);
  });
});
