import type { Task } from "./types";
import { splitRoots } from "./tasklist";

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
 * Split the matched tasks into section groups. Which tasks are roots, and
 * which subtasks are indented under them, is decided by `splitRoots` - the
 * same rule as the flat list, so a matched task is never dropped here either
 * (in sections mode it used to vanish).
 *
 * Groups come in order: the tasks without a section first, then the sections
 * in the order the filter produced them.
 */
export function groupBySection(
  tasks: Task[],
  subtasks: boolean,
  /**
   * The section a task belongs to, as the caller resolves it. The renderer
   * passes the filter's own rule (`sectionOf` in the evaluator): a section
   * that was deleted, archived or belongs to another project counts as none,
   * so the group and its header cannot name a section the filter denies
   * (B90). Defaults to the raw `section_id`.
   */
  resolveSection: (task: Task) => string | null = (task) => task.section_id ?? null,
): TaskGroup[] {
  const { roots, children } = splitRoots(tasks, subtasks);

  const groups: TaskGroup[] = [];
  const bySection = new Map<string, TaskGroup>();
  // Resolved once per root: both loops below must agree on the answer.
  const resolved = new Map<string, string | null>();
  for (const task of roots) resolved.set(task.id, resolveSection(task));
  const add = (task: Task) => {
    const sectionId = resolved.get(task.id) ?? null;
    const key = sectionId ?? "";
    let group = bySection.get(key);
    if (!group) {
      group = { sectionId, roots: [], children };
      bySection.set(key, group);
      groups.push(group);
    }
    group.roots.push(task);
  };
  for (const task of roots) if (!resolved.get(task.id)) add(task);
  for (const task of roots) if (resolved.get(task.id)) add(task);
  return groups;
}
