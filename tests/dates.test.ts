import { describe, it, expect } from "vitest";
import { addDays, localDateStr, dueEquals, isValidDateStr } from "../src/dates";
import type { DueDate } from "../src/types";

describe("dates helpers (local timezone)", () => {
  it("localDateStr formats with zero-padding", () => {
    expect(localDateStr(new Date(2026, 0, 5))).toBe("2026-01-05");
    expect(localDateStr(new Date(2026, 10, 25))).toBe("2026-11-25");
  });

  it("localDateStr reads the LOCAL day, not the UTC one", () => {
    // The rule todayStr() depends on: built from a moment where local and UTC
    // dates differ, whatever the machine's timezone is. 23:30 local on day D.
    const d = new Date(2026, 11, 5, 23, 30);
    expect(localDateStr(d)).toBe("2026-12-05");
    // In UTC this instant is already 2026-12-06 (for UTC+ zones) — if
    // localDateStr had used toISOString() it would return the wrong day.
  });

  it("addDays crosses month and year boundaries", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
  });

  it("addDays handles leap year", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
  });

  it("addDays(0) is identity", () => {
    expect(addDays("2026-12-05", 0)).toBe("2026-12-05");
  });

  it("roundtrip: addDays then subtract returns original", () => {
    const base = "2026-06-15";
    expect(addDays(addDays(base, 40), -40)).toBe(base);
  });
});

describe("dueEquals", () => {
  it("compares the day and the time", () => {
    expect(dueEquals({ date: "2026-12-05" }, { date: "2026-12-05" })).toBe(true);
    expect(dueEquals({ date: "2026-12-05", time: "09:00" }, { date: "2026-12-05", time: "09:00" })).toBe(true);
    expect(dueEquals({ date: "2026-12-05", time: "09:00" }, { date: "2026-12-05" })).toBe(false);
    expect(dueEquals({ date: "2026-12-05", time: "09:00" }, { date: "2026-12-05", time: "10:00" })).toBe(false);
    expect(dueEquals({ date: "2026-12-05" }, { date: "2026-12-06" })).toBe(false);
  });

  it("treats an absent time and an explicit null alike", () => {
    // The API documents `time?` (never null), but a cache written by an older
    // version or a drifted payload can carry an explicit null: dueEquals reads
    // it with `?? null`, so both shapes compare equal. The cast stands for
    // that payload, which the type deliberately does not admit.
    const explicitNull = { date: "2026-12-05", time: null } as unknown as DueDate;
    expect(dueEquals({ date: "2026-12-05" }, explicitNull)).toBe(true);
  });

  it("only two missing due dates are equal", () => {
    expect(dueEquals(null, null)).toBe(true);
    expect(dueEquals(undefined, null)).toBe(true);
    expect(dueEquals(null, { date: "2026-12-05" })).toBe(false);
    expect(dueEquals({ date: "2026-12-05" }, null)).toBe(false);
  });
});

describe("isValidDateStr", () => {
  it("accepts a day that exists", () => {
    expect(isValidDateStr("2026-12-05")).toBe(true);
    expect(isValidDateStr("2024-02-29")).toBe(true); // leap year
    expect(isValidDateStr("2026-01-31")).toBe(true);
  });

  it("refuses a day the calendar does not have", () => {
    // Typed as it came, 31/02/2026 became 2026-02-31: compared as a string,
    // it sorted before March and equalled nothing.
    expect(isValidDateStr("2026-02-31")).toBe(false);
    expect(isValidDateStr("2026-02-29")).toBe(false);
    expect(isValidDateStr("2026-04-31")).toBe(false);
    expect(isValidDateStr("2026-13-01")).toBe(false);
    expect(isValidDateStr("2026-00-10")).toBe(false);
    expect(isValidDateStr("2026-12-00")).toBe(false);
  });

  it("refuses anything that is not a full date", () => {
    expect(isValidDateStr("2026-12")).toBe(false);
    expect(isValidDateStr("2026-12-5")).toBe(false);
    expect(isValidDateStr("31/02/2026")).toBe(false);
    expect(isValidDateStr("today")).toBe(false);
  });
});
