import type {
  FilterNode,
  CompareOp,
  DateValue,
  KeywordName,
  NoFieldName,
  CustomValue,
} from "./parser";
import type { Task, CustomField, TimeEntry } from "../types";
import type { SyncStore } from "../sync";
import { todayStr, addDays, msToDate } from "../dates";
import { resolveDateValue, sectorIsCarried, sectorPeriodFor } from "./datevalue";

/**
 * What every node of one evaluation reads besides the task itself. Built once
 * per `evaluateFilter` call: the task index, the parent index ("has
 * subtasks"), the blocked set and the waiting set (sequential steps). The two
 * indexes of `tracked` are filled on first use, so a filter that never asks
 * for tracked time pays nothing (R22).
 */
interface EvalContext {
  engine: SyncStore;
  /** Every task of the list, by id: blockers, subtasks, occurrence records. */
  byId: Map<string, Task>;
  /** Parent ids with at least one live subtask. */
  parentIds: Set<string>;
  /** Tasks waiting for another task that is still open (`blocked_by`). */
  blocked: Set<string>;
  /** Tasks waiting behind an earlier step (sequential flow, one at a time). */
  waiting: Set<string>;
  /** Live tracked-time entries, by task id. */
  entriesByTask?: Map<string, TimeEntry[]>;
  /** Occurrence records (tasks carrying a `series_id`), by series id. */
  seriesRecords?: Map<string, Task[]>;
}

export function evaluateFilter(
  filter: FilterNode,
  tasks: Task[],
  engine: SyncStore,
  opts?: { /** Force-include completed tasks (block option `show: completed`). */
    includeCompleted?: boolean },
): Task[] {
  const includeCompleted = opts?.includeCompleted === true || filterMentionsCompleted(filter);
  const byId = new Map<string, Task>();
  for (const task of tasks) if (task.id) byId.set(task.id, task);
  // Parent ids with at least one live subtask — computed once for
  // "has subtasks" / "no subtasks" instead of scanning per task.
  const parentIds = new Set<string>();
  for (const task of tasks) {
    if (task.parent_id && !task.deleted_at) parentIds.add(task.parent_id);
  }
  const ctx: EvalContext = {
    engine,
    byId,
    parentIds,
    blocked: computeBlocked(tasks, byId),
    waiting: computeWaiting(tasks, engine, byId),
  };
  return tasks.filter(
    (task) => isVisibleTask(task, engine, includeCompleted) && evalNode(filter, task, ctx),
  );
}

/**
 * Whether a row is visible at all, whatever the filter says. The block
 * option `subtasks` adds the children of a matched task without asking the
 * filter (see `selectTasks`), so it asks this rule instead: the two used to
 * disagree (a graduated habit, a task of an archived section or project, a
 * completed subtask were listed by the option and hidden by the filter).
 */
export function isVisibleTask(task: Task, engine: SyncStore, includeCompleted: boolean): boolean {
  if (task.deleted_at) return false;
  // A skipped habit day writes an occurrence record (with completed_at)
  // that is not a completion: OpenTodo returns it in lists like any task,
  // the app hides it from Completed and from every filter.
  if (task.skipped) return false;
  // A graduated habit is in no list, projection or Today limit; its
  // records stay, the series itself leaves every view.
  if (task.habit_graduated_at) return false;
  if (!includeCompleted && task.completed_at) return false;
  // A task whose project is archived, trashed or simply unknown is hidden,
  // as the OpenTodo apps do: deleting a project leaves its tasks' project_id
  // alone and the server stops listing the project, so the project row is
  // missing here until it is restored or purged.
  if (task.project_id) {
    const proj = engine.projects.get(task.project_id);
    if (!proj || proj.deleted_at || proj.archived) return false;
  }
  // An archived section and its tasks leave the project's list and board
  // for its folded "Archived sections" group: hidden here too, the same
  // rule as an archived project.
  if (task.section_id) {
    const sec = engine.sections.get(task.section_id);
    if (sec?.archived_at) return false;
  }
  return true;
}

export function filterMentionsCompleted(node: FilterNode): boolean {
  switch (node.type) {
    case "keyword":
      return node.name === "completed" || node.name === "open";
    case "comparison":
      return node.field === "completed";
    case "and":
    case "or":
      return filterMentionsCompleted(node.left) || filterMentionsCompleted(node.right);
    case "not":
      return filterMentionsCompleted(node.child);
    default:
      return false;
  }
}

/** A task that still counts as open: not deleted, not completed, not skipped. */
function isOpenTask(task: Task): boolean {
  return !task.deleted_at && !task.completed_at && !task.skipped;
}

/**
 * Recurring tasks, habits and tasks parked in Someday never hold a sequence
 * and never wait (the app's rule for sequential projects).
 */
function holdsSequence(task: Task): boolean {
  return !task.recurrence && !task.habit && task.start !== "someday";
}

/**
 * The tasks waiting for another task that is still open. A completed, deleted
 * or unknown blocker does not block: an id the device has not received cannot
 * be told from a purged one, and the app stops blocking there too.
 */
function computeBlocked(tasks: Task[], byId: Map<string, Task>): Set<string> {
  const blocked = new Set<string>();
  for (const task of tasks) {
    if (!task.blocked_by || task.blocked_by.length === 0) continue;
    const waits = task.blocked_by.some((id) => {
      const blocker = byId.get(id);
      return blocker !== undefined && isOpenTask(blocker);
    });
    if (waits) blocked.add(task.id);
  }
  return blocked;
}

/**
 * The tasks waiting behind an earlier step: the steps of a sequential project
 * (its tasks without a section, in list order, then each section as one
 * step), the tasks of a sequential section in any project, the subtasks of a
 * task set to one at a time, and everything below a waiting task.
 *
 * The order is the list's own: `position`. What keeps a sequence where it is
 * (a step that starts later, is blocked or is assigned to someone else is
 * still the current step) needs no special case here: the current step is
 * simply the first open one.
 */
function computeWaiting(tasks: Task[], engine: SyncStore, byId: Map<string, Task>): Set<string> {
  const waiting = new Set<string>();
  // List order: `position`, tasks without one last, ties in the input order
  // (Array.sort is stable).
  const ordered = [...tasks].sort(
    (a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER),
  );

  // Steps: open top-level tasks that hold a sequence, split into the ones
  // without a section and the ones per section. A section of another project
  // (or deleted, or unknown) counts as no section, as in the app.
  const unsectioned = new Map<string, Task[]>();
  const bySection = new Map<string, Task[]>();
  const push = (map: Map<string, Task[]>, key: string, task: Task) => {
    const list = map.get(key) ?? [];
    list.push(task);
    map.set(key, list);
  };
  for (const task of ordered) {
    if (task.parent_id || !isOpenTask(task) || !holdsSequence(task)) continue;
    // A task of an archived section is out of every list: it used to count as
    // unsectioned (sectionOf no longer names its section), and as an
    // unsectioned task it became the current step of a sequential project,
    // holding back the live sections behind it (B82).
    if (inArchivedSection(task, engine)) continue;
    const projectId = task.project_id ?? "";
    const section = sectionOf(task, engine);
    if (section) push(bySection, section.id, task);
    else push(unsectioned, projectId, task);
  }

  const putStep = (step: { task?: Task; sectionId?: string }) => {
    if (step.task) {
      waiting.add(step.task.id);
      return;
    }
    for (const task of bySection.get(step.sectionId ?? "") ?? []) waiting.add(task.id);
  };

  // Sequential projects: the first step is the current one, every step after
  // it waits. A section step offers all its tasks together when it is set to
  // parallel, and one at a time otherwise (a section with no flow follows the
  // project, which is sequential here).
  for (const project of engine.projects.values()) {
    if (project.deleted_at || project.archived) continue;
    if (project.flow_mode !== "sequential") continue;
    const steps: Array<{ task?: Task; sectionId?: string }> = [
      ...(unsectioned.get(project.id) ?? []).map((task) => ({ task })),
    ];
    for (const section of sectionsOf(project.id, engine)) {
      if ((bySection.get(section.id) ?? []).length === 0) continue;
      steps.push({ sectionId: section.id });
    }
    for (let i = 1; i < steps.length; i++) putStep(steps[i]);
    const current = steps[0];
    if (current?.sectionId) {
      const section = engine.sections.get(current.sectionId);
      if (section?.flow_mode !== "parallel") {
        const list = bySection.get(current.sectionId) ?? [];
        for (let i = 1; i < list.length; i++) waiting.add(list[i].id);
      }
    }
  }

  // A sequential section outside a sequential project (parallel project or
  // area): it offers only its first open task and leaves the rest of the
  // project alone.
  for (const section of engine.sections.values()) {
    // An archived section is out of the lists and out of the sequence (B82).
    if (section.deleted_at || section.archived_at || section.flow_mode !== "sequential") continue;
    const project = engine.projects.get(section.project_id);
    if (project?.flow_mode === "sequential") continue; // handled above
    const list = bySection.get(section.id) ?? [];
    for (let i = 1; i < list.length; i++) waiting.add(list[i].id);
  }

  // One at a time on a task's own subtasks: the first open one is available,
  // the others wait, in any project or the Inbox.
  const childrenByParent = new Map<string, Task[]>();
  for (const task of ordered) {
    if (!task.parent_id || !isOpenTask(task) || !holdsSequence(task)) continue;
    push(childrenByParent, task.parent_id, task);
  }
  for (const [parentId, children] of childrenByParent) {
    const parent = byId.get(parentId);
    if (parent?.flow_mode !== "sequential") continue;
    for (let i = 1; i < children.length; i++) waiting.add(children[i].id);
  }

  // A subtask follows its task: everything below a waiting task waits too.
  const descendants = new Map<string, Task[]>();
  for (const task of ordered) {
    if (task.parent_id) push(descendants, task.parent_id, task);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const [parentId, children] of descendants) {
      if (!waiting.has(parentId)) continue;
      for (const child of children) {
        if (waiting.has(child.id)) continue;
        waiting.add(child.id);
        grew = true;
      }
    }
  }
  return waiting;
}

/**
 * The section of a task, when it is live and belongs to the task's project.
 * Exported for the sections rendering (grouping.ts / renderer.ts): the groups
 * and their headers follow the same rule as the `section:` and `no section`
 * filters, or a block would draw a header for a section the filter denies
 * (B90).
 */
export function sectionOf(task: Task, engine: SyncStore) {
  if (!task.section_id) return undefined;
  const section = engine.sections.get(task.section_id);
  if (!section || section.deleted_at || section.archived_at) return undefined;
  if (section.project_id !== (task.project_id ?? "")) return undefined;
  return section;
}

/**
 * A task of an archived section: hidden from every list (see isVisibleTask),
 * so it holds no sequence step either (B82).
 */
function inArchivedSection(task: Task, engine: SyncStore): boolean {
  if (!task.section_id) return false;
  return !!engine.sections.get(task.section_id)?.archived_at;
}

/** The live sections of a project, in list order. */
function sectionsOf(projectId: string, engine: SyncStore) {
  return [...engine.sections.values()]
    .filter((s) => !s.deleted_at && !s.archived_at && s.project_id === projectId)
    .sort(
      (a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER),
    );
}

/**
 * `available`: what can be done now - not blocked, not waiting behind an
 * earlier step, not parked (Someday) and not starting later.
 */
function isAvailable(task: Task, ctx: EvalContext, today: string): boolean {
  if (ctx.blocked.has(task.id)) return false;
  if (ctx.waiting.has(task.id)) return false;
  if (task.start === "someday") return false;
  if (typeof task.start === "string" && task.start > today) return false;
  return true;
}

function evalNode(node: FilterNode, task: Task, ctx: EvalContext): boolean {
  const { engine } = ctx;
  switch (node.type) {
    case "all":
      return true;
    case "and":
      return evalNode(node.left, task, ctx) && evalNode(node.right, task, ctx);
    case "or":
      return evalNode(node.left, task, ctx) || evalNode(node.right, task, ctx);
    case "not":
      return !evalNode(node.child, task, ctx);

    case "project": {
      if (!task.project_id) return false;
      if (node.recursive) {
        const ancestors = engine.getProjectAncestors(task.project_id);
        return ancestors.some((id) => {
          const p = engine.projects.get(id);
          return p && matchWildcard(node.name, p.name);
        });
      }
      const proj = engine.projects.get(task.project_id);
      return proj ? matchWildcard(node.name, proj.name) : false;
    }

    case "label": {
      return (task.labels ?? []).some((lid) => {
        const l = engine.labels.get(lid);
        return l ? matchWildcard(node.name, l.name) : false;
      });
    }

    case "priority":
      return (task.priority ?? 4) === node.value;

    case "comparison":
      return evalComparison(node.field, node.op, node.value, task);

    case "keyword":
      return evalKeyword(node.name, task, ctx);

    case "noField":
      return evalNoField(node.field, task, ctx);

    case "assignee": {
      const id = task.assignee_id ?? null;
      if (node.value === "none") return !id;
      if (node.value === "any") return !!id;
      if (!id) return false;
      // `assigned: me`: the account id is read from /api/v1/me, unknown until
      // the connection has read it (it used to be compared against nothing,
      // so `assignee:me` never matched).
      if (node.value === "me") return engine.myUserId !== null && id === engine.myUserId;
      // The account id, wildcards allowed: what the plugin's own `assignee:`
      // spelling always took.
      if (matchWildcard(node.value, id)) return true;
      // `assigned: <name or email>`, the spelling OpenTodo's Filters page
      // documents: a member of that name or email, ignoring case. An unknown
      // name matches nothing.
      return engine.memberIdsByName(node.value).includes(id);
    }

    case "estimate": {
      const minutes = task.estimate_minutes;
      if (minutes === null || minutes === undefined) return false;
      return compareNumber(minutes, node.op, node.minutes);
    }

    case "search":
      return evalSearch(node.field, node.text, task);

    case "section": {
      // The same rule as `no section`: a section that was deleted, archived or
      // belongs to another project is no section at all. Reading the raw id
      // made a task answer both to `section: Old` and to `no section` (B90).
      const sec = sectionOf(task, engine);
      return sec ? matchWildcard(node.name, sec.name) : false;
    }

    case "energy":
      return task.energy === node.value;

    case "origin": {
      // The origin's provider when it has one (github, linear…), its kind
      // otherwise (url for a captured page, email, obsidian…).
      const origin = task.origin;
      if (!origin || typeof origin === "string") return false;
      const key = (origin.provider ?? origin.kind ?? "").toLowerCase();
      return key === node.value;
    }

    case "request":
      // Only a request has a status: a task without a requester is not one.
      return !!task.requester && requestStatus(task) === node.value;

    case "sector": {
      const sector = (task.sector ?? "").trim();
      if (!sector) return false;
      const wanted =
        node.value.kind === "period"
          ? sectorPeriodFor(node.value.prefix, node.value.unit)
          : node.value.period;
      if (!wanted) return false;
      return sector.toUpperCase() === wanted.toUpperCase();
    }

    case "workspace": {
      const ids = engine.workspaceIdsByName(node.name);
      if (ids.length === 0) return false;
      const taskWorkspace = taskWorkspaceId(task, engine);
      return taskWorkspace !== null && ids.includes(taskWorkspace);
    }

    case "tracked": {
      const minutes = trackedMinutes(task, node.occurrence, ctx);
      return compareNumber(minutes, node.op, node.minutes);
    }

    case "customField":
      return evalCustomField(node.name, node.op, node.value, task, engine);

    case "noCustomField":
      return evalNoCustomField(node.name, task, engine);

    default:
      return false;
  }
}

/**
 * True when the pattern holds a wildcard: a `*` that is not escaped with a
 * backslash (the rule matchWildcard below applies). A wildcard project name
 * (`#*`, `#Work*`) can name several projects at once.
 */
export function isWildcardPattern(pattern: string): boolean {
  return pattern.split(/(\\\*|\*)/).includes("*");
}

function matchWildcard(pattern: string, value: string): boolean {
  if (!pattern.includes("*")) {
    return pattern.toLowerCase() === value.toLowerCase();
  }
  const regex = new RegExp(
    "^" +
      pattern
        .split(/(\\\*|\*)/)
        .map((part) => {
          if (part === "*") return ".*";
          if (part === "\\*") return "\\*";
          return escapeRegex(part);
        })
        .join("") +
      "$",
    "i",
  );
  return regex.test(value);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compareNumber(actual: number, op: CompareOp, expected: number): boolean {
  switch (op) {
    case "<":
    case "before":
      return actual < expected;
    case "<=":
      return actual <= expected;
    case "=":
      return actual === expected;
    case ">=":
      return actual >= expected;
    case ">":
    case "after":
      return actual > expected;
  }
  return false;
}

function evalComparison(field: string, op: CompareOp, value: DateValue, task: Task): boolean {
  const taskDate = getTaskDateStr(field, task);
  if (!taskDate) return false;

  const resolved = resolveDateValue(value);
  if (!resolved) return false;

  if (resolved.type === "range") {
    return evalRangeComparison(op, taskDate, resolved.start, resolved.end);
  }

  const cmp = compareDates(taskDate, resolved.date);

  switch (op) {
    case "<":
    case "before":
      return cmp < 0;
    case "<=":
      return cmp <= 0;
    case "=":
      return cmp === 0;
    case ">=":
      return cmp >= 0;
    case ">":
    case "after":
      return cmp > 0;
  }
}

function evalRangeComparison(
  op: CompareOp,
  taskDate: string,
  start: string,
  end: string,
): boolean {
  switch (op) {
    case "=":
      return compareDates(taskDate, start) >= 0 && compareDates(taskDate, end) <= 0;
    case "<":
    case "before":
      return compareDates(taskDate, start) < 0;
    case "<=":
      return compareDates(taskDate, end) <= 0;
    case ">":
    case "after":
      return compareDates(taskDate, end) > 0;
    case ">=":
      return compareDates(taskDate, start) >= 0;
  }
}

function getTaskDateStr(field: string, task: Task): string | null {
  switch (field) {
    case "due":
      return task.due?.date ?? null;
    case "deadline":
      return task.deadline ?? null;
    case "start":
      return task.start === "someday" ? null : (task.start ?? null);
    case "created":
      return msToDate(task.created_at);
    case "completed":
      return task.completed_at ? msToDate(task.completed_at) : null;
  }
  return null;
}

function compareDates(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** A task's request status: an empty or unknown value reads as `open`. */
function requestStatus(task: Task): string {
  const raw = (task.request_status ?? "").toLowerCase();
  if (raw === "new" || raw === "waiting" || raw === "resolved" || raw === "closed") return raw;
  return "open";
}

/** The workspace a task belongs to: its project's, else its own (or the default). */
function taskWorkspaceId(task: Task, engine: SyncStore): string | null {
  const project = task.project_id ? engine.projects.get(task.project_id) : undefined;
  return project?.workspace_id ?? task.workspace_id ?? engine.defaultWorkspaceId ?? null;
}

/**
 * The live tracked-time entries of a task, from the index built once per
 * evaluation. Walking `engine.timeEntries` for each task made the filter
 * O(tasks x entries) on every render (R22).
 */
function entriesOf(task: Task, ctx: EvalContext): TimeEntry[] {
  if (!ctx.entriesByTask) {
    const index = new Map<string, TimeEntry[]>();
    for (const entry of ctx.engine.timeEntries.values()) {
      if (!entry.task_id || entry.deleted_at) continue;
      const list = index.get(entry.task_id);
      if (list) list.push(entry);
      else index.set(entry.task_id, [entry]);
    }
    ctx.entriesByTask = index;
  }
  return ctx.entriesByTask.get(task.id) ?? [];
}

/**
 * The occurrence records of one series (the tasks whose `series_id` is that
 * task), from an index built once per evaluation: walking every task for each
 * evaluated task was O(tasks squared) on a filter asking for `tracked
 * occurrence` (R22).
 */
function seriesRecordsOf(seriesId: string, ctx: EvalContext): Task[] {
  if (!ctx.seriesRecords) {
    const index = new Map<string, Task[]>();
    for (const task of ctx.byId.values()) {
      if (!task.series_id) continue;
      const list = index.get(task.series_id);
      if (list) list.push(task);
      else index.set(task.series_id, [task]);
    }
    ctx.seriesRecords = index;
  }
  return ctx.seriesRecords.get(seriesId) ?? [];
}

/**
 * Minutes tracked on a task: (ended_at - started_at) over its live entries, a
 * running entry (ended_at null) counting up to now. With `occurrence`, only
 * the entries of a repeating task's current occurrence: those started after
 * the last completion or skip of the series; a task that does not repeat
 * counts them all, as the app does.
 */
function trackedMinutes(task: Task, occurrence: boolean, ctx: EvalContext): number {
  const since = occurrence ? occurrenceStart(task, ctx) : -Infinity;
  const now = Date.now();
  let ms = 0;
  for (const entry of entriesOf(task, ctx)) {
    const start = entry.started_at ?? 0;
    if (start < since) continue;
    const end = entry.ended_at ?? now;
    if (end > start) ms += end - start;
  }
  return ms / 60000;
}

/** When the task's current occurrence started: its last completion or skip. */
function occurrenceStart(task: Task, ctx: EvalContext): number {
  // A task that does not repeat has one occurrence: every entry counts.
  if (!task.recurrence && !task.series_id) return -Infinity;
  let since = task.completed_at ?? -Infinity;
  for (const other of seriesRecordsOf(task.id, ctx)) {
    if (!other.completed_at && !other.skipped) continue;
    const at = other.completed_at ?? 0;
    if (at > since) since = at;
  }
  return since;
}

/**
 * True when a custom field definition applies to a task's project. A
 * definition reaches the tasks of its own project, of the projects below it
 * (its sub-projects), of its workspace (a workspace field), or of every
 * project of the account (a global field, `workspace_id: "*"`). A task
 * without a project has no custom fields, as in the app: the server checks
 * the values against "the live definitions of the task's project".
 */
function fieldApplies(field: CustomField, task: Task, engine: SyncStore): boolean {
  if (field.deleted_at) return false;
  if (!task.project_id) return false;
  if (field.project_id) {
    if (field.project_id === task.project_id) return true;
    return engine.getProjectAncestors(task.project_id).includes(field.project_id);
  }
  if (field.workspace_id === "*") return true;
  const project = engine.projects.get(task.project_id);
  const projectWorkspace = project?.workspace_id ?? engine.defaultWorkspaceId ?? null;
  // A workspace field with no workspace_id belongs to the default workspace.
  const fieldWorkspace = field.workspace_id ?? engine.defaultWorkspaceId ?? null;
  return fieldWorkspace === projectWorkspace;
}

/** `cost > 100`, `"Order date" <= friday`, `paid = true`: one custom field. */
function evalCustomField(
  name: string,
  op: CompareOp,
  value: CustomValue,
  task: Task,
  engine: SyncStore,
): boolean {
  const wanted = name.toLowerCase();
  for (const field of engine.fields.values()) {
    if ((field.name ?? "").toLowerCase() !== wanted) continue;
    if (!fieldApplies(field, task, engine)) continue;
    const raw = task.fields?.[field.id];
    // A checkbox is never "no value": an unset box is unchecked.
    if (field.type !== "checkbox" && (raw === undefined || raw === null || raw === "")) continue;
    if (compareCustomValue(field, op, value, raw)) return true;
  }
  return false;
}

/** The literal of a text-like comparison, as typed (see CustomValue.raw). */
function customText(value: CustomValue): string {
  if (value.raw !== undefined) return value.raw;
  switch (value.kind) {
    case "text":
      return value.value;
    case "number":
    case "bool":
      return String(value.value);
    case "date":
      return "";
  }
}

function compareCustomValue(
  field: CustomField,
  op: CompareOp,
  value: CustomValue,
  raw: unknown,
): boolean {
  switch (field.type) {
    case "number": {
      const actual = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(actual)) return false;
      if (value.kind !== "number") return false;
      return compareNumber(actual, op, value.value);
    }
    case "checkbox": {
      if (op !== "=" || value.kind !== "bool") return false;
      return (raw === true) === value.value;
    }
    case "date": {
      if (value.kind !== "date") return false;
      const actual = typeof raw === "string" ? raw.slice(0, 10) : "";
      if (!actual) return false;
      const resolved = resolveDateValue(value.value);
      if (!resolved) return false;
      if (resolved.type === "range") return evalRangeComparison(op, actual, resolved.start, resolved.end);
      const cmp = compareDates(actual, resolved.date);
      return compareNumber(cmp, op, 0);
    }
    case "choices": {
      // A multiple choice value is its chosen options, one per line. The
      // literal is compared as typed: an option may read "1", "Today" or
      // "true" without forcing the user to quote it.
      if (op !== "=") return false;
      const wanted = customText(value).toLowerCase();
      return String(raw)
        .split("\n")
        .some((line) => line.trim().toLowerCase() === wanted);
    }
    default: {
      // text, link, choice: equality only, ignoring case, against the
      // literal as typed (`when = today` on a choice "Today").
      if (op !== "=") return false;
      return String(raw).toLowerCase() === customText(value).toLowerCase();
    }
  }
}

/** `no client`: a task of a project that defines the field, with no value. */
function evalNoCustomField(name: string, task: Task, engine: SyncStore): boolean {
  const wanted = name.toLowerCase();
  for (const field of engine.fields.values()) {
    if ((field.name ?? "").toLowerCase() !== wanted) continue;
    if (!fieldApplies(field, task, engine)) continue;
    // A checkbox always holds a value: an unset box is unchecked, as the value
    // comparison reads it (see evalCustomField). Answering "no value" for the
    // absent field alone made `no paid` depend on whether the box had ever
    // been ticked (B95).
    if (field.type === "checkbox") continue;
    const raw = task.fields?.[field.id];
    if (raw === undefined || raw === null || raw === "") return true;
  }
  return false;
}

function evalKeyword(name: KeywordName, task: Task, ctx: EvalContext): boolean {
  const today = todayStr();
  const { engine, parentIds } = ctx;

  switch (name) {
    case "overdue":
      return !!task.due?.date && task.due.date < today && !task.completed_at;
    case "today":
      return task.due?.date === today;
    case "tomorrow":
      return task.due?.date === addDays(today, 1);
    case "someday":
      return task.start === "someday";
    case "deferred":
      return task.start != null && task.start !== "someday" && task.start > today;
    case "evening":
      return task.evening === true;
    case "morning":
      return task.day_part === "morning";
    case "afternoon":
      return task.day_part === "afternoon";
    case "blocked":
      // Waiting for another task that is still open (a completed, deleted or
      // unknown blocker stops blocking).
      return ctx.blocked.has(task.id);
    case "unblocked":
      return !ctx.blocked.has(task.id);
    case "available":
      // Not blocked, not waiting behind an earlier step, not parked and not
      // starting later: what can be done now.
      return isAvailable(task, ctx, today);
    case "habit":
      // A graduated habit is in no view, this filter included.
      return task.habit === true && !task.habit_graduated_at;
    case "assigned":
      return !!task.assignee_id;
    case "unassigned":
      return !task.assignee_id;
    case "recurring":
      return task.recurrence !== null && task.recurrence !== undefined;
    case "subtask":
      return task.parent_id !== null && task.parent_id !== undefined;
    case "has subtasks":
      return parentIds.has(task.id);
    // Truthiness on purpose, like the visibility filter above: an entity
    // rebuilt from sync ops may not carry the field yet (undefined), and it
    // must not be "open" for one filter and completed for another.
    case "completed":
      // A skipped habit record carries completed_at and is not a completion:
      // neither completed nor open, like the app reads it.
      return !!task.completed_at && !task.skipped;
    case "open":
      return !task.completed_at && !task.skipped;
    case "origin":
      return task.origin !== null && task.origin !== undefined;
    case "notes":
      // "anything but blank space in the task's notes".
      return (task.description ?? "").trim().length > 0;
    case "energy":
      return !!task.energy;
    case "sector":
      return !!(task.sector ?? "").trim();
    case "carried":
      return sectorIsCarried(task.sector ?? "");
    case "billable":
      return isBillable(task, engine);
    case "request":
      return !!task.requester;
    case "area":
      return isAreaTask(task, engine);
    case "tracked":
      return trackedMinutes(task, false, ctx) >= 1;
    case "tracked occurrence":
      return trackedMinutes(task, true, ctx) >= 1;
    default: {
      // Exhaustiveness guard: the keyword table in parser.ts is the source of
      // KeywordName, so adding a keyword there without a case here fails the
      // build at this assignment instead of matching nothing in silence.
      const unhandled: never = name;
      return unhandled;
    }
  }
}

/** Billable by the task's own flag or its project's. */
function isBillable(task: Task, engine: SyncStore): boolean {
  if (task.billable === true) return true;
  if (!task.project_id) return false;
  return engine.projects.get(task.project_id)?.billable === true;
}

/** In an area: its own project is one (a sub-project keeps its own flow). */
function isAreaTask(task: Task, engine: SyncStore): boolean {
  if (!task.project_id) return false;
  return engine.projects.get(task.project_id)?.flow_mode === "area";
}

function evalNoField(field: NoFieldName, task: Task, ctx: EvalContext): boolean {
  const { engine, parentIds } = ctx;
  switch (field) {
    case "date":
      return !task.due;
    case "time":
      return !task.due || !task.due.time;
    case "deadline":
      return !task.deadline;
    case "start":
      return task.start === null || task.start === undefined;
    case "project":
      return !task.project_id;
    case "labels":
      return !task.labels || task.labels.length === 0;
    case "estimate":
      return task.estimate_minutes === null || task.estimate_minutes === undefined;
    case "subtasks":
      return !parentIds.has(task.id);
    case "origin":
      return task.origin === null || task.origin === undefined;
    case "notes":
      return (task.description ?? "").trim().length === 0;
    case "energy":
      return !task.energy;
    case "sector":
      return !(task.sector ?? "").trim();
    case "section":
      // No section, or one that was deleted or belongs to another project.
      return !sectionOf(task, engine);
    default: {
      // Same guard as evalKeyword: the noField table is the source of
      // NoFieldName, so this assignment fails the build if a case is missing.
      const unhandled: never = field;
      return unhandled;
    }
  }
}

function evalSearch(field: "notes" | "both", text: string, task: Task): boolean {
  const lower = text.toLowerCase();
  // `?? ""`: a task rebuilt from sync ops may still be missing its title or
  // description; searching it must not throw and take the whole block down.
  // `both` (the `search:` keyword) reads the title; `notes:` reads the
  // description alone. There is no title-only node: the parser never makes
  // one (R25).
  if (field === "both") {
    if ((task.title ?? "").toLowerCase().includes(lower)) return true;
  }
  if ((task.description ?? "").toLowerCase().includes(lower)) return true;
  return false;
}
