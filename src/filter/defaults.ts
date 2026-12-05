import type { FilterNode, DateValue } from "./parser";
import type { DueDate } from "../types";
import type { SyncEngine } from "../sync";

export interface FilterDefaults {
  projectId: string | null;
  due: DueDate | null;
}

export function extractDefaults(node: FilterNode, engine: SyncEngine): FilterDefaults {
  const result: FilterDefaults = { projectId: null, due: null };
  walk(node, result, engine);
  return result;
}

function walk(node: FilterNode, out: FilterDefaults, engine: SyncEngine): void {
  switch (node.type) {
    case "project":
      if (!out.projectId) {
        const proj = engine.findProjectByName(node.name);
        if (proj) out.projectId = proj.id;
      }
      break;
    case "comparison":
      if (node.field === "due" && node.op === "=" && !out.due) {
        const resolved = resolveDateValueToDue(node.value);
        if (resolved) out.due = resolved;
      }
      break;
    case "keyword":
      if (node.name === "today" && !out.due) {
        out.due = { date: todayStr() };
      } else if (node.name === "tomorrow" && !out.due) {
        out.due = { date: addDays(todayStr(), 1) };
      }
      break;
    case "and":
    case "or":
      walk(node.left, out, engine);
      walk(node.right, out, engine);
      break;
    default:
      break;
  }
}

function resolveDateValueToDue(value: DateValue): DueDate | null {
  switch (value.kind) {
    case "relative": {
      const today = todayStr();
      if (value.name === "today") return { date: today };
      if (value.name === "tomorrow") return { date: addDays(today, 1) };
      if (value.name === "yesterday") return { date: addDays(today, -1) };
      const dayIdx = weekdayIndex(value.name);
      if (dayIdx >= 0) {
        const now = new Date();
        const cur = now.getDay() === 0 ? 7 : now.getDay();
        const tgt = dayIdx === 0 ? 7 : dayIdx;
        let diff = tgt - cur;
        if (diff < 0) diff += 7;
        return { date: addDays(today, diff) };
      }
      return null;
    }
    case "absolute":
      return { date: value.date };
    case "offset": {
      const days = value.direction === "past" ? -value.days : value.days;
      return { date: addDays(todayStr(), days) };
    }
    default:
      return null;
  }
}

function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function weekdayIndex(name: string): number {
  const days: Record<string, number> = {
    sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
    thursday: 4, friday: 5, saturday: 6,
  };
  return days[name.toLowerCase()] ?? -1;
}
