import type { FilterNode } from "./parser";
import type { DueDate } from "../types";
import type { SyncStore } from "../sync";
import { todayStr, addDays } from "../dates";
import { resolveDateValue } from "./datevalue";

export interface FilterDefaults {
  projectId: string | null;
  due: DueDate | null;
}

export function extractDefaults(node: FilterNode, engine: SyncStore): FilterDefaults {
  const result: FilterDefaults = { projectId: null, due: null };
  walk(node, result, engine);
  return result;
}

function walk(node: FilterNode, out: FilterDefaults, engine: SyncStore): void {
  switch (node.type) {
    case "project":
      if (!out.projectId) {
        const proj = engine.findProjectByName(node.name);
        if (proj) out.projectId = proj.id;
      }
      break;
    case "comparison":
      if (node.field === "due" && node.op === "=" && !out.due) {
        const resolved = resolveDateValue(node.value);
        // A period ("this week", "2026-12"…) resolves to a range: there is
        // no single date to default a new task to.
        if (resolved?.type === "single") out.due = { date: resolved.date };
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
