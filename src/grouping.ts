import type { Task } from "./types";

/**
 * Section grouping of a block's matched tasks. Kept free of Obsidian imports
 * so it can be unit-tested directly (same rule as blockoptions.ts).
 */

export interface TaskGroup {
  /** Section of the group's roots, or null for the tasks that have none. */
  sectionId: string | null;
  /** Tasks shown at the top level of the group, in the filter's order. */
  roots: Task[];
  /** Subtasks indented under a root, by parent id (empty when flattened). */
  children: Map<string, Task[]>;
}

/**
 * Split the matched tasks into section groups and decide which ones are roots.
 *
 * The rule is the one of the flat list (renderer's renderTaskItems): a subtask
 * is indented under its parent only when that parent is itself a root of the
 * block. Anything else the filter matched - a subtask whose parent did not
 * match, a grandchild - is a root of its own, so a matched task is never
 * dropped (in sections mode it used to vanish).
 *
 * With `subtasks` off (the `subtasks` block option) every task is a root and
 * no subtask is indented.
 *
 * Groups come in order: the tasks without a section first, then the sections
 * in the order the filter produced them.
 */
export function groupBySection(tasks: Task[], subtasks: boolean): TaskGroup[] {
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

  const groups: TaskGroup[] = [];
  const bySection = new Map<string, TaskGroup>();
  const add = (task: Task) => {
    const key = task.section_id ?? "";
    let group = bySection.get(key);
    if (!group) {
      group = { sectionId: task.section_id ?? null, roots: [], children };
      bySection.set(key, group);
      groups.push(group);
    }
    group.roots.push(task);
  };
  for (const task of roots) if (!task.section_id) add(task);
  for (const task of roots) if (task.section_id) add(task);
  return groups;
}
