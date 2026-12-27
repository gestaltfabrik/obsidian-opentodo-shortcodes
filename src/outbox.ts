import type { OutboxKind, OutboxOp, Task } from "./types";
import { blankTask, patchEntity } from "./entities";

/**
 * Offline outbox: writes made while the server is unreachable are kept in
 * data.json and replayed by the next successful sync exchange. Each entry is
 * one operation (create, update or delete) and the queue is replayed in
 * order: a task created offline and then edited sends its POST first, and
 * the operations queued behind it are pointed at the server id the POST
 * returned.
 *
 * Kept free of Obsidian imports so it can be unit-tested directly (same
 * rule as blockoptions.ts). The network side lives in SyncEngine.
 */

/** Prefix of the local id of a queued creation. */
export const PENDING_ID_PREFIX = "pending:";

/** Local id of the placeholder row shown in blocks while the create is queued. */
export function pendingTaskId(op: OutboxOp): string {
  return PENDING_ID_PREFIX + op.id;
}

/** True when the id belongs to a queued creation (no server id yet). */
export function isPendingTaskId(id: string): boolean {
  return id.startsWith(PENDING_ID_PREFIX);
}

/**
 * Placeholder task for the blocks, built from a queued creation's payload.
 * It feeds the filter and the renderer like a real task; the renderer marks
 * it (see `Task.pending`).
 */
export function pendingTaskFromOp(op: OutboxOp): Task {
  // The placeholder is the task the POST will create, so every field the
  // payload carries rides along: a hand-written list of fields dropped the
  // ones it did not name (`origin`, `deadline`, `start`, `estimate_minutes`),
  // and a row created offline no longer read like the one the server holds.
  // `patchEntity` skips what the payload leaves undefined, so the blank
  // task's defaults hold.
  const payload: Partial<Task> = { ...op.payload };
  // The payload comes back from a JSON file: the identity and the local-only
  // flags are ours, never its.
  delete payload.id;
  delete payload.pending;
  delete payload.queued;
  delete payload.created_at;
  delete payload.completed_at;
  delete payload.deleted_at;
  const task = patchEntity(
    { ...blankTask(pendingTaskId(op)), created_at: op.createdAt, pending: true },
    payload,
  );
  // Not part of the blank task's required fields: a placeholder has no parent
  // and no section, spelled out rather than left undefined.
  task.parent_id = task.parent_id ?? null;
  task.section_id = task.section_id ?? null;
  return task;
}

/**
 * Validate what was read back from data.json: keep only the operations a
 * replay can use, drop the rest. A corrupt outbox must never throw at
 * startup. Entries written before the queue held modifications have no
 * `kind`: they are creations.
 */
export function normalizeOutbox(raw: unknown): OutboxOp[] {
  if (!Array.isArray(raw)) return [];
  const ops: OutboxOp[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Partial<OutboxOp>;
    if (typeof e.id !== "string" || e.id.length === 0) continue;
    const kind: OutboxKind | undefined = e.kind === undefined ? "create" : e.kind;
    if (kind !== "create" && kind !== "update" && kind !== "delete") continue;
    // The file is JSON: check the shapes by hand (the typing is only a claim).
    const payload: unknown = e.payload;
    if (typeof payload !== "object" || payload === null) continue;
    const fields = payload as Partial<Task>;
    // A creation needs its title (the POST body); an update or a delete
    // needs the task it touches.
    if (kind === "create" && (typeof fields.title !== "string" || fields.title.length === 0)) {
      continue;
    }
    if (kind !== "create" && (typeof e.taskId !== "string" || e.taskId.length === 0)) continue;
    const op: OutboxOp = {
      id: e.id,
      kind,
      payload: fields,
      createdAt: typeof e.createdAt === "number" ? e.createdAt : Date.now(),
    };
    if (kind !== "create") op.taskId = e.taskId;
    ops.push(op);
  }
  return ops;
}
