/**
 * Block options parsing — kept free of Obsidian imports so it can be
 * unit-tested directly.
 */

export type SortMode = "priority" | "due" | "created" | "title";

export interface BlockOptions {
  filterSource: string;
  sortMode: SortMode | null;
  sortDesc: boolean;
  limit: number | null;
  more: number | null;
  subtasks: boolean;
  sections: boolean;
  /** Include completed tasks even though the filter doesn't mention them. */
  showCompleted: boolean;
  /** Hide the quick-add input (read-only dashboards). */
  noinput: boolean;
  /** Hide the metadata line (due, priority, project, labels, badges). */
  nometa: boolean;
}

export function parseBlockOptions(source: string): BlockOptions {
  const lines = source.split("\n");
  let sortMode: SortMode | null = null;
  let sortDesc = false;
  let limit: number | null = null;
  let more: number | null = null;
  let subtasks = false;
  let sections = false;
  let showCompleted = false;
  let noinput = false;
  let nometa = false;
  const filterLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim().toLowerCase();
    if (trimmed === "subtasks") {
      subtasks = true;
      continue;
    }
    if (trimmed === "sections") {
      sections = true;
      continue;
    }
    if (trimmed === "noinput") {
      noinput = true;
      continue;
    }
    if (trimmed === "nometa") {
      nometa = true;
      continue;
    }
    const showMatch = line.trim().match(/^show:\s*(.+)$/i);
    if (showMatch) {
      if (showMatch[1].trim().toLowerCase() === "completed") showCompleted = true;
      continue;
    }
    const sortMatch = line.trim().match(/^sort:\s*(.+)$/i);
    if (sortMatch) {
      const val = sortMatch[1].trim().toLowerCase();
      if (val.endsWith(" desc")) {
        sortDesc = true;
        sortMode = val.slice(0, -5).trim() as SortMode;
      } else {
        sortMode = val as SortMode;
      }
      continue;
    }
    const limitMatch = line.trim().match(/^limit:\s*(\d+)$/i);
    if (limitMatch) {
      limit = parseInt(limitMatch[1]);
      continue;
    }
    const moreMatch = line.trim().match(/^more:\s*(\d+)$/i);
    if (moreMatch) {
      more = parseInt(moreMatch[1]);
      continue;
    }
    filterLines.push(line);
  }

  return {
    filterSource: filterLines.join("\n").trim(),
    sortMode,
    sortDesc,
    limit,
    more,
    subtasks,
    sections,
    showCompleted,
    noinput,
    nometa,
  };
}
