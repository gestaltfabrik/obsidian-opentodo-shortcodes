import type { FilterNode, CompareOp, DateValue } from "./parser";
import type { Task } from "../types";
import type { SyncStore } from "../sync";
import { todayStr, addDays, localDateStr } from "../dates";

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

function msToDate(ms: number): string {
  return localDateStr(new Date(ms));
}

type ResolvedDate =
  | { type: "single"; date: string }
  | { type: "range"; start: string; end: string };

function resolveDateValue(value: DateValue): ResolvedDate | null {
  switch (value.kind) {
    case "relative": {
      const today = todayStr();
      if (value.name === "today") return { type: "single", date: today };
      if (value.name === "tomorrow") return { type: "single", date: addDays(today, 1) };
      if (value.name === "yesterday") return { type: "single", date: addDays(today, -1) };
      // Weekday: next occurrence including today
      const dayIndex = weekdayIndex(value.name);
      if (dayIndex >= 0) {
        const now = new Date();
        const currentDay = now.getDay();
        const normalizedCurrent = currentDay === 0 ? 7 : currentDay;
        const normalizedTarget = dayIndex === 0 ? 7 : dayIndex;
        let diff = normalizedTarget - normalizedCurrent;
        if (diff < 0) diff += 7;
        return { type: "single", date: addDays(today, diff) };
      }
      return null;
    }

    case "absolute":
      return { type: "single", date: value.date };

    case "offset": {
      const today = todayStr();
      const days = value.direction === "past" ? -value.days : value.days;
      return { type: "single", date: addDays(today, days) };
    }

    case "period":
      return resolvePeriod(value.name);
  }
}

function resolvePeriod(name: string): ResolvedDate | null {
  const now = new Date();
  const lower = name.toLowerCase();

  if (lower.startsWith("this ") || lower.startsWith("last ") || lower.startsWith("next ")) {
    const [prefix, unit] = lower.split(" ");
    const offset = prefix === "last" ? -1 : prefix === "next" ? 1 : 0;

    if (unit === "week") {
      const day = now.getDay();
      const monday = new Date(now);
      monday.setDate(now.getDate() - ((day + 6) % 7) + offset * 7);
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      return { type: "range", start: msToDate(monday.getTime()), end: msToDate(sunday.getTime()) };
    }

    if (unit === "month") {
      const year = now.getFullYear();
      const month = now.getMonth() + offset;
      const start = new Date(year, month, 1);
      const end = new Date(year, month + 1, 0);
      return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
    }

    if (unit === "quarter") {
      const currentQuarter = Math.floor(now.getMonth() / 3);
      const targetQuarter = currentQuarter + offset;
      const year = now.getFullYear();
      const startMonth = targetQuarter * 3;
      const start = new Date(year, startMonth, 1);
      const end = new Date(year, startMonth + 3, 0);
      return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
    }
  }

  // Explicit periods: YYYY-MM (a whole month) and YYYY-Www (an ISO week,
  // Monday to Sunday). Both parse as `{ kind: "period" }` in the parser.
  const month = lower.match(/^(\d{4})-(\d{2})$/);
  if (month) {
    const year = Number(month[1]);
    const m = Number(month[2]);
    if (m < 1 || m > 12) return null;
    const start = new Date(year, m - 1, 1);
    const end = new Date(year, m, 0);
    return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
  }

  const week = lower.match(/^(\d{4})-w(\d{2})$/);
  if (week) {
    const start = isoWeekStart(Number(week[1]), Number(week[2]));
    if (!start) return null;
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
  }

  return null;
}

/**
 * Monday of ISO week `week` of `year`, or null when that week does not exist
 * (1 to 52, or 53 in a long year). ISO 8601: week 1 is the one holding the
 * year's first Thursday, so it can start in December of the year before.
 */
function isoWeekStart(year: number, week: number): Date | null {
  if (week < 1 || week > 53) return null;
  const jan4 = new Date(year, 0, 4);
  const jan4Day = jan4.getDay() === 0 ? 7 : jan4.getDay();
  const monday = new Date(year, 0, 4 - (jan4Day - 1) + (week - 1) * 7);
  // Week 53 of a short year rolls into the next year's week 1: the week
  // number read back is the check.
  const info = isoWeekInfo(monday);
  if (info.year !== year || info.week !== week) return null;
  return monday;
}

/** ISO week number and week-year of a date (the Thursday decides both). */
function isoWeekInfo(date: Date): { year: number; week: number } {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay() === 0 ? 7 : d.getDay();
  d.setDate(d.getDate() + 4 - day);
  const year = d.getFullYear();
  const yearStart = new Date(year, 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year, week };
}

function weekdayIndex(name: string): number {
  const days: Record<string, number> = {
    sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
    thursday: 4, friday: 5, saturday: 6,
  };
  return days[name.toLowerCase()] ?? -1;
}

function compareDates(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function evalKeyword(name: string, task: Task, parentIds: Set<string>): boolean {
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
  }
  return false;
}

function evalNoField(field: string, task: Task, parentIds: Set<string>): boolean {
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
  }
  return false;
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
