import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { parseFilter } from "../src/filter/parser";
import { extractDefaults } from "../src/filter/defaults";
import { MockSyncEngine, makeProject } from "./helpers";

// Freeze "today" at Saturday 2026-12-05, 12:00 local — fake timers mock
// both Date.now() and new Date(), which the source code uses.
beforeAll(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 5, 12, 0, 0) });
});

afterAll(() => {
  vi.useRealTimers();
});

function defaultsOf(query: string, engine: MockSyncEngine) {
  return extractDefaults(parseFilter(query), engine);
}

describe("extractDefaults", () => {
  const engine = new MockSyncEngine();
  const work = makeProject({ name: "Work" });
  const personal = makeProject({ name: "Personal" });
  engine.projects.set(work.id, work);
  engine.projects.set(personal.id, personal);

  it("extracts nothing from a filter without project or due", () => {
    expect(defaultsOf("overdue", engine)).toEqual({ projectId: null, due: null });
    expect(defaultsOf("p1 & @urgent", engine)).toEqual({ projectId: null, due: null });
  });

  it("extracts the project from #Project", () => {
    expect(defaultsOf("#Work & p1", engine)).toEqual({
      projectId: work.id,
      due: null,
    });
  });

  it("extracts the project from ##Project (recursive)", () => {
    expect(defaultsOf("##Work", engine)).toEqual({
      projectId: work.id,
      due: null,
    });
  });

  it("takes the FIRST project in an OR (left wins)", () => {
    // #Work | #Personal → both are projects; walk() takes the first found
    const d = defaultsOf("#Work | #Personal", engine);
    expect(d.projectId).toBe(work.id);
  });

  it("keeps null for an unknown project name", () => {
    expect(defaultsOf("#Unknown", engine).projectId).toBeNull();
  });

  it("extracts due = today as a keyword", () => {
    expect(defaultsOf("today & #Work", engine)).toEqual({
      projectId: work.id,
      due: { date: "2026-12-05" },
    });
  });

  it("extracts due = tomorrow as a keyword", () => {
    expect(defaultsOf("tomorrow", engine).due).toEqual({ date: "2026-12-06" });
  });

  it("extracts due = today from a comparison", () => {
    expect(defaultsOf("due = today", engine).due).toEqual({ date: "2026-12-05" });
  });

  it("extracts due = friday (next occurrence)", () => {
    // Today is Saturday 2026-12-05 → next friday is 2026-12-11
    expect(defaultsOf("due = friday", engine).due).toEqual({ date: "2026-12-11" });
  });

  it("extracts due = 3 days (offset)", () => {
    expect(defaultsOf("due = 3 days", engine).due).toEqual({ date: "2026-12-08" });
  });

  it("extracts due = 7 days ago (past offset)", () => {
    expect(defaultsOf("due = 7 days ago", engine).due).toEqual({ date: "2026-11-28" });
  });

  it("extracts due = absolute date", () => {
    expect(defaultsOf("due = 2026-12-24", engine).due).toEqual({ date: "2026-12-24" });
    expect(defaultsOf("due = 24/12/2026", engine).due).toEqual({ date: "2026-12-24" });
  });

  it("ignores ranges and inequality comparisons", () => {
    // A "due = this week" range or "due >= today" is not a usable default
    expect(defaultsOf("due = this week", engine).due).toBeNull();
    expect(defaultsOf("due >= today", engine).due).toBeNull();
    expect(defaultsOf("due < tomorrow", engine).due).toBeNull();
  });

  it("ignores created/deadline/start fields", () => {
    expect(defaultsOf("created = today", engine).due).toBeNull();
    expect(defaultsOf("deadline = today", engine).due).toBeNull();
    expect(defaultsOf("start = today", engine).due).toBeNull();
  });

  it("extracts both project and due together", () => {
    expect(defaultsOf("#Work & due = today", engine)).toEqual({
      projectId: work.id,
      due: { date: "2026-12-05" },
    });
  });

  it("negated filters do NOT extract defaults (!today → no default)", () => {
    // The walk() does not descend into 'not' nodes — correct behavior:
    // a "!today" filter must not pre-fill new tasks with today's date.
    expect(defaultsOf("!today", engine).due).toBeNull();
  });
});
