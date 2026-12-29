import type { OutboxKind, OutboxOp, Task } from "./types";
import { blankTask, patchEntity } from "./entities";

/**
 * Offline outbox: writes made while the server is unreachable are kept in
 * state.json and replayed by the next successful sync exchange. Each entry is
 * one operation (create, update or delete) and the queue is replayed in
 * order: a task created offline and then edited sends its POST first, and
 * the operations queued behind it are pointed at the server id the POST
 * returned.
 *
 * Kept free of Obsidian imports so it can be unit-tested directly (same
 * rule as blockoptions.ts). The network side lives in SyncEngine; this module
 * owns the queue, its notification and its atomic operations.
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

/** Told the queue content (a copy) after every mutation. */
export type OutboxListener = (ops: OutboxOp[]) => void;

/**
 * The queue itself: its content, its notification and its atomic operations.
 *
 * Invariants:
 *
 * - every mutation notifies (a call that changes nothing does not);
 * - no op references a `pending:` id that is not in the queue: cancelling a
 *   creation takes its queued subtree with it, and resolving a temporary id
 *   renames every reference to it;
 * - the order of the queue is the replay order.
 *
 * The caller keeps the tasks map in step (placeholder rows, local patches);
 * this class only ever touches the ops.
 */
export class OutboxQueue {
  private ops: OutboxOp[];
  private listener: OutboxListener | null = null;

  constructor(initial: OutboxOp[] = []) {
    this.ops = normalizeOutbox(initial);
  }

  /** Register (or clear, with null) the single listener. */
  onChange(listener: OutboxListener | null): void {
    this.listener = listener;
  }

  /** The queue in replay order. Read-only: every change goes through a method. */
  get content(): readonly OutboxOp[] {
    return this.ops;
  }

  get length(): number {
    return this.ops.length;
  }

  /** Head of the queue: the op the next replay sends. */
  peek(): OutboxOp | undefined {
    return this.ops[0];
  }

  /** True when this task already has an update waiting in the queue. */
  hasUpdate(taskId: string): boolean {
    return this.ops.some((op) => op.kind === "update" && op.taskId === taskId);
  }

  /** Queue a creation under the idempotency key the POST will carry. */
  enqueueCreate(payload: Partial<Task> & { title: string }, key: string): OutboxOp {
    const op: OutboxOp = { id: key, kind: "create", payload, createdAt: Date.now() };
    this.ops.push(op);
    this.notify();
    return op;
  }

  /**
   * Queue an update. The fields are folded into the pending patch of the same
   * task when it already has one: a PATCH sets the fields it names, so the
   * last value wins without sending twice.
   */
  enqueueUpdate(taskId: string, patch: Partial<Task>): OutboxOp {
    const pending = this.ops.find((op) => op.kind === "update" && op.taskId === taskId);
    if (pending) {
      patchEntity(pending.payload, patch);
      this.notify();
      return pending;
    }
    const op: OutboxOp = {
      id: crypto.randomUUID(),
      kind: "update",
      payload: patch,
      taskId,
      createdAt: Date.now(),
    };
    this.ops.push(op);
    this.notify();
    return op;
  }

  /**
   * Queue a deletion; the queued edits of that task died with it. The title
   * rides along in the payload: the row leaves the blocks as soon as the
   * deletion is queued, so a refusal reported at the next replay would have
   * no title left to name the task (B101). The DELETE itself sends no body.
   */
  enqueueDelete(taskId: string, title = ""): OutboxOp {
    this.removeUpdates(taskId);
    const op: OutboxOp = {
      id: crypto.randomUUID(),
      kind: "delete",
      payload: title ? { title } : {},
      taskId,
      createdAt: Date.now(),
    };
    this.ops.push(op);
    this.notify();
    return op;
  }

  /**
   * Take one op out of the queue. By identity, not by position: the user can
   * remove an item while a replay is running, and a `shift()` would then drop
   * the *next* item instead of the one that was sent.
   */
  remove(op: OutboxOp): boolean {
    const i = this.ops.indexOf(op);
    if (i < 0) return false;
    this.ops.splice(i, 1);
    this.notify();
    return true;
  }

  /**
   * Remove the queued updates of a task (its deletion makes them moot).
   * Returns true when something was removed.
   */
  dropUpdates(taskId: string): boolean {
    if (!this.removeUpdates(taskId)) return false;
    this.notify();
    return true;
  }

  /**
   * Remove every queued op that touches a task the server purged for good
   * (updates and a queued deletion alike): the task no longer exists there,
   * so a replay could only fail, and the server discards late ops for a
   * purged entity anyway. Returns true when something was removed.
   */
  dropTask(taskId: string): boolean {
    let dropped = false;
    for (let i = this.ops.length - 1; i >= 0; i--) {
      if (this.ops[i].taskId === taskId) {
        this.ops.splice(i, 1);
        dropped = true;
      }
    }
    if (dropped) this.notify();
    return dropped;
  }

  /**
   * Drop a queued creation for good, with everything queued behind it. Takes
   * the id of the pending row the blocks show (`pending:<key>`). Returns the
   * pending ids that went with it, or null when the id names no queued
   * creation.
   *
   * The queued subtree goes with it: a creation queued under this one carries
   * `parent_id: "pending:<key>"`, an id that will never exist. Its POST would
   * be refused by the server (400, parent not found) and the subtask lost
   * behind an "op rejected" notice. Same for the ops queued against the
   * cancelled row. Deleting a real task already walks its subtree
   * (SyncEngine.descendantIds): this is the queued counterpart.
   */
  cancelCreate(pendingId: string): string[] | null {
    const queued = this.ops.some(
      (op) => op.kind === "create" && pendingTaskId(op) === pendingId,
    );
    if (!queued) return null;

    const doomed = new Set<string>([pendingId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const op of this.ops) {
        if (op.kind !== "create" || !op.payload.parent_id) continue;
        if (!doomed.has(op.payload.parent_id)) continue;
        const childId = pendingTaskId(op);
        if (!doomed.has(childId)) {
          doomed.add(childId);
          grew = true;
        }
      }
    }
    for (let j = this.ops.length - 1; j >= 0; j--) {
      const op = this.ops[j];
      const dead =
        op.kind === "create"
          ? doomed.has(pendingTaskId(op))
          : op.taskId !== undefined && doomed.has(op.taskId);
      if (dead) this.ops.splice(j, 1);
    }
    this.notify();
    return [...doomed];
  }

  /**
   * A queued creation got its server id: point the ops queued behind it (and
   * the subtasks waiting for it as their parent) at that id.
   */
  resolveTempId(pendingId: string, serverId: string): void {
    let changed = false;
    for (const op of this.ops) {
      if (op.taskId === pendingId) {
        op.taskId = serverId;
        changed = true;
      }
      if (op.kind === "create" && op.payload.parent_id === pendingId) {
        op.payload = { ...op.payload, parent_id: serverId };
        changed = true;
      }
    }
    if (changed) this.notify();
  }

  /** The only place the listener is called: a copy, once per mutation. */
  private notify(): void {
    this.listener?.(this.ops.slice());
  }

  /** Drop the queued updates of a task without notifying (caller does). */
  private removeUpdates(taskId: string): boolean {
    let dropped = false;
    for (let i = this.ops.length - 1; i >= 0; i--) {
      const op = this.ops[i];
      if (op.kind === "update" && op.taskId === taskId) {
        this.ops.splice(i, 1);
        dropped = true;
      }
    }
    return dropped;
  }
}
