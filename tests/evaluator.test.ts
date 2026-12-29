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
  const { engine, work, personal, deep, urgent } = setupEngine();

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
  const { engine } = setupEngine();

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
    // Blocked = waiting for a task that is still open (API 1.32): the id has
    // to name an open task of the list, a bare id blocks nothing.
    const blocker = makeTask({ title: "blocker" });
    const tasks = [
      makeTask({ title: "someday", start: "someday" }),
      makeTask({ title: "deferred", start: "2026-12-10" }),
      blocker,
      makeTask({ title: "blocked", blocked_by: [blocker.id] }),
      makeTask({ title: "plain" }),
    ];
    expect(filterTasks("someday", engine, tasks).map((t) => t.title)).toEqual(["someday"]);
    // The field spelling reads as the same keyword.
    expect(filterTasks("start = someday", engine, tasks).map((t) => t.title)).toEqual(["someday"]);
    expect(filterTasks("deferred", engine, tasks).map((t) => t.title)).toEqual(["deferred"]);
    expect(filterTasks("blocked", engine, tasks).map((t) => t.title)).toEqual(["blocked"]);
    expect(filterTasks("unblocked", engine, tasks).map((t) => t.title)).toEqual([
      "someday",
      "deferred",
      "blocker",
      "plain",
    ]);
    // Available: not blocked, not parked, not starting later.
    expect(filterTasks("available", engine, tasks).map((t) => t.title)).toEqual([
      "blocker",
      "plain",
    ]);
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

  it("un cycle de projets ne fait pas boucler le filtre recursif (B89)", () => {
    // Un cycle ne vient pas des routes REST (elles le refusent) mais d'un
    // state.json restaure ou edite : la remontee de parent_id tournait sans
    // fin, en bloquant le rendu (##Projet et les champs personnalises).
    const e = new MockSyncEngine();
    e.projects.set("a", makeProject({ id: "a", name: "A", parent_id: "b" }));
    e.projects.set("b", makeProject({ id: "b", name: "B", parent_id: "a" }));
    const tasks = [makeTask({ title: "inB", project_id: "b" })];
    expect(filterTasks("##A", e, tasks).map((t) => t.title)).toEqual(["inB"]);
    expect(e.getProjectAncestors("a").sort()).toEqual(["a", "b"]);
  });

  it("section: matches by name", () => {
    const tasks = [
      // The section belongs to the project of the task (a section of another
      // project is no section at all, see B90).
      makeTask({ title: "inSec", project_id: inProgress.project_id, section_id: inProgress.id }),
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

  it("une phrase relative suit le jour, pas celui du parsing (B81)", () => {
    // Le filtre est lu le 5 decembre : il doit viser le 8, puis le 9 le
    // lendemain, au lieu de rester fige sur le 8.
    const filter = parseFilter("due = dans 3 jours");
    const tasks = [
      makeTask({ title: "huit", due: { date: "2026-12-08" } }),
      makeTask({ title: "neuf", due: { date: "2026-12-09" } }),
    ];
    expect(evaluateFilter(filter, tasks, engine).map((t) => t.title)).toEqual(["huit"]);
    vi.setSystemTime(new Date(2026, 11, 6, 12, 0, 0));
    try {
      expect(evaluateFilter(filter, tasks, engine).map((t) => t.title)).toEqual(["neuf"]);
    } finally {
      vi.setSystemTime(new Date(2026, 11, 5, 12, 0, 0));
    }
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

  it("a week or a month that does not exist is refused at parse time (B93)", () => {
    // They used to parse and match nothing in silence, so the block showed
    // "No tasks match this filter." instead of a filter error.
    const tasks = [makeTask({ title: "any", due: { date: "2025-12-29" } })];
    expect(() => filterTasks("due = 2025-W53", engine, tasks)).toThrow();
    expect(() => filterTasks("due = 2026-13", engine, tasks)).toThrow();
    expect(() => filterTasks("due = 2026-00", engine, tasks)).toThrow();
    // The neighbours still parse and still select.
    expect(filterTasks("due = 2025-W52", engine, tasks)).toEqual([]);
    expect(filterTasks("due = 2025-12", engine, tasks).map((t) => t.title)).toEqual(["any"]);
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

// ─── Conformite API 1.32 : blocked / available, et vocabulaire de l'app ───

describe("evaluateFilter - blocked, unblocked, available (API 1.32)", () => {
  /** An engine with one project of the requested flow mode. */
  function flowEngine(flow: string): MockSyncEngine {
    const e = new MockSyncEngine();
    e.projects.set("p", {
      id: "p",
      name: "P",
      parent_id: null,
      deleted_at: null,
      flow_mode: flow,
    });
    return e;
  }

  it("a blocker that is completed, deleted or unknown stops blocking", () => {
    const e = flowEngine("parallel");
    const tasks = [
      makeTask({ id: "b-open", title: "open" }),
      makeTask({ id: "b-done", title: "done", completed_at: Date.now() }),
      makeTask({ id: "b-gone", title: "gone", deleted_at: Date.now() }),
      makeTask({ title: "waits open", blocked_by: ["b-open"] }),
      makeTask({ title: "waits done", blocked_by: ["b-done"] }),
      makeTask({ title: "waits deleted", blocked_by: ["b-gone"] }),
      makeTask({ title: "waits unknown", blocked_by: ["never-seen"] }),
    ];
    expect(filterTasks("blocked", e, tasks).map((t) => t.title)).toEqual(["waits open"]);
    expect(filterTasks("unblocked", e, tasks).map((t) => t.title)).toEqual([
      "open",
      "waits done",
      "waits deleted",
      "waits unknown",
    ]);
  });

  it("a sequential project offers its steps one at a time, in list order", () => {
    const e = flowEngine("sequential");
    const tasks = [
      makeTask({ id: "t1", title: "step 1", project_id: "p", position: 1 }),
      makeTask({ id: "t2", title: "step 2", project_id: "p", position: 2 }),
      makeTask({ id: "t3", title: "step 3", project_id: "p", position: 3 }),
    ];
    expect(filterTasks("available", e, tasks).map((t) => t.title)).toEqual(["step 1"]);
    // Waiting behind a step is not "blocked" (blocked stays about blocked_by).
    expect(filterTasks("blocked", e, tasks)).toEqual([]);
    // Complete the first step: the next one is available at once.
    tasks[0].completed_at = Date.now();
    expect(filterTasks("available", e, tasks).map((t) => t.title)).toEqual(["step 2"]);
  });

  it("the steps are the tasks without a section, then each section", () => {
    const e = flowEngine("sequential");
    e.sections.set("s", { id: "s", name: "S", project_id: "p", deleted_at: null, position: 1 });
    const tasks = [
      makeTask({ id: "t1", title: "loose", project_id: "p", position: 1 }),
      makeTask({ id: "s1", title: "in section 1", project_id: "p", section_id: "s", position: 1 }),
      makeTask({ id: "s2", title: "in section 2", project_id: "p", section_id: "s", position: 2 }),
    ];
    expect(filterTasks("available", e, tasks).map((t) => t.title)).toEqual(["loose"]);
    tasks[0].completed_at = Date.now();
    // The section follows the project (sequential): its tasks come one at a time.
    expect(filterTasks("available", e, tasks).map((t) => t.title)).toEqual(["in section 1"]);
    tasks[1].completed_at = Date.now();
    expect(filterTasks("available", e, tasks).map((t) => t.title)).toEqual(["in section 2"]);
  });

  it("a parallel section offers all its tasks when it is the current step", () => {
    const e = flowEngine("sequential");
    e.sections.set("s", {
      id: "s",
      name: "S",
      project_id: "p",
      deleted_at: null,
      position: 1,
      flow_mode: "parallel",
    });
    const tasks = [
      makeTask({ id: "s1", title: "in section 1", project_id: "p", section_id: "s", position: 1 }),
      makeTask({ id: "s2", title: "in section 2", project_id: "p", section_id: "s", position: 2 }),
    ];
    expect(filterTasks("available", e, tasks).map((t) => t.title)).toEqual([
      "in section 1",
      "in section 2",
    ]);
  });

  it("a sequential section in a parallel project offers one task and leaves the rest alone", () => {
    const e = flowEngine("parallel");
    e.sections.set("s", {
      id: "s",
      name: "S",
      project_id: "p",
      deleted_at: null,
      position: 1,
      flow_mode: "sequential",
    });
    const tasks = [
      makeTask({ id: "o", title: "other", project_id: "p", position: 1 }),
      makeTask({ id: "s1", title: "in section 1", project_id: "p", section_id: "s", position: 1 }),
      makeTask({ id: "s2", title: "in section 2", project_id: "p", section_id: "s", position: 2 }),
    ];
    expect(filterTasks("available", e, tasks).map((t) => t.title)).toEqual([
      "other",
      "in section 1",
    ]);
  });

  it("a task set to one at a time offers its subtasks in order", () => {
    const e = flowEngine("parallel");
    const tasks = [
      makeTask({ id: "p1", title: "parent", project_id: "p", flow_mode: "sequential", position: 1 }),
      makeTask({ id: "c1", title: "child 1", parent_id: "p1", project_id: "p", position: 1 }),
      makeTask({ id: "c2", title: "child 2", parent_id: "p1", project_id: "p", position: 2 }),
    ];
    expect(filterTasks("subtask & available", e, tasks).map((t) => t.title)).toEqual(["child 1"]);
  });

  it("a subtask of a waiting step waits too", () => {
    const e = flowEngine("sequential");
    const tasks = [
      makeTask({ id: "t1", title: "step 1", project_id: "p", position: 1 }),
      makeTask({ id: "t2", title: "step 2", project_id: "p", position: 2 }),
      makeTask({ id: "c", title: "child of step 2", parent_id: "t2", project_id: "p" }),
    ];
    expect(filterTasks("available", e, tasks).map((t) => t.title)).toEqual(["step 1"]);
  });

  it("une section archivee ne tient pas l'etape courante (B82)", () => {
    // Une section archivee est masquee a l'affichage : ses taches ne doivent
    // pas devenir l'etape courante du projet sequentiel et mettre les
    // sections actives en attente.
    const e = flowEngine("sequential");
    e.sections.set("old", {
      id: "old",
      name: "Archivee",
      project_id: "p",
      deleted_at: null,
      position: 1,
      archived_at: Date.now(),
    });
    e.sections.set("live", {
      id: "live",
      name: "Active",
      project_id: "p",
      deleted_at: null,
      position: 2,
    });
    const tasks = [
      makeTask({ id: "a", title: "dans l'archivee", project_id: "p", section_id: "old", position: 1 }),
      makeTask({ id: "b", title: "dans l'active", project_id: "p", section_id: "live", position: 1 }),
    ];
    expect(filterTasks("available", e, tasks).map((t) => t.title)).toEqual(["dans l'active"]);
  });

  it("a parked first step does not hold the sequence", () => {
    const e = flowEngine("sequential");
    const tasks = [
      makeTask({ id: "t1", title: "parked", project_id: "p", position: 1, start: "someday" }),
      makeTask({ id: "t2", title: "step 2", project_id: "p", position: 2 }),
      makeTask({ id: "t3", title: "step 3", project_id: "p", position: 3 }),
    ];
    // Someday never holds a sequence and never waits: step 2 is the current
    // step, step 3 still waits behind it.
    expect(filterTasks("available", e, tasks).map((t) => t.title)).toEqual(["step 2"]);
  });
});

describe("evaluateFilter - vocabulaire des filtres de l'app (API 1.32)", () => {
  function vocabEngine(): MockSyncEngine {
    const e = new MockSyncEngine();
    e.projects.set("work", { id: "work", name: "Work", parent_id: null, deleted_at: null });
    e.projects.set("home", {
      id: "home",
      name: "Home",
      parent_id: null,
      deleted_at: null,
      billable: true,
      workspace_id: "w1",
    });
    e.projects.set("zone", {
      id: "zone",
      name: "Zone",
      parent_id: null,
      deleted_at: null,
      flow_mode: "area",
      workspace_id: "w2",
    });
    e.projects.set("sub", {
      id: "sub",
      name: "Sub",
      parent_id: "zone",
      deleted_at: null,
      flow_mode: "parallel",
    });
    e.sections.set("s1", { id: "s1", name: "Live", project_id: "work", deleted_at: null });
    e.sections.set("s2", { id: "s2", name: "Gone", project_id: "work", deleted_at: Date.now() });
    e.sections.set("s3", { id: "s3", name: "Other", project_id: "home", deleted_at: null });
    e.workspaces = [
      { id: "w1", name: "Home" },
      { id: "w2", name: "Work", default: true },
    ];
    return e;
  }
  const engine = vocabEngine();

  it("origin / no origin / origin: value", () => {
    const tasks = [
      makeTask({ title: "github", origin: { kind: "issue", provider: "github" } }),
      makeTask({ title: "note", origin: { kind: "obsidian", id: "a.md", url: "obsidian://x" } }),
      makeTask({ title: "none" }),
    ];
    expect(filterTasks("origin", engine, tasks).map((t) => t.title)).toEqual(["github", "note"]);
    expect(filterTasks("no origin", engine, tasks).map((t) => t.title)).toEqual(["none"]);
    expect(filterTasks("origin: github", engine, tasks).map((t) => t.title)).toEqual(["github"]);
    // No provider: the kind is what origin: names.
    expect(filterTasks("origin: obsidian", engine, tasks).map((t) => t.title)).toEqual(["note"]);
    expect(filterTasks("origin: linear", engine, tasks)).toEqual([]);
  });

  it("notes / no notes", () => {
    const tasks = [
      makeTask({ title: "noted", description: "about the invoice" }),
      makeTask({ title: "blank", description: "   " }),
      makeTask({ title: "none" }),
    ];
    expect(filterTasks("notes", engine, tasks).map((t) => t.title)).toEqual(["noted"]);
    expect(filterTasks("no notes", engine, tasks).map((t) => t.title)).toEqual(["blank", "none"]);
  });

  it("energy / no energy", () => {
    const tasks = [
      makeTask({ title: "deep", energy: "deep" }),
      makeTask({ title: "none" }),
      makeTask({ title: "empty", energy: null }),
    ];
    expect(filterTasks("energy", engine, tasks).map((t) => t.title)).toEqual(["deep"]);
    expect(filterTasks("no energy", engine, tasks).map((t) => t.title)).toEqual(["none", "empty"]);
  });

  it("sector / no sector / sector: … / carried", () => {
    // Today is Saturday 2026-12-05: ISO week 2026-W49, December, Q4.
    const tasks = [
      makeTask({ title: "this week", sector: "2026-W49" }),
      makeTask({ title: "last week", sector: "2026-W48" }),
      makeTask({ title: "november", sector: "2026-11" }),
      makeTask({ title: "december", sector: "2026-12" }),
      makeTask({ title: "none", sector: "" }),
    ];
    expect(filterTasks("sector", engine, tasks).map((t) => t.title)).toEqual([
      "this week",
      "last week",
      "november",
      "december",
    ]);
    expect(filterTasks("no sector", engine, tasks).map((t) => t.title)).toEqual(["none"]);
    expect(filterTasks("sector: this week", engine, tasks).map((t) => t.title)).toEqual([
      "this week",
    ]);
    expect(filterTasks("sector: 2026-w48", engine, tasks).map((t) => t.title)).toEqual([
      "last week",
    ]);
    expect(filterTasks("sector: this month", engine, tasks).map((t) => t.title)).toEqual([
      "december",
    ]);
    // Carried over: the period ended before today's period of the same kind.
    expect(filterTasks("carried", engine, tasks).map((t) => t.title)).toEqual([
      "last week",
      "november",
    ]);
  });

  it("no section: never in one, or in a deleted or foreign section", () => {
    const tasks = [
      makeTask({ title: "live", project_id: "work", section_id: "s1" }),
      makeTask({ title: "deleted", project_id: "work", section_id: "s2" }),
      makeTask({ title: "other project", project_id: "work", section_id: "s3" }),
      makeTask({ title: "unknown", project_id: "work", section_id: "nope" }),
      makeTask({ title: "none", project_id: "work" }),
    ];
    expect(filterTasks("no section", engine, tasks).map((t) => t.title)).toEqual([
      "deleted",
      "other project",
      "unknown",
      "none",
    ]);
    // section: suit la meme regle : une section supprimee, d'un autre projet
    // ou inconnue n'est pas une section (B90). Elle repondait aux deux filtres.
    expect(filterTasks("section:Gone", engine, tasks)).toEqual([]);
    expect(filterTasks("section:Other", engine, tasks)).toEqual([]);
    expect(filterTasks("section:Live", engine, tasks).map((t) => t.title)).toEqual(["live"]);
  });

  it("billable: the task's own flag or its project's", () => {
    const tasks = [
      makeTask({ title: "own", project_id: "work", billable: true }),
      makeTask({ title: "by project", project_id: "home" }),
      makeTask({ title: "no", project_id: "work" }),
    ];
    expect(filterTasks("billable", engine, tasks).map((t) => t.title)).toEqual([
      "own",
      "by project",
    ]);
  });

  it("request / request: status (an empty or unknown status reads as open)", () => {
    const tasks = [
      makeTask({ title: "new", requester: { name: "Ada" }, request_status: "new" }),
      makeTask({ title: "empty status", requester: { name: "Ada" }, request_status: "" }),
      makeTask({ title: "odd status", requester: { name: "Ada" }, request_status: "weird" }),
      makeTask({ title: "closed", requester: { name: "Ada" }, request_status: "closed" }),
      makeTask({ title: "plain", request_status: "new" }),
    ];
    expect(filterTasks("request", engine, tasks).map((t) => t.title)).toEqual([
      "new",
      "empty status",
      "odd status",
      "closed",
    ]);
    expect(filterTasks("request: new", engine, tasks).map((t) => t.title)).toEqual(["new"]);
    expect(filterTasks("request: open", engine, tasks).map((t) => t.title)).toEqual([
      "empty status",
      "odd status",
    ]);
    expect(filterTasks("request: closed", engine, tasks).map((t) => t.title)).toEqual(["closed"]);
  });

  it("area: the task's own project is an area, not its parent", () => {
    const tasks = [
      makeTask({ title: "in area", project_id: "zone" }),
      makeTask({ title: "in its project", project_id: "sub" }),
      makeTask({ title: "inbox" }),
    ];
    expect(filterTasks("area", engine, tasks).map((t) => t.title)).toEqual(["in area"]);
  });

  it("workspace: by name, the project's workspace or the task's own", () => {
    const tasks = [
      makeTask({ title: "home project", project_id: "home" }),
      makeTask({ title: "work project", project_id: "zone" }),
      makeTask({ title: "own", workspace_id: "w1" }),
      makeTask({ title: "default" }),
    ];
    expect(filterTasks("workspace: Home", engine, tasks).map((t) => t.title)).toEqual([
      "home project",
      "own",
    ]);
    expect(filterTasks("workspace: Work", engine, tasks).map((t) => t.title)).toEqual([
      "work project",
      "default",
    ]);
    expect(filterTasks("workspace: nowhere", engine, tasks)).toEqual([]);
  });

  it("tracked and tracked occurrence", () => {
    const e = vocabEngine();
    const now = Date.now();
    const tasks = [
      makeTask({ id: "t1", title: "tracked" }),
      makeTask({ id: "t2", title: "untouched" }),
    ];
    e.timeEntries.set("e1", {
      id: "e1",
      task_id: "t1",
      started_at: now - 3 * 3600_000,
      ended_at: now - 2 * 3600_000,
    });
    // A running entry counts up to now.
    e.timeEntries.set("e2", {
      id: "e2",
      task_id: "t1",
      started_at: now - 30 * 60_000,
      ended_at: null,
    });
    expect(filterTasks("tracked", e, tasks).map((t) => t.title)).toEqual(["tracked"]);
    expect(filterTasks("tracked > 1h", e, tasks).map((t) => t.title)).toEqual(["tracked"]);
    expect(filterTasks("tracked > 2h", e, tasks)).toEqual([]);
    expect(filterTasks("tracked = 0", e, tasks).map((t) => t.title)).toEqual(["untouched"]);

    // The current occurrence starts at the last completion of the series.
    const series = makeTask({ id: "s", title: "series", recurrence: "daily" });
    const record = makeTask({
      id: "r",
      title: "record",
      series_id: "s",
      completed_at: now - 45 * 60_000,
    });
    const withRecord = [...tasks, series, record];
    e.timeEntries.set("e3", {
      id: "e3",
      task_id: "s",
      started_at: now - 4 * 3600_000,
      ended_at: now - 3 * 3600_000,
    });
    e.timeEntries.set("e4", {
      id: "e4",
      task_id: "s",
      started_at: now - 20 * 60_000,
      ended_at: null,
    });
    // "tracked" counts every entry of the series (1h + 20 min); "tracked
    // occurrence" only the current one (the 20 minutes since the completion).
    // A task that does not repeat counts them all in both ("tracked" = 1h30).
    expect(filterTasks("tracked > 1h", e, withRecord).map((t) => t.title)).toEqual([
      "tracked",
      "series",
    ]);
    expect(filterTasks("tracked occurrence > 1h", e, withRecord).map((t) => t.title)).toEqual([
      "tracked",
    ]);
    expect(
      filterTasks("tracked occurrence > 10m", e, withRecord).map((t) => t.title),
    ).toEqual(["tracked", "series"]);
  });

  it("custom fields: number, date, checkbox, text, multiple choice", () => {
    const e = vocabEngine();
    e.fields.set("f1", { id: "f1", name: "cost", type: "number", project_id: "work", deleted_at: null });
    e.fields.set("f2", { id: "f2", name: "Order date", type: "date", project_id: "work", deleted_at: null });
    e.fields.set("f3", { id: "f3", name: "paid", type: "checkbox", project_id: "work", deleted_at: null });
    e.fields.set("f4", { id: "f4", name: "client", type: "choice", project_id: "work", deleted_at: null });
    e.fields.set("f5", { id: "f5", name: "for", type: "choices", project_id: "work", deleted_at: null });
    const tasks = [
      makeTask({
        title: "expensive",
        project_id: "work",
        fields: { f1: 150, f2: "2026-12-04", f3: true, f4: "Acme", f5: "Anna\nBob" },
      }),
      makeTask({ title: "cheap", project_id: "work", fields: { f1: 50 } }),
      // Same values in another project: the fields do not apply there.
      makeTask({ title: "elsewhere", project_id: "home", fields: { f1: 500, f3: true } }),
    ];
    expect(filterTasks("cost > 100", e, tasks).map((t) => t.title)).toEqual(["expensive"]);
    expect(filterTasks("cost <= 100", e, tasks).map((t) => t.title)).toEqual(["cheap"]);
    expect(filterTasks('"Order date" <= friday', e, tasks).map((t) => t.title)).toEqual([
      "expensive",
    ]);
    expect(filterTasks("paid = true", e, tasks).map((t) => t.title)).toEqual(["expensive"]);
    // An unset box is unchecked.
    expect(filterTasks("paid = false", e, tasks).map((t) => t.title)).toEqual(["cheap"]);
    expect(filterTasks('client = "Acme"', e, tasks).map((t) => t.title)).toEqual(["expensive"]);
    expect(filterTasks("client = acme", e, tasks).map((t) => t.title)).toEqual(["expensive"]);
    expect(filterTasks("for = Anna", e, tasks).map((t) => t.title)).toEqual(["expensive"]);
    expect(filterTasks("for = Zoe", e, tasks)).toEqual([]);
    expect(filterTasks("no client", e, tasks).map((t) => t.title)).toEqual(["cheap"]);
    // A checkbox always holds a value (an unset box is unchecked): `no paid`
    // names none of them, whether the box was never ticked or unticked (B95).
    expect(filterTasks("no paid", e, tasks)).toEqual([]);
    // A name no project defines is not an error: it matches nothing.
    expect(filterTasks("no budget", e, tasks)).toEqual([]);
    expect(filterTasks("budget > 10", e, tasks)).toEqual([]);
  });

  it("no <case a cocher> ne distingue plus « jamais renseignee » de false (B95)", () => {
    const e = vocabEngine();
    e.fields.set("f3", { id: "f3", name: "paid", type: "checkbox", project_id: "work", deleted_at: null });
    const tasks = [
      makeTask({ title: "jamais coche", project_id: "work" }),
      makeTask({ title: "decoche", project_id: "work", fields: { f3: false } }),
      makeTask({ title: "coche", project_id: "work", fields: { f3: true } }),
    ];
    expect(filterTasks("no paid", e, tasks)).toEqual([]);
    // La valeur, elle, reste lisible : une case non renseignee est decochee.
    expect(filterTasks("paid = false", e, tasks).map((t) => t.title)).toEqual([
      "jamais coche",
      "decoche",
    ]);
    expect(filterTasks("paid = true", e, tasks).map((t) => t.title)).toEqual(["coche"]);
  });

  it("custom fields: a text-like value that looks like a number, a boolean or a date (B58)", () => {
    const e = vocabEngine();
    e.fields.set("f1", { id: "f1", name: "when", type: "choice", project_id: "work", deleted_at: null });
    e.fields.set("f2", { id: "f2", name: "ref", type: "text", project_id: "work", deleted_at: null });
    e.fields.set("f4", { id: "f4", name: "for", type: "choices", project_id: "work", deleted_at: null });
    const tasks = [
      makeTask({
        title: "values",
        project_id: "work",
        fields: { f1: "Today", f2: "2026-01-01", f4: "1\n2" },
      }),
    ];
    // La valeur est lue comme une date, mais le champ choix compare le texte
    // tape : « today » trouve l'option « Today ».
    expect(filterTasks("when = today", e, tasks).map((t) => t.title)).toEqual(["values"]);
    expect(filterTasks("ref = 2026-01-01", e, tasks).map((t) => t.title)).toEqual(["values"]);
    expect(filterTasks("for = 1", e, tasks).map((t) => t.title)).toEqual(["values"]);
    expect(filterTasks("when = tomorrow", e, tasks)).toEqual([]);
  });

  it("custom fields: workspace, global and parent-project definitions", () => {
    const e = vocabEngine();
    // A workspace field of w1 (Home), not the default workspace (w2).
    e.fields.set("w1f", { id: "w1f", name: "budget", type: "number", workspace_id: "w1", deleted_at: null });
    // A global field (`"*"`): every project of the account.
    e.fields.set("gf", { id: "gf", name: "owner", type: "text", workspace_id: "*", deleted_at: null });
    // A workspace field with no workspace id: the default workspace (w2).
    e.fields.set("df", { id: "df", name: "memo", type: "text", workspace_id: null, deleted_at: null });
    // A field of the Zone project: it reaches its sub-project `sub` too.
    e.fields.set("pf", { id: "pf", name: "phase", type: "text", project_id: "zone", deleted_at: null });
    const tasks = [
      makeTask({ title: "home valued", project_id: "home", fields: { w1f: 50, gf: "Anna", df: "x" } }),
      makeTask({ title: "home empty", project_id: "home" }),
      makeTask({ title: "work valued", project_id: "work", fields: { w1f: 999, gf: "Zoe", df: "default" } }),
      makeTask({ title: "sub valued", project_id: "sub", fields: { pf: "plan" } }),
      // A task without a project has no custom fields.
      makeTask({ title: "inbox", project_id: null, fields: { gf: "Anna" } }),
    ];
    // budget is a field of workspace w1: only the Home project's tasks count.
    expect(filterTasks("budget > 10", e, tasks).map((t) => t.title)).toEqual(["home valued"]);
    expect(filterTasks("no budget", e, tasks).map((t) => t.title)).toEqual(["home empty"]);
    // owner is global: every project's task counts, the inbox task does not.
    expect(filterTasks("owner = Anna", e, tasks).map((t) => t.title)).toEqual(["home valued"]);
    expect(filterTasks("owner = Zoe", e, tasks).map((t) => t.title)).toEqual(["work valued"]);
    // memo belongs to the default workspace: Work and the Zone sub-project.
    expect(filterTasks("memo = default", e, tasks).map((t) => t.title)).toEqual(["work valued"]);
    expect(filterTasks("no memo", e, tasks).map((t) => t.title)).toEqual(["sub valued"]);
    // phase is Zone's own field: its sub-project's task counts, the others do not.
    expect(filterTasks("phase = plan", e, tasks).map((t) => t.title)).toEqual(["sub valued"]);
    expect(filterTasks("no phase", e, tasks)).toEqual([]);
  });
});
