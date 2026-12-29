import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { matchDatePhrase, matchPeriodWords, weekdayIndex } from "../src/localized-dates";

// Freeze "today" at Saturday 2026-12-05, 12:00 local.
beforeAll(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 5, 12, 0, 0) });
});

afterAll(() => {
  vi.useRealTimers();
});

describe("matchDatePhrase", () => {
  it("returns the offset from today and the length consumed (B81)", () => {
    // An offset, not a date: a filter's AST outlives the day it was parsed
    // on, so "dans 3 jours" has to follow today's date.
    expect(matchDatePhrase("dans 3 jours")).toEqual({ days: 3, length: 12 });
    expect(matchDatePhrase("in 3 days")).toEqual({ days: 3, length: 9 });
    expect(matchDatePhrase("day after tomorrow")).toEqual({ days: 2, length: 18 });
    expect(matchDatePhrase("2 days ago")).toEqual({ days: -2, length: 10 });
    expect(matchDatePhrase("ce soir")).toEqual({ days: 0, length: 7 });
    expect(matchDatePhrase("il y a 2 jours")).toEqual({ days: -2, length: 14 });
  });

  it("counts the leading whitespace it skips", () => {
    // The length used to be computed the other way round (trimmed - text), so
    // it came out shorter than the phrase: a caller advancing its position by
    // it would have re-read part of what it just consumed.
    expect(matchDatePhrase("  dans 3 jours")).toEqual({ days: 3, length: 14 });
    expect(matchDatePhrase(" in 3 days")).toEqual({ days: 3, length: 10 });
    // So that the caller can always advance by the returned length.
    const text = "   ce soir et plus";
    const hit = matchDatePhrase(text);
    expect(hit).not.toBeNull();
    expect(text.slice(0, hit!.length)).toBe("   ce soir");
    expect(text.slice(hit!.length + 1)).toBe("et plus");
  });

  it("returns null for a text that is not a phrase", () => {
    expect(matchDatePhrase("demain")).toBeNull();
    expect(matchDatePhrase("")).toBeNull();
  });
});

describe("matchPeriodWords", () => {
  it("returns the semantic pair and the length consumed", () => {
    expect(matchPeriodWords("this week")).toEqual({ prefix: "this", unit: "week", length: 9 });
    expect(matchPeriodWords("la semaine prochaine")).toEqual({
      prefix: "next",
      unit: "week",
      length: 20,
    });
  });

  it("counts the leading whitespace it skips", () => {
    expect(matchPeriodWords("  this week")).toEqual({ prefix: "this", unit: "week", length: 11 });
    expect(matchPeriodWords(" cette semaine")).toEqual({ prefix: "this", unit: "week", length: 14 });
  });

  it("returns null for a text that is not a period", () => {
    expect(matchPeriodWords("week")).toBeNull();
    expect(matchPeriodWords("cette")).toBeNull();
  });

  it("reads the masculine French forms (le mois dernier, le trimestre dernier) (B54)", () => {
    expect(matchPeriodWords("le mois dernier")).toEqual({ prefix: "last", unit: "month", length: 15 });
    expect(matchPeriodWords("le trimestre dernier")).toEqual({
      prefix: "last",
      unit: "quarter",
      length: 20,
    });
    expect(matchPeriodWords("le semaine dernier")).toEqual({ prefix: "last", unit: "week", length: 18 });
  });

  it("ignores the case of the French words (B55)", () => {
    // La regex est insensible a la casse : les comparaisons doivent l'etre aussi.
    expect(matchPeriodWords("Cette Semaine")).toEqual({ prefix: "this", unit: "week", length: 13 });
    expect(matchPeriodWords("la semaine Dernière")).toEqual({
      prefix: "last",
      unit: "week",
      length: 19,
    });
    expect(matchPeriodWords("Le Mois Prochain")).toEqual({
      prefix: "next",
      unit: "month",
      length: 16,
    });
  });
});

describe("weekdayIndex", () => {
  it("reads English and French names, -1 otherwise", () => {
    expect(weekdayIndex("friday")).toBe(5);
    expect(weekdayIndex("vendredi")).toBe(5);
    expect(weekdayIndex("someday")).toBe(-1);
  });
});
