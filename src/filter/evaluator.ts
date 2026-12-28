import type { FilterNode, CompareOp, DateValue, KeywordName, NoFieldName } from "./parser";
import type { Task } from "../types";
import type { SyncStore } from "../sync";
import { todayStr, addDays, msToDate } from "../dates";
import { resolveDateValue } from "./datevalue";

export function evaluateFilter(
  filter: FilterNode,
  tasks: Task[],
  engine: SyncStore,
  opts?: { /** Force-include completed tasks (block option `show: completed`). */
    includeCompleted?: boolean },
): Task[] {
  const includeCompleted = opts?.includeCompleted === true || filterMentionsCompleted(filter);
  // Parent ids with at least one live subtask — computed once for
  // "has subtasks" / "no subtasks" instead of scanning per task.
  const parentIds = new Set<string>();
  for (const task of tasks) {
    if (task.parent_id && !task.deleted_at) parentIds.add(task.parent_id);
  }
  return tasks.filter((task) => {
    if (task.deleted_at) return false;
    if (!includeCompleted && task.completed_at) return false;
    // A task whose project is archived, trashed or simply unknown is hidden,
    // as the OpenTodo apps do: deleting a project leaves its tasks' project_id
    // alone and the server stops listing the project, so the project row is
    // missing here until it is restored or purged.
    if (task.project_id) {
      const proj = engine.projects.get(task.project_id);
      if (!proj || proj.deleted_at || proj.archived) return false;
    }
    return evalNode(filter, task, engine, parentIds);
  });
}

function filterMentionsCompleted(node: FilterNode): boolean {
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

function evalNode(
  node: FilterNode,
  task: Task,
  engine: SyncStore,
  parentIds: Set<string>,
): boolean {
  switch (node.type) {
    case "all":
      return true;
    case "and":
      return evalNode(node.left, task, engine, parentIds) && evalNode(node.right, task, engine, parentIds);
    case "or":
      return evalNode(node.left, task, engine, parentIds) || evalNode(node.right, task, engine, parentIds);
    case "not":
      return !evalNode(node.child, task, engine, parentIds);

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
      return evalKeyword(node.name, task, parentIds);

    case "noField":
      return evalNoField(node.field, task, parentIds);

    case "assignee": {
      const assigned = !!task.assignee_id;
      if (node.value === "none") return !assigned;
      if (node.value === "any") return assigned;
      return assigned && matchWildcard(node.value, task.assignee_id!);
    }

    case "estimate": {
      const minutes = task.estimate_minutes;
      if (minutes === null || minutes === undefined) return false;
      switch (node.op) {
        case "<":
        case "before":
          return minutes < node.minutes;
        case "<=":
          return minutes <= node.minutes;
        case "=":
          return minutes === node.minutes;
        case ">=":
          return minutes >= node.minutes;
        case ">":
        case "after":
          return minutes > node.minutes;
      }
      return false;
    }

    case "search":
      return evalSearch(node.field, node.text, task);

    case "section": {
      if (!task.section_id) return false;
      const sec = engine.sections.get(task.section_id);
      return sec ? matchWildcard(node.name, sec.name) : false;
    }

    case "energy":
      return task.energy === node.value;

    default:
      return false;
  }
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

function evalKeyword(name: KeywordName, task: Task, parentIds: Set<string>): boolean {
  const today = todayStr();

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
      return (task.blocked_by?.length ?? 0) > 0;
    case "unblocked":
    case "available":
      return (task.blocked_by?.length ?? 0) === 0;
    case "habit":
      return task.habit === true;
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
      return !!task.completed_at;
    case "open":
      return !task.completed_at;
    default: {
      // Exhaustiveness guard: the keyword table in parser.ts is the source of
      // KeywordName, so adding a keyword there without a case here fails the
      // build at this assignment instead of matching nothing in silence.
      const unhandled: never = name;
      return unhandled;
    }
  }
}

function evalNoField(field: NoFieldName, task: Task, parentIds: Set<string>): boolean {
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
    default: {
      // Same guard as evalKeyword: the noField table is the source of
      // NoFieldName, so this assignment fails the build if a case is missing.
      const unhandled: never = field;
      return unhandled;
    }
  }
}

function evalSearch(field: "title" | "notes" | "both", text: string, task: Task): boolean {
  const lower = text.toLowerCase();
  // `?? ""`: a task rebuilt from sync ops may still be missing its title or
  // description; searching it must not throw and take the whole block down.
  if (field === "title" || field === "both") {
    if ((task.title ?? "").toLowerCase().includes(lower)) return true;
  }
  if (field === "notes" || field === "both") {
    if ((task.description ?? "").toLowerCase().includes(lower)) return true;
  }
  return false;
}
