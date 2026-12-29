import type { Task, DueDate } from "./types";
import type { FilterNode } from "./filter/parser";
import type { SyncStore } from "./sync";
import type { SortMode } from "./blockoptions";
import {
  evaluateFilter,
  filterMentionsCompleted,
  isVisibleTask,
  isWildcardPattern,
} from "./filter/evaluator";

/**
 * What a block shows: which tasks its filter selects, in which order, how
 * many rows are visible, and what state each row is drawn in.
 *
 * Pure decisions pulled out of the renderer, kept free of Obsidian imports so
 * they can be unit-tested directly (same rule as blockoptions.ts and
 * grouping.ts). The renderer builds the DOM from what these return.
 */

export interface SelectionOptions {
  /** Include completed tasks even though the filter doesn't mention them. */
  includeCompleted: boolean;
  /** Add the subtasks of the matched tasks and indent them (`subtasks`). */
  subtasks: boolean;
  sortMode: SortMode | null;
  sortDesc: boolean;
}

function filterMentionsSubtasks(node: FilterNode): boolean {
  switch (node.type) {
    case "keyword":
      return node.name === "subtask";
    case "and":
    case "or":
      return filterMentionsSubtasks(node.left) || filterMentionsSubtasks(node.right);
    case "not":
      return filterMentionsSubtasks(node.child);
    default:
      return false;
  }
}

/**
 * Filter + subtask expansion + sort.
 *
 * By default only root tasks are listed; but if the filter explicitly targets
 * subtasks, they are not stripped out. With `subtasks` on, the live subtasks
 * of the matched tasks are added (they are indented under their parent by the
 * section grouping and the flat list).
 */
export function selectTasks(
  allTasks: Task[],
  filter: FilterNode,
  engine: SyncStore,
  opts: SelectionOptions,
): Task[] {
  let matched = evaluateFilter(filter, allTasks, engine, {
    includeCompleted: opts.includeCompleted,
  });

  if (!filterMentionsSubtasks(filter)) {
    matched = matched.filter((t) => !t.parent_id);
  }

  if (opts.subtasks) {
    const matchedIds = new Set(matched.map((t) => t.id));
    // The expansion reads the whole account without asking the filter, so it
    // asks the rule the filter would have applied (`isVisibleTask`): a
    // deleted row, a skipped habit record, a graduated habit, a task of an
    // archived section or project, and a completed subtask unless the filter
    // or `show: completed` asks for completed rows, stay hidden.
    const includeCompleted = opts.includeCompleted || filterMentionsCompleted(filter);
    // A subtask the filter already kept (a filter naming `subtask`, or one
    // matching both a parent and its child) must not be added a second time:
    // the block would list it twice and count it twice.
    const subtasks = allTasks.filter(
      (t) =>
        t.parent_id
        && matchedIds.has(t.parent_id)
        && !matchedIds.has(t.id)
        && isVisibleTask(t, engine, includeCompleted),
    );
    matched = [...matched, ...subtasks];
  }

  matched.sort((a, b) => {
    if (a.completed_at && !b.completed_at) return 1;
    if (!a.completed_at && b.completed_at) return -1;

    let cmp = 0;
    switch (opts.sortMode) {
      case "due":
        if (a.due && b.due) cmp = a.due.date.localeCompare(b.due.date);
        else if (a.due && !b.due) cmp = -1;
        else if (!a.due && b.due) cmp = 1;
        break;
      case "created":
        cmp = a.created_at - b.created_at;
        break;
      case "title":
        // `?? ""`: an entity rebuilt from sync ops may not carry a title yet.
        cmp = (a.title ?? "").localeCompare(b.title ?? "");
        break;
      case "priority":
      default:
        if (normalPriority(a.priority) !== normalPriority(b.priority)) {
          cmp = normalPriority(a.priority) - normalPriority(b.priority);
        } else if (a.due && b.due) {
          cmp = a.due.date.localeCompare(b.due.date);
        } else if (a.due && !b.due) {
          cmp = -1;
        } else if (!a.due && b.due) {
          cmp = 1;
        }
        break;
    }
    return opts.sortDesc ? -cmp : cmp;
  });

  return matched;
}

export interface Roots {
  /** Tasks shown at the top level, in the list's order. */
  roots: Task[];
  /** Subtasks indented under a root, by parent id (empty when flattened). */
  children: Map<string, Task[]>;
}

/**
 * The project a filter pins the block to (`#Work`), as written in the
 * filter, or null.
 *
 * A negated project (`!#Work`) leaves every other project in the block, so a
 * `not` pins nothing. An `or` pins only when both sides pin the same project:
 * `#Work | #Perso` and `#Work | today` still show tasks (and so sections) of
 * other projects. An `and` pins as soon as one side does. A wildcard (`#*`,
 * `#Work*`) names several projects and pins none of them (B86), and so does a
 * recursive `##Work`: it covers Work and its subprojects, which each keep
 * their own sections (B99).
 */
function pinnedProjectName(node: FilterNode): string | null {
  switch (node.type) {
    case "project":
      // Anything covering more than one project leaves the headers saying
      // which project their section belongs to, or two projects with a
      // section of the same name read as one group (B86, B99).
      if (node.recursive || isWildcardPattern(node.name)) return null;
      return node.name.toLowerCase();
    case "and":
      return pinnedProjectName(node.left) ?? pinnedProjectName(node.right);
    case "or": {
      const left = pinnedProjectName(node.left);
      const right = pinnedProjectName(node.right);
      return left !== null && left === right ? left : null;
    }
    default:
      // `not` keeps every other project; the other node types do not name a
      // project at all.
      return null;
  }
}

/**
 * True when the filter pins the block to one project. What the answer is for:
 * a block pinned to one project can print its section names alone, anything
 * else may show sections of several projects that share a name.
 */
export function filterPinsProject(node: FilterNode): boolean {
  return pinnedProjectName(node) !== null;
}

/**
 * Header text of a section group. When the block is not pinned to one
 * project, sections of different projects can share a name: the header adds
 * the project ("Project / Section"). No project name known (a task without a
 * project, a section entity missing from the store): the name alone.
 */
export function sectionHeaderText(
  name: string,
  projectName: string | null,
  pinned: boolean,
): string {
  if (pinned || !projectName) return name;
  return `${projectName} / ${name}`;
}

/**
 * Split a block's rows into the tasks shown at the top level and the subtasks
 * indented under them.
 *
 * This is the one rule for both render paths: a subtask is indented under its
 * parent only when that parent is itself a root of the list. Anything else - a
 * subtask whose parent did not match the filter, a grandchild - stays a root
 * of its own, so a matched task is never dropped. With `subtasks` off every
 * task is a root and nothing is indented.
 *
 * The rule used to be written twice (the flat list in the renderer and the
 * sections grouping), and the two copies drifted twice (B9, B27): both call
 * this now.
 */
export function splitRoots(tasks: Task[], subtasks: boolean): Roots {
  const rootIds = new Set(tasks.filter((t) => !t.parent_id).map((t) => t.id));
  const children = new Map<string, Task[]>();
  const roots: Task[] = [];

  for (const task of tasks) {
    if (subtasks && task.parent_id && rootIds.has(task.parent_id)) {
      const list = children.get(task.parent_id) ?? [];
      list.push(task);
      children.set(task.parent_id, list);
    } else {
      roots.push(task);
    }
  }
  return { roots, children };
}

/**
 * Memo of one block's selection.
 *
 * A block's filter, its options and its store are fixed for the life of its
 * renderer, so `selectTasks` only has two reasons to give a different answer:
 * the store changed (its version moved) or the day did (the filter resolves
 * "today", "this week"… while evaluating). Every notification used to re-run
 * the filter for every block on screen; with this, a block whose store
 * version and day did not move keeps its list.
 */
export class SelectionMemo {
  private key: string | null = null;
  private tasks: Task[] = [];

  /**
   * The list for this store version and day, recomputed only when one of the
   * two changed. `compute` is what a caller would otherwise run every time.
   */
  select(key: { version: number; today: string }, compute: () => Task[]): Task[] {
    const k = `${key.version}|${key.today}`;
    if (k !== this.key) {
      this.key = k;
      this.tasks = compute();
    }
    return this.tasks;
  }

  /** Drop the memo (the store instance was replaced: its version means nothing). */
  invalidate() {
    this.key = null;
  }
}

export interface Paging {
  /** `limit` block option: a hard cap, no "more" button. */
  limit: number | null;
  /** `more` block option: rows per step of the "show more" button. */
  more: number | null;
  /** Rows shown so far (it grows by `more` on each click). */
  visible: number;
}

export interface Page<T> {
  display: T[];
  /** Rows are hidden below the slice: the "show more" button belongs here. */
  showMore: boolean;
  /** Rows visible after this slice (carry it to the next render or click). */
  visible: number;
  /** Rows hidden below the slice. */
  remaining: number;
  /**
   * Rows a click on "show more" adds: the step (`more`), capped by what is
   * left. The button itself announces `remaining` (how much is still
   * hidden), so the reader sees what a click will not hide from them.
   */
  next: number;
}

/**
 * The slice of tasks a block (or a section of a block) shows, and whether a
 * "show more" button follows. `limit` wins over `more` when both are set.
 */
export function pageTasks<T>(items: T[], paging: Paging): Page<T> {
  // A `limit` of 0 (or less) can no more be honoured than a `more` of 0: the
  // block counts its tasks in the header, then showed an empty list with no
  // button and no "no tasks" message (B94). Read as no limit at all, the way
  // `more: 0` is read as no step (B85).
  if (paging.limit !== null && paging.limit > 0) {
    const display = items.slice(0, paging.limit);
    return {
      display,
      showMore: false,
      visible: display.length,
      remaining: Math.max(0, items.length - display.length),
      next: 0,
    };
  }
  // A `more` of 0 (or less) can never reveal anything: the button stayed
  // visible and each click added zero rows (B85). Read as no `more` at all:
  // the whole list shows, like a block without the option.
  if (paging.more !== null && paging.more > 0) {
    const visible = paging.visible > 0 ? paging.visible : paging.more;
    const display = items.slice(0, visible);
    const remaining = Math.max(0, items.length - visible);
    return {
      display,
      showMore: visible < items.length,
      visible,
      remaining,
      next: Math.min(paging.more, remaining),
    };
  }
  return { display: items, showMore: false, visible: items.length, remaining: 0, next: 0 };
}

export interface PagedRows {
  /** Roots among the visible rows, in the order of the list. */
  roots: Task[];
  /** Their visible subtasks, by parent id. */
  children: Map<string, Task[]>;
  /** What the page says about the whole group (hidden rows, next step…). */
  page: Page<Task>;
}

/**
 * The slice of one section group a block shows, and whether a "show more"
 * button follows. `limit` and `more` count tasks, a root or a subtask
 * indented under it alike, in the order the block draws them: the flat list
 * has always counted them that way, while the sections mode paged over the
 * roots alone and then drew every subtask of the roots it had kept. A block
 * `sections` + `subtasks` + `limit: 1` showed two rows with `remaining` at
 * zero, and a `more` click could reveal more rows than it announced (B84).
 */
export function pageRows(
  roots: Task[],
  children: Map<string, Task[]>,
  paging: Paging,
): PagedRows {
  const rows: Task[] = [];
  for (const root of roots) {
    rows.push(root);
    for (const child of children.get(root.id) ?? []) rows.push(child);
  }
  const page = pageTasks(rows, paging);
  const shown = new Set(page.display.map((t) => t.id));
  const visibleRoots: Task[] = [];
  const visibleChildren = new Map<string, Task[]>();
  for (const root of roots) {
    // A subtask always follows its parent in `rows`: a cut can drop a root's
    // subtasks, never leave a subtask without its root.
    if (shown.has(root.id)) visibleRoots.push(root);
    const kids = (children.get(root.id) ?? []).filter((c) => shown.has(c.id));
    if (kids.length > 0) visibleChildren.set(root.id, kids);
  }
  return { roots: visibleRoots, children: visibleChildren, page };
}

/**
 * What a block draws instead of its list when nothing is on screen yet, or
 * null once there is something to draw (a loaded store, or cached tasks to
 * read offline).
 *
 * "not-connected" comes first on purpose: without credentials no engine is
 * ever started (a fresh install, or right after "Disconnect"), so the block
 * used to sit on "Loading…" for good, with no header, no input and no word
 * about the missing configuration (B96).
 */
export type EmptyStage = "not-connected" | "error" | "loading" | null;

export function emptyStage(state: {
  /** The plugin has a server address and a token. */
  configured: boolean;
  loaded: boolean;
  taskCount: number;
  loadError: string | null;
}): EmptyStage {
  if (state.loaded || state.taskCount > 0) return null;
  if (!state.configured) return "not-connected";
  if (state.loadError) return "error";
  return "loading";
}

export interface RowOptions {
  /** 0 for a root task, 1 for a subtask shown under its parent. */
  depth?: number;
  /**
   * Subtasks are listed under this row (`subtasks` block option): the row
   * drops its own bottom border, the subtask group carries it.
   */
  hasChildren?: boolean;
  /** Today's local date (YYYY-MM-DD), passed in so the result is testable. */
  today: string;
}

export interface RowState {
  /** CSS classes of the row, beyond `ot-task`. */
  classes: string[];
  /** 1 to 4 (`P4` when the field is missing). */
  priority: number;
  /** A queued creation: no server id yet. */
  pending: boolean;
  /** Unsent changes, creation or edit: the row shows the waiting badge. */
  queued: boolean;
}

export interface SubtaskCount {
  done: number;
  total: number;
}

/**
 * What the metadata line under a task title prints, decided in one place: the
 * renderer draws exactly these parts and `hasMetadata` says whether there is
 * a line at all. The list used to be written twice (the old `hasMeta` of
 * rowState and `renderMeta` in the renderer), and the two had drifted: a
 * label whose name the store does not know made `hasMeta` true and drew
 * nothing, an empty two-pixel line (R26).
 */
export interface MetaParts {
  /** The due date to print, or null. */
  due: DueDate | null;
  /** The due date is behind today and the task is still open. */
  overdue: boolean;
  /** 1 to 4: only P1 to P3 print a badge. */
  priority: number;
  /** The project's name, or null when the task has none the store knows. */
  project: string | null;
  /** Labels whose name the store knows, in the task's order. */
  labels: string[];
  /** "done/total" of the task's subtasks, or null when it has none. */
  subtaskBadge: string | null;
  /** Share of the subtasks that are done, 0 to 1; null without a badge. */
  subtaskProgress: number | null;
  recurrence: boolean;
  habit: boolean;
}

/**
 * Read the metadata line of one task. `subtasks` is the task's count in the
 * account (`subtaskCounts`), listed in the block or not: the "2/3" badge is
 * shown either way.
 */
export function metaParts(
  task: Task,
  engine: SyncStore,
  opts: { subtasks?: SubtaskCount | null; today: string },
): MetaParts {
  const count = opts.subtasks && opts.subtasks.total > 0 ? opts.subtasks : null;
  const labels: string[] = [];
  for (const id of task.labels ?? []) {
    const name = engine.getLabelName(id);
    if (name) labels.push(name);
  }
  return {
    due: task.due ?? null,
    overdue: Boolean(task.due && !task.completed_at && task.due.date < opts.today),
    priority: normalPriority(task.priority),
    project: task.project_id ? engine.getProjectName(task.project_id) : null,
    labels,
    subtaskBadge: count ? `${count.done}/${count.total}` : null,
    subtaskProgress: count ? count.done / count.total : null,
    recurrence: Boolean(task.recurrence),
    habit: Boolean(task.habit),
  };
}

/** True when the metadata line has something to print. */
export function hasMetadata(parts: MetaParts): boolean {
  return parts.due !== null
    || parts.priority < 4
    || parts.project !== null
    || parts.labels.length > 0
    || parts.subtaskBadge !== null
    || parts.recurrence
    || parts.habit;
}

/**
 * Subtasks of every task, by parent id: live subtasks only (a deleted one is
 * not counted), completed ones in `done`.
 *
 * Counted from the whole account, not from what the block displays: a task
 * with subtasks keeps showing "0/3" when the `subtasks` option is off.
 */
export function subtaskCounts(tasks: Task[]): Map<string, SubtaskCount> {
  const counts = new Map<string, SubtaskCount>();
  for (const task of tasks) {
    // A skipped habit record is not a task of the list (not a completion
    // either): it is not counted, like a deleted one.
    if (!task.parent_id || task.deleted_at || task.skipped) continue;
    const count = counts.get(task.parent_id) ?? { done: 0, total: 0 };
    count.total++;
    if (task.completed_at) count.done++;
    counts.set(task.parent_id, count);
  }
  return counts;
}

/**
 * 1 to 4, the four levels the UI knows. Anything else reads as the default P4:
 * a 0 coming from the server (out-of-range value) used to be drawn as "P0",
 * with a CSS class that has no rule, and 7 added an empty metadata line.
 */
export function normalPriority(value: number | undefined): number {
  return value !== undefined && value >= 1 && value <= 4 ? value : 4;
}

/** How one task row is drawn: its classes, priority and waiting badge. */
export function rowState(task: Task, opts: RowOptions): RowState {
  const depth = opts.depth ?? 0;
  const hasChildren = opts.hasChildren === true;
  const pending = task.pending === true;
  // `pending`: a queued creation, no server id yet (no OpenTodo link until
  // the outbox has sent it). `queued`: the row has unsent changes, shown with
  // the same badge. Both stay editable: new writes simply join the queue
  // behind the ones already waiting.
  const queued = pending || task.queued === true;
  const priority = normalPriority(task.priority);

  const classes: string[] = [];
  if (depth > 0) classes.push("ot-task--subtask");
  if (hasChildren) classes.push("ot-task--has-subtasks");
  if (task.completed_at) classes.push("ot-task--done");
  if (queued) classes.push("ot-task--pending");
  if (task.due && !task.completed_at) {
    if (task.due.date < opts.today) classes.push("ot-task--overdue");
    else if (task.due.date === opts.today) classes.push("ot-task--due-today");
  }

  return { classes, priority, pending, queued };
}
