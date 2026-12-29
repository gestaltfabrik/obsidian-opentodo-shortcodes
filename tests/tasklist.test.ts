import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import {
  selectTasks,
  pageTasks,
  pageRows,
  rowState,
  splitRoots,
  subtaskCounts,
  filterPinsProject,
  sectionHeaderText,
  SelectionMemo,
} from "../src/tasklist";
import type { SelectionOptions } from "../src/tasklist";
import { parseFilter } from "../src/filter/parser";
import { MockSyncEngine, makeTask, makeLabel } from "./helpers";
import type { Task } from "../src/types";

// Freeze "today" at Saturday 2026-12-05, 12:00 local - fake timers mock
// both Date.now() and new Date(), which the source code uses.
beforeAll(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 5, 12, 0, 0) });
});

afterAll(() => {
  vi.useRealTimers();
});

const TODAY = "2026-12-05";

const baseOpts: SelectionOptions = {
  includeCompleted: false,
  subtasks: false,
  sortMode: null,
  sortDesc: false,
};

function select(tasks: Task[], query: string, opts: Partial<SelectionOptions> = {}) {
  const engine = new MockSyncEngine();
  for (const task of tasks) engine.tasks.set(task.id, task);
  return selectTasks(tasks, parseFilter(query), engine, { ...baseOpts, ...opts });
}

const titles = (tasks: { title: string }[]) => tasks.map((t) => t.title);

describe("selectTasks", () => {
  it("keeps the tasks the filter matches", () => {
    const tasks = [
      makeTask({ title: "urgent one", priority: 1 }),
      makeTask({ title: "later one", priority: 4 }),
    ];
    expect(titles(select(tasks, "p1"))).toEqual(["urgent one"]);
  });

  it("drops subtasks when the filter does not mention them", () => {
    const parent = makeTask({ title: "parent" });
    const child = makeTask({ title: "child", parent_id: parent.id });
    expect(titles(select([parent, child], "open"))).toEqual(["parent"]);
  });

  it("keeps the subtasks a filter explicitly targets", () => {
    const parent = makeTask({ title: "parent" });
    const child = makeTask({ title: "child", parent_id: parent.id });
    expect(titles(select([parent, child], "subtask"))).toEqual(["child"]);
  });

  it("adds the live subtasks of the matched tasks with the subtasks option", () => {
    const parent = makeTask({ title: "parent", priority: 1 });
    const child = makeTask({ title: "child", parent_id: parent.id, priority: 4 });
    const deleted = makeTask({
      title: "deleted child",
      parent_id: parent.id,
      deleted_at: Date.now(),
    });
    // A skipped habit record is hidden like a deleted row, and the subtask
    // expansion reads the whole account without asking the filter (API 1.32).
    const skipped = makeTask({
      title: "skipped record",
      parent_id: parent.id,
      completed_at: Date.now(),
      skipped: true,
    });
    const other = makeTask({ title: "unrelated", priority: 4 });

    const out = select([parent, child, deleted, skipped, other], "p1", { subtasks: true });
    expect(titles(out)).toEqual(["parent", "child"]);
  });

  it("does not add a subtask the filter already kept", () => {
    // `subtask` keeps the children; the `subtasks` option then adds the
    // children of what is listed. Before, the already listed child came back
    // a second time: A > B > C gave B, C, C.
    const a = makeTask({ title: "A" });
    const b = makeTask({ title: "B", parent_id: a.id });
    const c = makeTask({ title: "C", parent_id: b.id });
    expect(titles(select([a, b, c], "subtask", { subtasks: true }))).toEqual(["B", "C"]);
  });

  it("does not add the subtasks of a task the filter did not match", () => {
    const parent = makeTask({ title: "parent", priority: 1 });
    const other = makeTask({ title: "other", priority: 2 });
    const child = makeTask({ title: "child of other", parent_id: other.id });

    expect(titles(select([parent, other, child], "p1", { subtasks: true }))).toEqual(["parent"]);
  });

  it("sorts an out-of-range priority with P4, the way it is drawn (B57)", () => {
    const tasks = [
      makeTask({ title: "zero", priority: 0 }),
      makeTask({ title: "one", priority: 1 }),
      makeTask({ title: "nine", priority: 9 }),
    ];
    expect(titles(select(tasks, "open"))).toEqual(["one", "zero", "nine"]);
  });

  it("the subtasks option hides the rows the filter would hide (B63)", () => {
    const engine = new MockSyncEngine();
    engine.projects.set("p1", { id: "p1", name: "Work", parent_id: null, deleted_at: null });
    engine.projects.set("p2", {
      id: "p2",
      name: "Old",
      parent_id: null,
      deleted_at: null,
      archived: true,
    });
    engine.sections.set("s1", {
      id: "s1",
      name: "Old section",
      project_id: "p1",
      deleted_at: null,
      archived_at: 1,
    });
    const parent = makeTask({ title: "parent", project_id: "p1", priority: 1 });
    const open = makeTask({ title: "open child", parent_id: parent.id, project_id: "p1" });
    const done = makeTask({
      title: "done child",
      parent_id: parent.id,
      project_id: "p1",
      completed_at: 1,
    });
    const graduated = makeTask({
      title: "graduated child",
      parent_id: parent.id,
      project_id: "p1",
      habit: true,
      habit_graduated_at: 1,
    });
    const archivedSection = makeTask({
      title: "archived section child",
      parent_id: parent.id,
      project_id: "p1",
      section_id: "s1",
    });
    const archivedProject = makeTask({
      title: "archived project child",
      parent_id: parent.id,
      project_id: "p2",
    });
    const tasks = [parent, open, done, graduated, archivedSection, archivedProject];
    for (const t of tasks) engine.tasks.set(t.id, t);

    const withSubtasks = { ...baseOpts, subtasks: true };
    expect(titles(selectTasks(tasks, parseFilter("p1"), engine, withSubtasks))).toEqual([
      "parent",
      "open child",
    ]);
    // `show: completed` les fait revenir ; les autres restent caches.
    const withDone = { ...baseOpts, subtasks: true, includeCompleted: true };
    expect(titles(selectTasks(tasks, parseFilter("p1"), engine, withDone))).toEqual([
      "parent",
      "open child",
      "done child",
    ]);
  });

  it("sorts by priority, then due date, by default", () => {
    const tasks = [
      makeTask({ title: "p3", priority: 3 }),
      makeTask({ title: "p1 late", priority: 1, due: { date: "2026-12-20" } }),
      makeTask({ title: "p1 soon", priority: 1, due: { date: "2026-12-06" } }),
      makeTask({ title: "p1 no due", priority: 1 }),
    ];
    expect(titles(select(tasks, "open"))).toEqual(["p1 soon", "p1 late", "p1 no due", "p3"]);
  });

  it("sorts by due date, created, or title when asked", () => {
    const a = makeTask({ title: "b task", priority: 3, due: { date: "2026-12-09" }, created_at: 200 });
    const b = makeTask({ title: "a task", priority: 1, due: { date: "2026-12-07" }, created_at: 100 });
    const c = makeTask({ title: "c task", priority: 2, created_at: 300 });

    expect(titles(select([a, b, c], "open", { sortMode: "due" }))).toEqual([
      "a task",
      "b task",
      "c task",
    ]);
    expect(titles(select([a, b, c], "open", { sortMode: "created" }))).toEqual([
      "a task",
      "b task",
      "c task",
    ]);
    expect(titles(select([a, b, c], "open", { sortMode: "title" }))).toEqual([
      "a task",
      "b task",
      "c task",
    ]);
  });

  it("reverses the order with sortDesc", () => {
    const tasks = [
      makeTask({ title: "p1 first", priority: 1 }),
      makeTask({ title: "p4 last", priority: 4 }),
    ];
    expect(titles(select(tasks, "open", { sortDesc: true }))).toEqual(["p4 last", "p1 first"]);
  });

  it("puts completed tasks after the open ones", () => {
    // `!subtask` matches every root task, done or not: the completed one
    // stays listed because of includeCompleted, and is sorted last.
    const tasks = [
      makeTask({ title: "done", priority: 1, completed_at: Date.now() }),
      makeTask({ title: "open", priority: 4 }),
    ];
    expect(titles(select(tasks, "!subtask", { includeCompleted: true }))).toEqual([
      "open",
      "done",
    ]);
  });

  it("hides completed tasks unless the option or the filter asks for them", () => {
    const tasks = [
      makeTask({ title: "done", completed_at: Date.now() }),
      makeTask({ title: "open" }),
    ];
    expect(titles(select(tasks, "open"))).toEqual(["open"]);
    expect(titles(select(tasks, "completed"))).toEqual(["done"]);
  });

  it("hides the tasks of a trashed project", () => {
    const tasks = [makeTask({ title: "orphan", project_id: "proj-gone" })];
    expect(select(tasks, "open")).toEqual([]);
  });
});

describe("pageTasks", () => {
  const items = ["a", "b", "c", "d", "e"];

  it("shows everything when neither limit nor more is set", () => {
    const page = pageTasks(items, { limit: null, more: null, visible: 0 });
    expect(page.display).toEqual(items);
    expect(page.showMore).toBe(false);
    expect(page.remaining).toBe(0);
  });

  it("caps the list at limit, without a more button", () => {
    const page = pageTasks(items, { limit: 2, more: null, visible: 0 });
    expect(page.display).toEqual(["a", "b"]);
    expect(page.showMore).toBe(false);
    expect(page.remaining).toBe(3);
  });

  it("starts at `more` rows and counts what is left", () => {
    const page = pageTasks(items, { limit: null, more: 2, visible: 0 });
    expect(page.display).toEqual(["a", "b"]);
    expect(page.showMore).toBe(true);
    expect(page.visible).toBe(2);
    expect(page.remaining).toBe(3);
  });

  it("grows by the visible count carried from the previous render", () => {
    const page = pageTasks(items, { limit: null, more: 2, visible: 4 });
    expect(page.display).toEqual(["a", "b", "c", "d"]);
    expect(page.showMore).toBe(true);
    expect(page.visible).toBe(4);
    expect(page.remaining).toBe(1);
  });

  it("hides the more button once everything is visible", () => {
    const page = pageTasks(items, { limit: null, more: 2, visible: 5 });
    expect(page.display).toEqual(items);
    expect(page.showMore).toBe(false);
    expect(page.remaining).toBe(0);
  });

  it("never asks for a more button when the list is shorter than the step", () => {
    const page = pageTasks(["a", "b"], { limit: null, more: 5, visible: 0 });
    expect(page.display).toEqual(["a", "b"]);
    expect(page.showMore).toBe(false);
    expect(page.visible).toBe(5);
    expect(page.remaining).toBe(0);
  });

  it("gives limit precedence over more when both are set", () => {
    const page = pageTasks(items, { limit: 1, more: 2, visible: 0 });
    expect(page.display).toEqual(["a"]);
    expect(page.showMore).toBe(false);
  });

  it("works on an empty list", () => {
    const page = pageTasks([], { limit: null, more: 2, visible: 0 });
    expect(page.display).toEqual([]);
    expect(page.showMore).toBe(false);
    expect(page.remaining).toBe(0);
    expect(page.next).toBe(0);
  });

  it("lit more: 0 comme l'absence de more : tout est affiche, sans bouton (B85)", () => {
    // Zero laissait la liste vide, le bouton visible et un pas de zero : le
    // clic n'ajoutait jamais rien.
    const page = pageTasks(items, { limit: null, more: 0, visible: 0 });
    expect(page.display).toEqual(items);
    expect(page.showMore).toBe(false);
    expect(page.remaining).toBe(0);
    expect(page.next).toBe(0);
  });

  it("tells what a click on show more reveals: the step, capped by what is left", () => {
    // A click adds `next`: the step, capped by what is left. The button
    // announces `remaining` (see the renderer).
    const first = pageTasks(items, { limit: null, more: 2, visible: 2 });
    expect(first.remaining).toBe(3);
    expect(first.next).toBe(2);

    // One row left: the label says 1, the click adds 1.
    const tail = pageTasks(items, { limit: null, more: 2, visible: 4 });
    expect(tail.remaining).toBe(1);
    expect(tail.next).toBe(1);

    // Nothing left to reveal, and no button: `next` is 0.
    expect(pageTasks(items, { limit: null, more: 2, visible: 5 }).next).toBe(0);
    expect(pageTasks(items, { limit: 2, more: null, visible: 0 }).next).toBe(0);
    expect(pageTasks(items, { limit: null, more: null, visible: 0 }).next).toBe(0);
  });
});

describe("pageRows (B84)", () => {
  const root = (id: string, title: string) => makeTask({ id, title });
  const roots = [root("r1", "Père"), root("r2", "Autre")];
  const children = new Map<string, Task[]>([
    ["r1", [root("c1", "Enfant 1"), root("c2", "Enfant 2")]],
  ]);
  const shown = (paged: ReturnType<typeof pageRows>) =>
    paged.roots.map((r) => r.title)
      .concat((paged.children.get("r1") ?? []).map((c) => c.title));

  it("compte les sous-taches dans limit, comme le rendu liste", () => {
    // limit: 1 ne montre que le parent : la sous-tache n'est plus dessinee
    // en plus du parent retenu, et le reste est annonce.
    const one = pageRows(roots, children, { limit: 1, more: null, visible: 0 });
    expect(shown(one)).toEqual(["Père"]);
    expect(one.page.remaining).toBe(3);

    // limit: 2 montre le parent et une sous-tache.
    const two = pageRows(roots, children, { limit: 2, more: null, visible: 0 });
    expect(shown(two)).toEqual(["Père", "Enfant 1"]);
    expect(two.page.remaining).toBe(2);

    // limit: 3 ajoute la seconde sous-tache.
    const three = pageRows(roots, children, { limit: 3, more: null, visible: 0 });
    expect(shown(three)).toEqual(["Père", "Enfant 1", "Enfant 2"]);
    expect(three.page.remaining).toBe(1);
  });

  it("compte les lignes pour more : le bouton annonce ce qu'un clic revele", () => {
    const first = pageRows(roots, children, { limit: null, more: 2, visible: 0 });
    expect(shown(first)).toEqual(["Père", "Enfant 1"]);
    expect(first.page.showMore).toBe(true);
    expect(first.page.remaining).toBe(2);
    expect(first.page.next).toBe(2);

    // Le clic suivant (visible = 4) montre le parent, ses deux sous-taches
    // et le second parent : les quatre lignes du groupe.
    const second = pageRows(roots, children, { limit: null, more: 2, visible: 4 });
    expect(second.roots.map((r) => r.title)).toEqual(["Père", "Autre"]);
    expect((second.children.get("r1") ?? []).map((c) => c.title)).toEqual([
      "Enfant 1",
      "Enfant 2",
    ]);
    expect(second.page.showMore).toBe(false);
  });

  it("sans limite ni more, laisse le groupe tel quel", () => {
    const all = pageRows(roots, children, { limit: null, more: null, visible: 0 });
    expect(all.roots.map((r) => r.title)).toEqual(["Père", "Autre"]);
    expect((all.children.get("r1") ?? []).map((c) => c.title)).toEqual([
      "Enfant 1",
      "Enfant 2",
    ]);
    expect(all.page.showMore).toBe(false);
  });
});

describe("filterPinsProject", () => {
  it("recognises a project that pins the whole filter", () => {
    expect(filterPinsProject(parseFilter("#Work"))).toBe(true);
    expect(filterPinsProject(parseFilter("##Work"))).toBe(true);
    expect(filterPinsProject(parseFilter("open & #Work"))).toBe(true);
    expect(filterPinsProject(parseFilter("(#Work & p1) | (#Work & p2)"))).toBe(true);
    // Same project twice, whatever the case it was typed in.
    expect(filterPinsProject(parseFilter("#work | #WORK"))).toBe(true);
  });

  it("does not pin when a branch leaves other projects in", () => {
    // `#Work | today` and `#Work | #Perso` both show tasks of other projects:
    // their sections can share a name with Work's, so the header needs the
    // project. Only the two sides naming the same project pin the block.
    expect(filterPinsProject(parseFilter("today | #Work"))).toBe(false);
    expect(filterPinsProject(parseFilter("#Work | #Perso"))).toBe(false);
    expect(filterPinsProject(parseFilter("open & (#Work | today)"))).toBe(false);
  });

  it("does not take a negated project for a project filter", () => {
    // !#Work leaves every other project in the block: sections can still come
    // from several projects.
    expect(filterPinsProject(parseFilter("!#Work"))).toBe(false);
    expect(filterPinsProject(parseFilter("open & !#Work"))).toBe(false);
  });

  it("is false when the filter names no project", () => {
    expect(filterPinsProject(parseFilter("open"))).toBe(false);
    expect(filterPinsProject(parseFilter("@urgent & today"))).toBe(false);
    expect(filterPinsProject(parseFilter("section:Today"))).toBe(false);
  });

  it("ne prend pas un joker projet pour un projet unique (B86)", () => {
    // #* et #Work* couvrent plusieurs projets : leurs sections peuvent porter
    // le meme nom, l'en-tete doit garder le nom du projet.
    expect(filterPinsProject(parseFilter("#*"))).toBe(false);
    expect(filterPinsProject(parseFilter("#Work*"))).toBe(false);
    expect(filterPinsProject(parseFilter("#* & open"))).toBe(false);
    expect(filterPinsProject(parseFilter("#* | #Work"))).toBe(false);
    // Une etoile echappee est un caractere du nom, pas un joker.
    expect(filterPinsProject(parseFilter("#Work\\*x"))).toBe(true);
  });
});

describe("sectionHeaderText", () => {
  it("prefixes the section with its project when the block is not pinned", () => {
    // Two projects can each have a "This week" section.
    expect(sectionHeaderText("This week", "Work", false)).toBe("Work / This week");
    expect(sectionHeaderText("Today", "Maison", false)).toBe("Maison / Today");
  });

  it("keeps the section name alone when the block names a project", () => {
    expect(sectionHeaderText("This week", "Work", true)).toBe("This week");
  });

  it("keeps the section name alone when there is no project name", () => {
    expect(sectionHeaderText("Inbox", null, false)).toBe("Inbox");
  });
});

describe("splitRoots", () => {
  it("indents a subtask under its parent when the parent is a root", () => {
    const parent = makeTask({ title: "parent" });
    const child = makeTask({ title: "child", parent_id: parent.id });
    const { roots, children } = splitRoots([parent, child], true);

    expect(titles(roots)).toEqual(["parent"]);
    expect(titles(children.get(parent.id) ?? [])).toEqual(["child"]);
  });

  it("keeps a subtask whose parent is not a root as a root of its own", () => {
    const orphan = makeTask({ title: "orphan", parent_id: "missing-parent" });
    const other = makeTask({ title: "other" });
    const { roots, children } = splitRoots([other, orphan], true);

    expect(titles(roots)).toEqual(["other", "orphan"]);
    expect(children.size).toBe(0);
  });

  it("flattens a grandchild to a root", () => {
    const parent = makeTask({ title: "parent" });
    const child = makeTask({ title: "child", parent_id: parent.id });
    const grandchild = makeTask({ title: "grandchild", parent_id: child.id });
    const { roots, children } = splitRoots([parent, child, grandchild], true);

    expect(titles(roots)).toEqual(["parent", "grandchild"]);
    expect(titles(children.get(parent.id) ?? [])).toEqual(["child"]);
  });

  it("flattens everything when the subtasks option is off", () => {
    const parent = makeTask({ title: "parent" });
    const child = makeTask({ title: "child", parent_id: parent.id });
    const { roots, children } = splitRoots([parent, child], false);

    expect(titles(roots)).toEqual(["parent", "child"]);
    expect(children.size).toBe(0);
  });

  it("keeps the subtasks of one parent in the list's order", () => {
    const parent = makeTask({ title: "parent" });
    const b = makeTask({ title: "b", parent_id: parent.id });
    const a = makeTask({ title: "a", parent_id: parent.id });
    const { children } = splitRoots([parent, b, a], true);

    expect(titles(children.get(parent.id) ?? [])).toEqual(["b", "a"]);
  });
});

describe("subtaskCounts", () => {
  it("counts the live subtasks of every parent, done or not", () => {
    const parent = makeTask({ title: "parent" });
    const other = makeTask({ title: "other parent" });
    const tasks = [
      parent,
      other,
      makeTask({ title: "a", parent_id: parent.id }),
      makeTask({ title: "b", parent_id: parent.id, completed_at: Date.now() }),
      makeTask({ title: "c", parent_id: parent.id, completed_at: Date.now() }),
      makeTask({ title: "d", parent_id: other.id }),
    ];
    const counts = subtaskCounts(tasks);
    expect(counts.get(parent.id)).toEqual({ done: 2, total: 3 });
    expect(counts.get(other.id)).toEqual({ done: 0, total: 1 });
  });

  it("ignores deleted subtasks and tasks without a parent", () => {
    const parent = makeTask({ title: "parent" });
    const tasks = [
      parent,
      makeTask({ title: "gone", parent_id: parent.id, deleted_at: Date.now() }),
      // A skipped habit record is not a task of the list (API 1.32).
      makeTask({ title: "skipped", parent_id: parent.id, skipped: true }),
      makeTask({ title: "orphan", parent_id: "missing-parent" }),
    ];
    const counts = subtaskCounts(tasks);
    expect(counts.has(parent.id)).toBe(false);
    // An orphan subtask still counts for the parent id it points at (the
    // parent is simply not in the account).
    expect(counts.get("missing-parent")).toEqual({ done: 0, total: 1 });
  });

  it("returns no entry for a task without subtasks", () => {
    const task = makeTask({ title: "alone" });
    expect(subtaskCounts([task]).size).toBe(0);
  });
});

describe("rowState", () => {
  it("a plain open task has no class beyond ot-task and no metadata line", () => {
    const state = rowState(makeTask({ title: "plain" }), { today: TODAY });
    expect(state.classes).toEqual([]);
    expect(state.priority).toBe(4);
    expect(state.pending).toBe(false);
    expect(state.queued).toBe(false);
    expect(state.hasMeta).toBe(false);
    expect(state.subtaskBadge).toBeNull();
    expect(state.subtaskProgress).toBeNull();
  });

  it("marks a subtask and a task with children", () => {
    const task = makeTask({ title: "t" });
    expect(rowState(task, { today: TODAY, depth: 1 }).classes).toEqual(["ot-task--subtask"]);
    expect(rowState(task, { today: TODAY, hasChildren: true }).classes).toEqual([
      "ot-task--has-subtasks",
    ]);
    expect(rowState(task, { today: TODAY, hasChildren: true }).hasMeta).toBe(true);
  });

  it("shows the subtask badge even when the subtasks are not listed", () => {
    // The `subtasks` option is off: no `ot-task--has-subtasks` class (the row
    // keeps its border, there is no subtask group below it), but the count
    // comes from the account and the metadata line is drawn for it.
    const hidden = rowState(makeTask({ title: "parent" }), {
      today: TODAY,
      subtasks: { done: 0, total: 3 },
    });
    expect(hidden.classes).toEqual([]);
    expect(hidden.subtaskBadge).toBe("0/3");
    expect(hidden.subtaskProgress).toBe(0);
    expect(hidden.hasMeta).toBe(true);

    const listed = rowState(makeTask({ title: "parent" }), {
      today: TODAY,
      hasChildren: true,
      subtasks: { done: 2, total: 3 },
    });
    expect(listed.classes).toEqual(["ot-task--has-subtasks"]);
    expect(listed.subtaskBadge).toBe("2/3");
    expect(listed.subtaskProgress).toBeCloseTo(2 / 3);
  });

  it("gives the done share the ring is filled up to", () => {
    const task = makeTask({ title: "parent" });
    const shares: Array<[number, number, number]> = [
      [1, 4, 0.25],
      [3, 4, 0.75],
      [4, 4, 1],
    ];
    for (const [done, total, expected] of shares) {
      const state = rowState(task, { today: TODAY, subtasks: { done, total } });
      expect(state.subtaskBadge).toBe(`${done}/${total}`);
      expect(state.subtaskProgress).toBeCloseTo(expected);
    }
  });

  it("has no badge for an empty count", () => {
    const state = rowState(makeTask({ title: "t" }), {
      today: TODAY,
      subtasks: { done: 0, total: 0 },
    });
    expect(state.subtaskBadge).toBeNull();
    expect(state.subtaskProgress).toBeNull();
    expect(state.hasMeta).toBe(false);
  });

  it("marks a done task, and never as overdue", () => {
    const done = makeTask({
      title: "done",
      completed_at: Date.now(),
      due: { date: "2026-01-01" },
    });
    const state = rowState(done, { today: TODAY });
    expect(state.classes).toEqual(["ot-task--done"]);
  });

  it("marks overdue and due-today dates, not future ones", () => {
    const overdue = makeTask({ title: "late", due: { date: "2026-12-04" } });
    const dueToday = makeTask({ title: "now", due: { date: TODAY } });
    const future = makeTask({ title: "later", due: { date: "2026-12-20" } });

    expect(rowState(overdue, { today: TODAY }).classes).toEqual(["ot-task--overdue"]);
    expect(rowState(dueToday, { today: TODAY }).classes).toEqual(["ot-task--due-today"]);
    expect(rowState(future, { today: TODAY }).classes).toEqual([]);
  });

  it("shows the waiting badge for a queued creation and for queued changes", () => {
    const created = rowState(makeTask({ title: "queued creation", pending: true }), {
      today: TODAY,
    });
    expect(created.classes).toEqual(["ot-task--pending"]);
    expect(created.pending).toBe(true);
    expect(created.queued).toBe(true);

    const edited = rowState(makeTask({ title: "queued edit", queued: true }), { today: TODAY });
    expect(edited.classes).toEqual(["ot-task--pending"]);
    expect(edited.pending).toBe(false);
    expect(edited.queued).toBe(true);
  });

  it("has a metadata line for a priority, a project, labels or a recurrence", () => {
    expect(rowState(makeTask({ title: "p1", priority: 1 }), { today: TODAY }).hasMeta).toBe(true);
    expect(rowState(makeTask({ title: "proj", project_id: "p1" }), { today: TODAY }).hasMeta).toBe(true);
    expect(rowState(makeTask({ title: "lab", labels: ["l1"] }), { today: TODAY }).hasMeta).toBe(true);
    expect(rowState(makeTask({ title: "rec", recurrence: { freq: "daily" } as never }), {
      today: TODAY,
    }).hasMeta).toBe(true);
    expect(rowState(makeTask({ title: "habit", habit: true }), { today: TODAY }).hasMeta).toBe(true);
    expect(rowState(makeTask({ title: "due", due: { date: "2026-12-20" } }), { today: TODAY }).hasMeta).toBe(true);
  });

  it("keeps the priority, defaulting to P4", () => {
    expect(rowState(makeTask({ title: "t", priority: 2 }), { today: TODAY }).priority).toBe(2);
    expect(rowState(makeTask({ title: "t", priority: undefined }), { today: TODAY }).priority).toBe(4);
  });

  it("reads a priority outside 1-4 as the default P4", () => {
    // A 0 came out as "P0" (a CSS class with no rule at all) and 7 gave an
    // empty metadata line for a task with nothing else to show.
    for (const value of [0, 7, -1, 5]) {
      const state = rowState(makeTask({ title: "t", priority: value }), { today: TODAY });
      expect(state.priority).toBe(4);
      expect(state.classes).toEqual([]);
      expect(state.hasMeta).toBe(false);
    }
  });

  it("labels do not need the label entity to be known", () => {
    const engine = new MockSyncEngine();
    const label = makeLabel({ name: "urgent" });
    engine.labels.set(label.id, label);
    const task = makeTask({ title: "t", labels: [label.id] });
    expect(rowState(task, { today: TODAY }).hasMeta).toBe(true);
  });
});

describe("SelectionMemo", () => {
  /** A compute closure that counts how many times it really ran. */
  function counter() {
    let runs = 0;
    const compute = () => {
      runs++;
      return [makeTask({ title: `run ${runs}` })];
    };
    return { compute, runs: () => runs };
  }

  it("computes once while the store version and the day stay the same", () => {
    const memo = new SelectionMemo();
    const c = counter();
    const first = memo.select({ version: 3, today: TODAY }, c.compute);
    const second = memo.select({ version: 3, today: TODAY }, c.compute);
    expect(c.runs()).toBe(1);
    expect(second).toBe(first);
  });

  it("recomputes when the store version moves", () => {
    const memo = new SelectionMemo();
    const c = counter();
    memo.select({ version: 3, today: TODAY }, c.compute);
    memo.select({ version: 4, today: TODAY }, c.compute);
    expect(c.runs()).toBe(2);
  });

  it("recomputes when the day changes under the same version", () => {
    // A filter resolving "today" must not keep yesterday's answer.
    const memo = new SelectionMemo();
    const c = counter();
    memo.select({ version: 3, today: TODAY }, c.compute);
    memo.select({ version: 3, today: "2026-12-06" }, c.compute);
    expect(c.runs()).toBe(2);
  });

  it("recomputes after invalidate(), even with the same key", () => {
    // setEngine(): the new store's version means nothing on the old memo.
    const memo = new SelectionMemo();
    const c = counter();
    memo.select({ version: 3, today: TODAY }, c.compute);
    memo.invalidate();
    memo.select({ version: 3, today: TODAY }, c.compute);
    expect(c.runs()).toBe(2);
  });

  it("does not chain two different days as if they were the same", () => {
    const memo = new SelectionMemo();
    const c = counter();
    memo.select({ version: 1, today: TODAY }, c.compute);
    memo.select({ version: 2, today: TODAY }, c.compute);
    memo.select({ version: 1, today: TODAY }, c.compute);
    // Coming back to an older version is a change too (the key is compared
    // for equality, not ordered): recomputed, then memoized again.
    expect(c.runs()).toBe(3);
  });
});
