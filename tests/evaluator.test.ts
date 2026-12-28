import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { parseFilter } from "../src/filter/parser";
import { evaluateFilter } from "../src/filter/evaluator";
import { MockSyncEngine, makeTask, makeProject, makeLabel, makeSection } from "./helpers";
import type { Task } from "../src/types";

// Freeze "today" at Saturday 2026-12-05, 12:00 local — fake timers mock
// both Date.now() and new Date(), which the source code uses.
beforeAll(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 5, 12, 0, 0) });
});

afterAll(() => {
  vi.useRealTimers();
});

const SATURDAY = "2026-12-05";
const FRIDAY_BEFORE = "2026-12-04"; // yesterday
const SUNDAY = "2026-12-06"; // tomorrow
const NEXT_FRIDAY = "2026-12-11"; // friday of next week
const LAST_FRIDAY = "2026-11-27"; // friday of last week

function setupEngine() {
  const engine = new MockSyncEngine();

  const work = makeProject({ name: "Work" });
  const personal = makeProject({ name: "Personal" });
  const deep = makeProject({ name: "Deep Work", parent_id: work.id });
  engine.projects.set(work.id, work);
  engine.projects.set(personal.id, personal);
  engine.projects.set(deep.id, deep);

  const urgent = makeLabel({ name: "urgent" });
  const low = makeLabel({ name: "low-energy" });
  engine.labels.set(urgent.id, urgent);
  engine.labels.set(low.id, low);

  const inProgress = makeSection({ name: "In Progress" });
  engine.sections.set(inProgress.id, inProgress);

  return { engine, work, personal, deep, urgent, low, inProgress };
}

function filterTasks(query: string, engine: MockSyncEngine, tasks: Task[]): Task[] {
  return evaluateFilter(parseFilter(query), tasks, engine);
}

describe("evaluateFilter — structure", () => {
  const { engine } = setupEngine();

  it("excludes deleted tasks", () => {
    const tasks = [
      makeTask({ title: "alive" }),
      makeTask({ title: "dead", deleted_at: Date.now() }),
    ];
    const matched = filterTasks("today | !today", engine, tasks);
    expect(matched.map((t) => t.title)).toEqual(["alive"]);
  });

  it("excludes completed tasks by default", () => {
    const tasks = [
      makeTask({ title: "open" }),
      makeTask({ title: "done", completed_at: Date.now() }),
    ];
    const matched = filterTasks("open", engine, tasks);
    expect(matched.map((t) => t.title)).toEqual(["open"]);
  });

  it("includes completed tasks when filter mentions 'completed'", () => {
    const tasks = [
      makeTask({ title: "open" }),
      makeTask({ title: "done", completed_at: Date.now() }),
    ];
    const matched = filterTasks("completed", engine, tasks);
    expect(matched.map((t) => t.title)).toEqual(["done"]);
  });

  it("includes completed tasks when filter mentions 'open'", () => {
    // 'open' filters to open tasks but the completed-exclusion is lifted
    // only for filters that mention completed/open — verify behavior
    const tasks = [
      makeTask({ title: "open" }),
      makeTask({ title: "done", completed_at: Date.now() }),
    ];
    const matched = filterTasks("open", engine, tasks);
    expect(matched.map((t) => t.title)).toEqual(["open"]);
  });

  it("excludes tasks in archived projects", () => {
    const archived = makeProject({ name: "Archived", archived: true });
    engine.projects.set(archived.id, archived);
    const tasks = [
      makeTask({ title: "normal" }),
      makeTask({ title: "old", project_id: archived.id }),
    ];
    const matched = filterTasks("open", engine, tasks);
    expect(matched.map((t) => t.title)).toEqual(["normal"]);
  });
});

describe("evaluateFilter — projects & labels", () => {
  const { engine, work, personal, deep, urgent, low } = setupEngine();

  it("#Project matches exact project", () => {
    const tasks = [
      makeTask({ title: "w", project_id: work.id }),
      makeTask({ title: "p", project_id: personal.id }),
    ];
    expect(filterTasks("#Work", engine, tasks).map((t) => t.title)).toEqual(["w"]);
  });

  it("#Project is case-insensitive", () => {
    const tasks = [makeTask({ title: "w", project_id: work.id })];
    expect(filterTasks("#work", engine, tasks).map((t) => t.title)).toEqual(["w"]);
  });

  it("##Project matches sub-projects recursively", () => {
    const tasks = [
      makeTask({ title: "w", project_id: work.id }),
      makeTask({ title: "d", project_id: deep.id }),
      makeTask({ title: "p", project_id: personal.id }),
    ];
    expect(filterTasks("##Work", engine, tasks).map((t) => t.title)).toEqual(["w", "d"]);
  });

  it("#Project does not match sub-projects without ##", () => {
    const tasks = [
      makeTask({ title: "w", project_id: work.id }),
      makeTask({ title: "d", project_id: deep.id }),
    ];
    expect(filterTasks("#Work", engine, tasks).map((t) => t.title)).toEqual(["w"]);
  });

  it("@label matches by name", () => {
    const tasks = [
      makeTask({ title: "u", labels: [urgent.id] }),
      makeTask({ title: "n" }),
    ];
    expect(filterTasks("@urgent", engine, tasks).map((t) => t.title)).toEqual(["u"]);
  });

  it("wildcards match names", () => {
    const tasks = [
      makeTask({ title: "w", project_id: work.id }),
      makeTask({ title: "p", project_id: personal.id }),
    ];
    expect(filterTasks("#W*", engine, tasks).map((t) => t.title)).toEqual(["w"]);
  });

  it("no project / no labels", () => {
    const tasks = [
      makeTask({ title: "free" }),
      makeTask({ title: "w", project_id: work.id, labels: [urgent.id] }),
    ];
    expect(filterTasks("no project", engine, tasks).map((t) => t.title)).toEqual(["free"]);
    expect(filterTasks("no labels", engine, tasks).map((t) => t.title)).toEqual(["free"]);
  });
});

describe("evaluateFilter — priorities & keywords", () => {
  const { engine, urgent } = setupEngine();

  it("p1–p4 match priority", () => {
    const tasks = [
      makeTask({ title: "p1", priority: 1 }),
      makeTask({ title: "p2", priority: 2 }),
      makeTask({ title: "p4", priority: 4 }),
    ];
    expect(filterTasks("p1", engine, tasks).map((t) => t.title)).toEqual(["p1"]);
    expect(filterTasks("p2", engine, tasks).map((t) => t.title)).toEqual(["p2"]);
    expect(filterTasks("p4", engine, tasks).map((t) => t.title)).toEqual(["p4"]);
    // `priority = p2` reads as the same keyword.
    expect(filterTasks("priority = p2", engine, tasks).map((t) => t.title)).toEqual(["p2"]);
    // A field filter combines with the rest like any other term.
    expect(filterTasks("priority = p4 & due = no date", engine, tasks)).toEqual(
      filterTasks("p4 & no date", engine, tasks),
    );
  });

  it("overdue / today / tomorrow", () => {
    const tasks = [
      makeTask({ title: "overdue", due: { date: FRIDAY_BEFORE } }),
      makeTask({ title: "today", due: { date: SATURDAY } }),
      makeTask({ title: "tomorrow", due: { date: SUNDAY } }),
      makeTask({ title: "none" }),
    ];
    expect(filterTasks("overdue", engine, tasks).map((t) => t.title)).toEqual(["overdue"]);
    expect(filterTasks("today", engine, tasks).map((t) => t.title)).toEqual(["today"]);
    expect(filterTasks("tomorrow", engine, tasks).map((t) => t.title)).toEqual(["tomorrow"]);
    expect(filterTasks("no date", engine, tasks).map((t) => t.title)).toEqual(["none"]);
    // `due = no date` reads as the same keyword.
    expect(filterTasks("due = no date", engine, tasks).map((t) => t.title)).toEqual(["none"]);
  });

  it("someday / deferred / blocked", () => {
    const tasks = [
      makeTask({ title: "someday", start: "someday" }),
      makeTask({ title: "deferred", start: "2026-12-10" }),
      makeTask({ title: "blocked", blocked_by: ["x"] }),
      makeTask({ title: "plain" }),
    ];
    expect(filterTasks("someday", engine, tasks).map((t) => t.title)).toEqual(["someday"]);
    // The field spelling reads as the same keyword.
    expect(filterTasks("start = someday", engine, tasks).map((t) => t.title)).toEqual(["someday"]);
    expect(filterTasks("deferred", engine, tasks).map((t) => t.title)).toEqual(["deferred"]);
    expect(filterTasks("blocked", engine, tasks).map((t) => t.title)).toEqual(["blocked"]);
    expect(filterTasks("unblocked", engine, tasks).map((t) => t.title)).toEqual(["someday", "deferred", "plain"]);
    expect(filterTasks("available", engine, tasks).map((t) => t.title)).toEqual(["someday", "deferred", "plain"]);
  });

  it("habit / recurring / subtask", () => {
    const tasks = [
      makeTask({ title: "habit", habit: true }),
      makeTask({ title: "recurring", recurrence: "daily" }),
      makeTask({ title: "sub", parent_id: "papa" }),
      makeTask({ title: "plain" }),
    ];
    expect(filterTasks("habit", engine, tasks).map((t) => t.title)).toEqual(["habit"]);
    expect(filterTasks("recurring", engine, tasks).map((t) => t.title)).toEqual(["recurring"]);
    expect(filterTasks("subtask", engine, tasks).map((t) => t.title)).toEqual(["sub"]);
  });

  it("evening / morning / afternoon", () => {
    const tasks = [
      makeTask({ title: "soir", evening: true }),
      makeTask({ title: "matin", day_part: "morning" }),
      makeTask({ title: "aprem", day_part: "afternoon" }),
    ];
    expect(filterTasks("evening", engine, tasks).map((t) => t.title)).toEqual(["soir"]);
    expect(filterTasks("morning", engine, tasks).map((t) => t.title)).toEqual(["matin"]);
    expect(filterTasks("afternoon", engine, tasks).map((t) => t.title)).toEqual(["aprem"]);
  });

  it("energy:deep", () => {
    const tasks = [
      makeTask({ title: "deep", energy: "deep" }),
      makeTask({ title: "shallow", energy: "low" }),
    ];
    expect(filterTasks("energy:deep", engine, tasks).map((t) => t.title)).toEqual(["deep"]);
  });
});

describe("evaluateFilter — date comparisons", () => {
  const { engine } = setupEngine();

  it("due = today matches today only", () => {
    const tasks = [
      makeTask({ title: "today", due: { date: SATURDAY } }),
      makeTask({ title: "tomorrow", due: { date: SUNDAY } }),
      makeTask({ title: "yesterday", due: { date: FRIDAY_BEFORE } }),
    ];
    expect(filterTasks("due = today", engine, tasks).map((t) => t.title)).toEqual(["today"]);
  });

  it("due <= today range", () => {
    const tasks = [
      makeTask({ title: "past", due: { date: "2026-11-01" } }),
      makeTask({ title: "today", due: { date: SATURDAY } }),
      makeTask({ title: "future", due: { date: "2026-12-20" } }),
    ];
    expect(filterTasks("due <= today", engine, tasks).map((t) => t.title)).toEqual([
      "past",
      "today",
    ]);
  });

  it("due = <weekday> includes today, as in OpenTodo's filter", () => {
    // The filter side of the weekday: today (a Saturday) counts. The quick add
    // of the same word takes the next one ("Task saturday" -> next week, see
    // tests/quickadd.test.ts); OpenTodo has the same split.
    const tasks = [
      makeTask({ title: "today", due: { date: "2026-12-05" } }),
      makeTask({ title: "next", due: { date: "2026-12-12" } }),
    ];
    expect(filterTasks("due = saturday", engine, tasks).map((t) => t.title)).toEqual(["today"]);
  });

  it("due = friday resolves to next friday including today", () => {
    const tasks = [
      makeTask({ title: "pastFriday", due: { date: LAST_FRIDAY } }),
      makeTask({ title: "nextFriday", due: { date: NEXT_FRIDAY } }),
    ];
    expect(filterTasks("due = friday", engine, tasks).map((t) => t.title)).toEqual([
      "nextFriday",
    ]);
  });

  it("due = 3 days resolves offset", () => {
    const tasks = [
      makeTask({ title: "soon", due: { date: "2026-12-08" } }),
      makeTask({ title: "later", due: { date: "2026-12-09" } }),
    ];
    expect(filterTasks("due = 3 days", engine, tasks).map((t) => t.title)).toEqual(["soon"]);
  });

  it("due = 7 days ago resolves past offset", () => {
    const tasks = [
      makeTask({ title: "past", due: { date: "2026-11-28" } }),
      makeTask({ title: "now", due: { date: SATURDAY } }),
    ];
    expect(filterTasks("due = 7 days ago", engine, tasks).map((t) => t.title)).toEqual(["past"]);
  });

  it("due = this week matches the full ISO week (Mon–Sun)", () => {
    const tasks = [
      makeTask({ title: "monday", due: { date: "2026-11-30" } }), // Monday
      makeTask({ title: "wednesday", due: { date: "2026-12-02" } }),
      makeTask({ title: "sunday", due: { date: SUNDAY } }), // week ends Sunday
      makeTask({ title: "prevSunday", due: { date: "2026-11-29" } }),
      makeTask({ title: "nextMonday", due: { date: "2026-12-07" } }),
    ];
    expect(filterTasks("due = this week", engine, tasks).map((t) => t.title)).toEqual([
      "monday",
      "wednesday",
      "sunday",
    ]);
  });

  it("due = this month matches the calendar month", () => {
    const tasks = [
      makeTask({ title: "dec1", due: { date: "2026-12-01" } }),
      makeTask({ title: "dec31", due: { date: "2026-12-31" } }),
      makeTask({ title: "nov30", due: { date: "2026-11-30" } }),
      makeTask({ title: "jan1", due: { date: "2027-01-01" } }),
    ];
    expect(filterTasks("due = this month", engine, tasks).map((t) => t.title)).toEqual([
      "dec1",
      "dec31",
    ]);
  });

  it("created after yesterday uses local dates", () => {
    const todayMs = new Date(2026, 11, 5, 8, 0).getTime();
    const yesterdayMs = new Date(2026, 11, 4, 10, 0).getTime();
    const tasks = [
      makeTask({ title: "recent", created_at: todayMs }),
      makeTask({ title: "yesterday", created_at: yesterdayMs }),
    ];
    // "after yesterday" is strict: a task created yesterday does not match
    expect(filterTasks("created after yesterday", engine, tasks).map((t) => t.title)).toEqual([
      "recent",
    ]);
  });

  it("completed = today matches tasks completed today (local)", () => {
    const completedTodayMs = new Date(2026, 11, 5, 9, 30).getTime();
    const completedYesterdayMs = new Date(2026, 11, 4, 22, 0).getTime();
    const tasks = [
      makeTask({ title: "now", completed_at: completedTodayMs }),
      makeTask({ title: "before", completed_at: completedYesterdayMs }),
    ];
    expect(filterTasks("completed = today", engine, tasks).map((t) => t.title)).toEqual(["now"]);
  });
});

describe("evaluateFilter — search & sections", () => {
  const { engine, inProgress } = setupEngine();

  it("search: matches title and description", () => {
    const tasks = [
      makeTask({ title: "Pay the invoice" }),
      makeTask({ title: "Call client", description: "about the invoice" }),
      makeTask({ title: "Walk the dog" }),
    ];
    expect(filterTasks("search:invoice", engine, tasks).map((t) => t.title)).toEqual([
      "Pay the invoice",
      "Call client",
    ]);
    expect(filterTasks("notes:invoice", engine, tasks).map((t) => t.title)).toEqual([
      "Call client",
    ]);
  });

  it("search: is case-insensitive", () => {
    const tasks = [makeTask({ title: "Pay the INVOICE" })];
    expect(filterTasks("search:invoice", engine, tasks).length).toBe(1);
  });

  it("section: matches by name", () => {
    const tasks = [
      makeTask({ title: "inSec", section_id: inProgress.id }),
      makeTask({ title: "outSec" }),
    ];
    expect(filterTasks("section:In Progress", engine, tasks).map((t) => t.title)).toEqual([
      "inSec",
    ]);
  });
});

describe("evaluateFilter — boolean combinations", () => {
  const { engine, work, urgent } = setupEngine();

  it("and / or / not combinations", () => {
    const tasks = [
      makeTask({ title: "a", project_id: work.id, priority: 1 }),
      makeTask({ title: "b", project_id: work.id, priority: 4 }),
      makeTask({ title: "c", project_id: null, priority: 1 }),
    ];
    expect(filterTasks("#Work & p1", engine, tasks).map((t) => t.title)).toEqual(["a"]);
    expect(filterTasks("#Work | p1", engine, tasks).map((t) => t.title)).toEqual(["a", "b", "c"]);
    expect(filterTasks("#Work & !p1", engine, tasks).map((t) => t.title)).toEqual(["b"]);
    expect(filterTasks("!#Work", engine, tasks).map((t) => t.title)).toEqual(["c"]);
  });

  it("grouping: (a | b) & c", () => {
    const tasks = [
      makeTask({ title: "au", project_id: work.id, labels: [urgent.id] }),
      makeTask({ title: "a", project_id: work.id }),
      makeTask({ title: "u", labels: [urgent.id] }),
    ];
    expect(
      filterTasks("(#Work | @urgent) & !@urgent", engine, tasks).map((t) => t.title),
    ).toEqual(["a"]);
  });

  it("README example: overdue | due = today", () => {
    const tasks = [
      makeTask({ title: "old", due: { date: "2026-11-01" } }),
      makeTask({ title: "now", due: { date: SATURDAY } }),
      makeTask({ title: "later", due: { date: SUNDAY } }),
    ];
    expect(filterTasks("overdue | due = today", engine, tasks).map((t) => t.title)).toEqual([
      "old",
      "now",
    ]);
  });

  it("README example: due >= today & due <= friday & !completed", () => {
    const tasks = [
      makeTask({ title: "past", due: { date: FRIDAY_BEFORE } }),
      makeTask({ title: "inRange", due: { date: "2026-12-08" } }),
      makeTask({ title: "tooFar", due: { date: "2026-12-12" } }),
      makeTask({ title: "doneInRange", due: { date: "2026-12-08" }, completed_at: Date.now() }),
    ];
    expect(
      filterTasks("due >= today & due <= friday & !completed", engine, tasks).map((t) => t.title),
    ).toEqual(["inRange"]);
  });

  // ─── French filters, end-to-end (#12) ───

  it("French filter equivalents evaluate identically to English", () => {
    const tasks = [
      makeTask({ title: "overdue", due: { date: FRIDAY_BEFORE } }),
      makeTask({ title: "today", due: { date: SATURDAY } }),
      makeTask({ title: "tomorrow", due: { date: SUNDAY } }),
      makeTask({ title: "done", due: { date: SATURDAY }, completed_at: Date.now() }),
    ];
    expect(filterTasks("en retard | aujourd'hui", engine, tasks).map((t) => t.title)).toEqual(
      filterTasks("overdue | today", engine, tasks).map((t) => t.title),
    );
    expect(filterTasks("demain & !terminé", engine, tasks).map((t) => t.title)).toEqual(
      filterTasks("tomorrow & !completed", engine, tasks).map((t) => t.title),
    );
  });

  it("French date phrases work in comparisons", () => {
    const tasks = [
      makeTask({ title: "today", due: { date: SATURDAY } }),
      makeTask({ title: "tomorrow", due: { date: SUNDAY } }),
    ];
    expect(filterTasks("due = ce soir", engine, tasks).map((t) => t.title)).toEqual(["today"]);
    expect(filterTasks("due = dans 1 jour", engine, tasks).map((t) => t.title)).toEqual([
      "tomorrow",
    ]);
  });

  it("French periods evaluate identically", () => {
    const tasks = [
      makeTask({ title: "inWeek", due: { date: "2026-12-02" } }),
      makeTask({ title: "outWeek", due: { date: "2026-12-14" } }),
    ];
    expect(filterTasks("due = cette semaine", engine, tasks).map((t) => t.title)).toEqual(
      filterTasks("due = this week", engine, tasks).map((t) => t.title),
    );
  });

  // ─── assignee / estimate / subtasks ───

  it("filters on assignee (any / none / id)", () => {
    const tasks = [
      makeTask({ title: "bob", assignee_id: "acct-bob" }),
      makeTask({ title: "free", assignee_id: null }),
    ];
    expect(filterTasks("assignee:any", engine, tasks).map((t) => t.title)).toEqual(["bob"]);
    expect(filterTasks("assignee:none", engine, tasks).map((t) => t.title)).toEqual(["free"]);
    expect(filterTasks("assignee:acct-bob", engine, tasks).map((t) => t.title)).toEqual(["bob"]);
    expect(filterTasks("assigné:personne", engine, tasks).map((t) => t.title)).toEqual(["free"]);
    expect(filterTasks("assignee:acct-*", engine, tasks).map((t) => t.title)).toEqual(["bob"]);
  });

  it("compares the estimate in minutes", () => {
    const tasks = [
      makeTask({ title: "short", estimate_minutes: 15 }),
      makeTask({ title: "long", estimate_minutes: 90 }),
      makeTask({ title: "none", estimate_minutes: null }),
    ];
    expect(filterTasks("estimate > 30", engine, tasks).map((t) => t.title)).toEqual(["long"]);
    expect(filterTasks("estimate <= 15", engine, tasks).map((t) => t.title)).toEqual(["short"]);
    expect(filterTasks("estimate:90", engine, tasks).map((t) => t.title)).toEqual(["long"]);
    expect(filterTasks("estimate < 2h", engine, tasks).map((t) => t.title)).toEqual([
      "short",
      "long",
    ]);
    expect(filterTasks("no estimate", engine, tasks).map((t) => t.title)).toEqual(["none"]);
  });

  it("filters on the presence of subtasks", () => {
    const parent = makeTask({ title: "parent" });
    const sub = makeTask({ title: "sub", parent_id: parent.id });
    const lonely = makeTask({ title: "lonely" });
    const tasks = [parent, sub, lonely];
    expect(filterTasks("has subtasks", engine, tasks).map((t) => t.title)).toEqual(["parent"]);
    expect(filterTasks("no subtasks", engine, tasks).map((t) => t.title)).toEqual(["sub", "lonely"]);
  });
});

// ─── Corrections du 22/12/2026 : B1 (filtre vide), B2 (périodes), B3 (projet), B4 (coquilles) ───

describe("evaluateFilter — empty filter (B1)", () => {
  const { engine, work } = setupEngine();

  it("lists the open tasks, like a block that only carries options", () => {
    const tasks = [
      makeTask({ title: "open" }),
      makeTask({ title: "inWork", project_id: work.id }),
      makeTask({ title: "done", completed_at: Date.now() }),
      makeTask({ title: "dead", deleted_at: Date.now() }),
    ];
    expect(filterTasks("", engine, tasks).map((t) => t.title)).toEqual(["open", "inWork"]);
  });
});

describe("evaluateFilter — project visibility (B3)", () => {
  const { engine } = setupEngine();

  it("hides tasks whose project is in the trash", () => {
    const trashed = makeProject({ name: "Trashed", deleted_at: Date.now() });
    engine.projects.set(trashed.id, trashed);
    const tasks = [
      makeTask({ title: "alive" }),
      makeTask({ title: "inTrash", project_id: trashed.id }),
    ];
    expect(filterTasks("", engine, tasks).map((t) => t.title)).toEqual(["alive"]);
  });

  it("hides tasks whose project is unknown (deleted server-side, not listed)", () => {
    const tasks = [makeTask({ title: "orphan", project_id: "ghost-project" })];
    expect(filterTasks("", engine, tasks)).toEqual([]);
    expect(filterTasks("#Work", engine, tasks)).toEqual([]);
  });
});

describe("evaluateFilter — explicit periods (B2)", () => {
  const { engine } = setupEngine();

  it("due = YYYY-MM matches the whole month", () => {
    const tasks = [
      makeTask({ title: "dec1", due: { date: "2026-12-01" } }),
      makeTask({ title: "dec31", due: { date: "2026-12-31" } }),
      makeTask({ title: "nov30", due: { date: "2026-11-30" } }),
    ];
    expect(filterTasks("due = 2026-12", engine, tasks).map((t) => t.title)).toEqual([
      "dec1",
      "dec31",
    ]);
    expect(filterTasks("due < 2026-12", engine, tasks).map((t) => t.title)).toEqual(["nov30"]);
    expect(filterTasks("due >= 2026-12", engine, tasks).map((t) => t.title)).toEqual([
      "dec1",
      "dec31",
    ]);
  });

  it("due = YYYY-Www matches the ISO week (Monday to Sunday)", () => {
    const tasks = [
      makeTask({ title: "prevSunday", due: { date: "2026-11-29" } }),
      makeTask({ title: "monday", due: { date: "2026-11-30" } }),
      makeTask({ title: "sunday", due: { date: "2026-12-06" } }),
      makeTask({ title: "nextMonday", due: { date: "2026-12-07" } }),
    ];
    expect(filterTasks("due = 2026-W49", engine, tasks).map((t) => t.title)).toEqual([
      "monday",
      "sunday",
    ]);
  });

  it("a week that does not exist matches nothing, without throwing", () => {
    const tasks = [makeTask({ title: "any", due: { date: "2025-12-29" } })];
    expect(filterTasks("due = 2025-W53", engine, tasks)).toEqual([]);
    expect(filterTasks("due = 2026-13", engine, tasks)).toEqual([]);
  });
});

describe("evaluateFilter — entities rebuilt from sync ops (B4)", () => {
  const { engine } = setupEngine();

  it("does not throw on a shell without title", () => {
    const shell = { id: "shell-1" } as unknown as Task;
    expect(() => filterTasks("search:milk", engine, [shell])).not.toThrow();
    expect(filterTasks("search:milk", engine, [shell])).toEqual([]);
    expect(filterTasks("notes:milk", engine, [shell])).toEqual([]);
  });

  it("treats a missing completed_at / due / labels as open, undated, unlabelled", () => {
    const shell = { id: "shell-2", title: "shell" } as unknown as Task;
    expect(filterTasks("open", engine, [shell]).map((t) => t.id)).toEqual(["shell-2"]);
    expect(filterTasks("completed", engine, [shell])).toEqual([]);
    expect(filterTasks("no date", engine, [shell]).map((t) => t.id)).toEqual(["shell-2"]);
    expect(filterTasks("no labels", engine, [shell]).map((t) => t.id)).toEqual(["shell-2"]);
    expect(filterTasks("no project", engine, [shell]).map((t) => t.id)).toEqual(["shell-2"]);
  });
});

// ─── Conformité API 1.32 : vocabulaire et règles de visibilité (28/12/2026) ───

describe("evaluateFilter - assignment vocabulary of the app", () => {
  const { engine } = setupEngine();

  it("reads the assigned / unassigned keywords", () => {
    const tasks = [
      makeTask({ title: "bob", assignee_id: "acct-bob" }),
      makeTask({ title: "free", assignee_id: null }),
    ];
    expect(filterTasks("assigned", engine, tasks).map((t) => t.title)).toEqual(["bob"]);
    expect(filterTasks("unassigned", engine, tasks).map((t) => t.title)).toEqual(["free"]);
    expect(filterTasks("!assigned", engine, tasks).map((t) => t.title)).toEqual(["free"]);
    expect(filterTasks("assigné", engine, tasks).map((t) => t.title)).toEqual(["bob"]);
    expect(filterTasks("non assigné", engine, tasks).map((t) => t.title)).toEqual(["free"]);
  });

  it("resolves assigned: me against the account id read from /me", () => {
    const mine = new MockSyncEngine();
    mine.myUserId = "acct-me";
    const tasks = [
      makeTask({ title: "mine", assignee_id: "acct-me" }),
      makeTask({ title: "bobs", assignee_id: "acct-bob" }),
      makeTask({ title: "free", assignee_id: null }),
    ];
    expect(filterTasks("assigned: me", mine, tasks).map((t) => t.title)).toEqual(["mine"]);
    expect(filterTasks("assignee:me", mine, tasks).map((t) => t.title)).toEqual(["mine"]);
    // The account id is unknown until /me answered: nothing matches, rather
    // than every task.
    expect(filterTasks("assigned: me", engine, tasks)).toEqual([]);
  });

  it("resolves assigned: <name or email> against the members, ignoring case", () => {
    const shared = new MockSyncEngine();
    shared.members = [
      { id: "acct-sam", name: "Sam Lee", email: "sam@example.com" },
      { id: "acct-ada", name: "Ada", email: "ada@example.com" },
    ];
    const tasks = [
      makeTask({ title: "sams", assignee_id: "acct-sam" }),
      makeTask({ title: "adas", assignee_id: "acct-ada" }),
      makeTask({ title: "free", assignee_id: null }),
    ];
    expect(filterTasks('assigned: "Sam Lee"', shared, tasks).map((t) => t.title)).toEqual(["sams"]);
    expect(filterTasks('assigned: "sam lee"', shared, tasks).map((t) => t.title)).toEqual(["sams"]);
    expect(filterTasks("assigned: sam@example.com", shared, tasks).map((t) => t.title)).toEqual([
      "sams",
    ]);
    expect(filterTasks("assigned: ada", shared, tasks).map((t) => t.title)).toEqual(["adas"]);
    // An unknown name matches nothing, and so does a name on an unassigned task.
    expect(filterTasks("assigned: nobody", shared, tasks)).toEqual([]);
    // The account id, with wildcards, still works: the plugin's own spelling.
    expect(filterTasks("assignee:acct-s*", shared, tasks).map((t) => t.title)).toEqual(["sams"]);
  });
});

describe("evaluateFilter - visibility rules of the app (API 1.32)", () => {
  const { engine, inProgress } = setupEngine();

  it("hides a skipped habit record, even from completed", () => {
    // A skipped habit day writes an occurrence record with completed_at and
    // skipped: true. Not a completion: the app hides it from Completed too.
    const tasks = [
      makeTask({ title: "done", completed_at: Date.now() }),
      makeTask({ title: "skipped", completed_at: Date.now(), skipped: true }),
      makeTask({ title: "open" }),
    ];
    expect(filterTasks("today | !today", engine, tasks).map((t) => t.title)).toEqual(["open"]);
    expect(filterTasks("completed", engine, tasks).map((t) => t.title)).toEqual(["done"]);
    expect(
      evaluateFilter(parseFilter("today | !today"), tasks, engine, { includeCompleted: true })
        .map((t) => t.title),
    ).toEqual(["done", "open"]);
  });

  it("neither completed nor open for a skipped record", () => {
    // The visibility filter drops it first; the keywords must agree when the
    // task reaches them by another path.
    const skipped = makeTask({ title: "skipped", completed_at: Date.now(), skipped: true });
    const only = [skipped];
    expect(filterTasks("completed", engine, only)).toEqual([]);
    expect(filterTasks("open", engine, only)).toEqual([]);
  });

  it("hides a graduated habit, and the habit filter lets it go", () => {
    const tasks = [
      makeTask({ title: "running", habit: true }),
      makeTask({ title: "graduated", habit: true, habit_graduated_at: Date.now() }),
      makeTask({ title: "plain" }),
    ];
    expect(filterTasks("today | !today", engine, tasks).map((t) => t.title)).toEqual([
      "running",
      "plain",
    ]);
    expect(filterTasks("habit", engine, tasks).map((t) => t.title)).toEqual(["running"]);
  });

  it("hides the tasks of an archived section", () => {
    const archived = makeSection({ name: "Old", project_id: "proj-work", archived_at: Date.now() });
    engine.sections.set(archived.id, archived);
    const tasks = [
      makeTask({ title: "live", section_id: inProgress.id }),
      makeTask({ title: "archived", section_id: archived.id }),
      makeTask({ title: "no section" }),
    ];
    expect(filterTasks("today | !today", engine, tasks).map((t) => t.title)).toEqual([
      "live",
      "no section",
    ]);
    expect(filterTasks("section:Old", engine, tasks)).toEqual([]);
  });
});
