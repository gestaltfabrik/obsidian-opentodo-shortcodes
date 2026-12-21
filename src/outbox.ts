import type { OutboxItem, Task } from "./types";

/**
 * Offline outbox: creations made while the server is unreachable are kept
 * in data.json and replayed by the next successful sync exchange.
 *
 * Kept free of Obsidian imports so it can be unit-tested directly (same
 * rule as blockoptions.ts). The network side lives in SyncEngine.
 */

/** Prefix of the local id of a queued creation. */
export const PENDING_ID_PREFIX = "pending:";

/** Local id of the placeholder row shown in blocks while the create is queued. */
export function pendingTaskId(item: OutboxItem): string {
  return PENDING_ID_PREFIX + item.id;
}

/** True when the id belongs to a queued creation (no server id yet). */
export function isPendingTaskId(id: string): boolean {
  return id.startsWith(PENDING_ID_PREFIX);
}

/**
 * Placeholder task for the blocks, built from the queued payload. It feeds
 * the filter and the renderer like a real task; the renderer keeps it
 * read-only and marks it (see `Task.pending`).
 */
export function pendingTaskFromItem(item: OutboxItem): Task {
  const p = item.payload;
  return {
    id: pendingTaskId(item),
    title: p.title,
    description: p.description,
    project_id: p.project_id ?? null,
    parent_id: p.parent_id ?? null,
    section_id: p.section_id ?? null,
    priority: p.priority ?? 4,
    due: p.due ?? null,
    labels: p.labels ?? [],
    completed_at: null,
    deleted_at: null,
    created_at: item.createdAt,
    pending: true,
  };
}

/**
 * Validate what was read back from data.json: keep only the entries a
 * replay can use (an idempotency key and a title), drop the rest. A corrupt
 * outbox must never throw at startup.
 */
export function normalizeOutbox(raw: unknown): OutboxItem[] {
  if (!Array.isArray(raw)) return [];
  const items: OutboxItem[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Partial<OutboxItem>;
    if (typeof e.id !== "string" || e.id.length === 0) continue;
    const payload = e.payload as Partial<Task> | undefined;
    if (typeof payload !== "object" || payload === null) continue;
    if (typeof payload.title !== "string" || payload.title.length === 0) continue;
    items.push({
      id: e.id,
      payload: payload as OutboxItem["payload"],
      createdAt: typeof e.createdAt === "number" ? e.createdAt : Date.now(),
    });
  }
  return items;
}
