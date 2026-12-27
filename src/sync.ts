import { ApiError } from "./api";
import type { OpenTodoAPI } from "./api";
import type {
  Task,
  Project,
  Label,
  Section,
  SyncOp,
  SyncResponse,
  DueDate,
  SyncCache,
  OutboxOp,
} from "./types";
import { isPendingTaskId, normalizeOutbox, pendingTaskFromOp, pendingTaskId } from "./outbox";
import {
  blankLabel,
  blankProject,
  blankSection,
  blankTask,
  normalizeLabel,
  normalizeProject,
  normalizeSection,
  normalizeTask,
  patchEntity,
} from "./entities";
import { isOfflineFailure, errorMessage } from "./neterror";

type Entity = Task | Project | Label | Section;

/**
 * 5xx: the server is momentarily unable to answer (restart, reverse proxy
 * waiting for the back-end, overload). 429 and 408 say the same thing in
 * another way: "not now" (too many requests, request timeout), never "this
 * request is wrong". Like a network error, none of them says anything about
 * the request itself, so the outbox keeps the op for a later poll.
 */
function isTransientServerError(e: unknown): boolean {
  return e instanceof ApiError && (e.status >= 500 || e.status === 429 || e.status === 408);
}

/** Offline or a bad moment on the server: the write can wait in the outbox. */
function isRetryableError(e: unknown, msg: string): boolean {
  return isOfflineFailure(msg) || isTransientServerError(e);
}

/**
 * How a write ended: applied on the server right away, or kept in the outbox
 * for a later replay. "sent" also covers a write that had nothing to send: a
 * task created offline and deleted before its creation ever left the device.
 */
export type WriteOutcome = "sent" | "queued";

/**
 * Read-only view of the synced data used by the renderer and filter
 * evaluation. SyncEngine implements it; tests use a mock. This decouples
 * UI/filter code from the network-bound engine class.
 */
export interface SyncStore {
  readonly tasks: Map<string, Task>;
  readonly projects: Map<string, Project>;
  readonly labels: Map<string, Label>;
  readonly sections: Map<string, Section>;
  readonly loaded: boolean;
  readonly loadError: string | null;

  refresh(): Promise<void>;
  retry(): Promise<void>;

  getProjectName(id: string | null): string | null;
  getLabelName(id: string): string | null;
  getSectionName(id: string | null): string | null;
  getProjectAncestors(projectId: string): string[];
  findProjectByName(name: string): Project | undefined;
  findLabelByName(name: string): Label | undefined;
}

export class SyncEngine implements SyncStore {
  private cursor = 0;
  private generation: string | null = null;
  readonly deviceId: string;
  private pollTimer: number | null = null;

  loaded = false;
  tasks: Map<string, Task> = new Map();
  projects: Map<string, Project> = new Map();
  labels: Map<string, Label> = new Map();
  sections: Map<string, Section> = new Map();

  private listeners: Set<() => void> = new Set();
  /**
   * Bumped on every change notification. A reader that memoizes a derived
   * result (a block's filtered list) keys its memo on it: any applied write,
   * sync op or setting change makes the version move.
   */
  private storeVersion = 0;
  private api: OpenTodoAPI;
  private pollIntervalMs: number;
  private startPromise: Promise<void> | null = null;
  private stopped = false;
  private syncInFlight: Promise<void> | null = null;
  private onSyncStateChange: ((state: { cursor: number; generation: string | null }) => void) | null = null;
  private onCacheChange: (() => void) | null = null;

  /** Writes waiting for the connection, in replay order (persisted in data.json). */
  private outbox: OutboxOp[] = [];
  private flushInFlight: Promise<void> | null = null;
  private onOutboxChange: ((ops: OutboxOp[]) => void) | null = null;
  private onOutboxError: ((op: OutboxOp, message: string, title: string) => void) | null = null;
  private onOutboxSent: ((count: number) => void) | null = null;

  /** Non-null when the initial load failed (server unreachable). */
  loadError: string | null = null;
  /**
   * Set when `loadError` came from the startup path (network loss at boot).
   * The retry-on-focus handler only reacts to startup failures — a user's
   * failed manual retry shouldn't be re-triggered behind their back while
   * they are, say, fixing the server URL in settings.
   */
  loadErrorFromStartup = false;

  constructor(
    api: OpenTodoAPI,
    opts: {
      /** Polling interval in milliseconds. */
      pollInterval: number;
      /** Persisted state for incremental resume. */
      initialCursor?: number;
      initialGeneration?: string | null;
      deviceId?: string | null;
      /** Called whenever cursor/generation change (for persistence). */
      onSyncStateChange?: (state: { cursor: number; generation: string | null }) => void;
      /** Persisted cache — hydrated immediately so blocks render instantly. */
      initialCache?: SyncCache | null;
      /** Called whenever the data snapshot should be persisted (debounced by the caller). */
      onCacheChange?: () => void;
      /** Persisted writes still waiting for the connection. */
      initialOutbox?: OutboxOp[] | null;
      /** Called whenever the outbox content changes (for persistence). */
      onOutboxChange?: (ops: OutboxOp[]) => void;
      /** A queued op was refused by the server (4xx) and dropped. */
      onOutboxError?: (op: OutboxOp, message: string, title: string) => void;
      /** N queued ops went through once the connection came back. */
      onOutboxSent?: (count: number) => void;
    },
  ) {
    this.api = api;
    this.deviceId = opts.deviceId ?? `obsidian-shortcodes:${crypto.randomUUID()}`;
    this.cursor = opts.initialCursor ?? 0;
    this.generation = opts.initialGeneration ?? null;
    // What is already saved: the first real change is what has to be written.
    // A freshly generated device id has never been written, so its first
    // report is forced even when the cursor does not move.
    if (opts.deviceId) {
      this.persistedCursor = this.cursor;
      this.persistedGeneration = this.generation;
    } else {
      this.persistedCursor = -1;
    }
    this.onSyncStateChange = opts.onSyncStateChange ?? null;
    this.onCacheChange = opts.onCacheChange ?? null;
    this.pollIntervalMs = Math.max(1000, opts.pollInterval);
    this.outbox = normalizeOutbox(opts.initialOutbox ?? []);
    this.onOutboxChange = opts.onOutboxChange ?? null;
    this.onOutboxError = opts.onOutboxError ?? null;
    this.onOutboxSent = opts.onOutboxSent ?? null;
    if (opts.initialCache) this.hydrateCache(opts.initialCache);
    this.materializeOutbox();
  }

  /**
   * Rebuild the local view of the queue, so blocks show the queued writes
   * before (or without) the network: a placeholder row per queued creation,
   * the queued patches applied on top of the tasks they touch (a task
   * created offline then edited shows the edited version), a queued deletion
   * hidden, and the `queued` flag that badges the rows still waiting.
   */
  private materializeOutbox() {
    for (const task of this.tasks.values()) delete task.queued;
    for (const op of this.outbox) {
      if (op.kind === "create") this.tasks.set(pendingTaskId(op), pendingTaskFromOp(op));
    }
    for (const op of this.outbox) {
      if (op.kind !== "delete" || !op.taskId) continue;
      this.tasks.delete(op.taskId);
    }
    for (const op of this.outbox) {
      if (op.kind !== "update" || !op.taskId) continue;
      const target = this.tasks.get(op.taskId);
      if (!target) continue;
      patchEntity(target, op.payload);
      target.queued = true;
    }
  }

  /**
   * Restore the maps from the persisted snapshot so blocks render instantly
   * (and stay readable offline) before/without the network fetch.
   */
  private hydrateCache(cache: SyncCache) {
    const fill = <T extends Entity>(map: Map<string, T>, list: T[]) => {
      for (const item of list) {
        // Never overwrite live data with cache data
        if (!map.has(item.id)) map.set(item.id, item);
      }
    };
    // A cache written by an older version can miss a field the types require
    // today: normalising here is what keeps the store's invariant.
    fill(this.tasks, (cache.tasks ?? []).map(normalizeTask));
    fill(this.projects, (cache.projects ?? []).map(normalizeProject));
    fill(this.labels, (cache.labels ?? []).map(normalizeLabel));
    fill(this.sections, (cache.sections ?? []).map(normalizeSection));
    // Hydrated data counts as "loaded" only in the offline/error sense:
    // blocks render instantly; initialLoad() still refreshes from the API
    // and replaces everything authoritatively.
  }

  /** Build a snapshot of the current maps for persistence. */
  snapshot(): SyncCache {
    return {
      savedAt: Date.now(),
      // Pending rows and the queued flag are local only: placeholders come
      // back from the outbox itself and the flag is recomputed from it.
      tasks: [...this.tasks.values()]
        .filter((t) => !t.pending)
        .map((t) => {
          const copy = { ...t };
          delete copy.pending;
          delete copy.queued;
          return copy;
        }),
      projects: [...this.projects.values()],
      labels: [...this.labels.values()],
      sections: [...this.sections.values()],
    };
  }

  private notifyCacheChange() {
    this.onCacheChange?.();
  }

  addListener(cb: () => void) {
    this.listeners.add(cb);
  }

  removeListener(cb: () => void) {
    this.listeners.delete(cb);
  }

  private notifyListeners() {
    this.storeVersion++;
    for (const cb of this.listeners) cb();
  }

  /** Changes whenever the store notifies its listeners (see notifyListeners). */
  get version(): number {
    return this.storeVersion;
  }

  async start() {
    if (this.startPromise) return this.startPromise;
    this.stopped = false;
    this.startPromise = (async () => {
      try {
        await this.initialLoad();
        this.loadError = null;
        this.loadErrorFromStartup = false;
      } catch (e: unknown) {
        this.loadError = errorMessage(e);
        this.loadErrorFromStartup = true;
        this.notifyListeners();
        return;
      }
      if (this.stopped) return;
      this.schedulePoll();
    })();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  stop() {
    this.stopped = true;
    if (this.pollTimer) {
      window.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async initialLoad() {
    const [tasks, projects, labels, sections] = await Promise.all([
      this.api.getTasks(),
      this.api.getProjects(),
      this.api.getLabels(),
      this.api.getSections(),
    ]);
    // The API is JSON over the wire: nothing guarantees it carries every
    // field the types declare (an older server, a partial answer). Normalise
    // on the way in, once, rather than guarding every reader.
    this.tasks.clear();
    for (const t of tasks) this.tasks.set(t.id, normalizeTask(t));
    this.projects.clear();
    for (const p of projects) this.projects.set(p.id, normalizeProject(p));
    this.labels.clear();
    for (const l of labels) this.labels.set(l.id, normalizeLabel(l));
    this.sections.clear();
    for (const s of sections) this.sections.set(s.id, normalizeSection(s));
    this.materializeOutbox();
    this.notifyCacheChange();

    // Do an initial sync exchange (from the persisted cursor if any) to
    // catch up on changes missed while the plugin was not running. A cursor
    // taken on another log (server restored from a backup) is detected and
    // reset inside pullOps, which then reads the new log from its start.
    try {
      await this.pullOps();
      this.clearExchangeFailure();
    } catch (e: unknown) {
      // If sync exchange fails, we still have REST data; logged once per
      // distinct failure (the poll loop reports the same one, see
      // warnExchangeFailure).
      this.warnExchangeFailure("initial sync exchange failed", e);
    }
    this.loaded = true;
    this.notifyListeners();
    try {
      await this.flushOutbox();
    } catch (e: unknown) {
      // A failure here must not turn the (already loaded) store into a load
      // error: the outbox replays again on the next exchange.
      this.warnExchangeFailure("outbox flush after load failed", e);
    }
  }

  /**
   * Persist cursor and generation — only when they actually moved: they are
   * reported at every poll, but an idle exchange answers the same cursor, and
   * the caller writes the whole plugin data (cache included) on each call.
   */
  private persistSyncState() {
    if (this.cursor === this.persistedCursor && this.generation === this.persistedGeneration) {
      return;
    }
    this.persistedCursor = this.cursor;
    this.persistedGeneration = this.generation;
    this.onSyncStateChange?.({ cursor: this.cursor, generation: this.generation });
  }

  /** Last values handed to onSyncStateChange (see persistSyncState). */
  private persistedCursor = 0;
  private persistedGeneration: string | null = null;

  /** Persisted device identity (to avoid creating a new server-side device entry on every plugin restart). */
  get persistentDeviceId(): string {
    return this.deviceId;
  }

  /** Apply a batch of ops; returns how many were applied. */
  private applyOps(ops: SyncOp[]): number {
    for (const op of ops) {
      this.applyOp(op);
    }
    return ops.length;
  }

  /**
   * Ops the server refused one by one (`rejected: [{ id, reason }]`, for
   * example `not_a_member` on an `assignee_id` write). The plugin sends no ops
   * of its own, so the list is empty today: this only makes sure a refusal
   * would be seen instead of dropped in silence.
   */
  private noteRejected(resp: SyncResponse): void {
    if (resp.rejected && resp.rejected.length > 0) {
      console.warn("[opentodo-shortcodes] sync rejected operations:", resp.rejected);
    }
  }

  /**
   * One sync exchange request at the current cursor. No `features`: the only
   * one the API documents is `push_only` (write-only devices), and this client
   * pulls (B13 sent `clock_skew`, an encryption error code, which meant
   * nothing there and would break the exchange if the server ever validated
   * the list).
   */
  private requestOps(): Promise<SyncResponse> {
    return this.api.sync({
      device: this.deviceId,
      cursor: this.cursor,
      ops: [],
    });
  }

  /**
   * Pull the operations recorded after `this.cursor`, following `hasMore`
   * until the log is drained. Returns how many were applied, and whether the
   * cursor belonged to another log than the one the server just answered
   * from (the caller then reloads everything from REST).
   *
   * The log generation guards the cursor: a cursor is a position inside one
   * log. When the server is restored from a backup it answers from a new
   * generation, where the old position means nothing, and reading from it
   * could skip every operation of the new log until the next restart. The
   * same goes for a cursor saved before the server started reporting a
   * generation: which log it belongs to is unknown. In both cases the cursor
   * is reset and the new log read from its start.
   */
  private async pullOps(): Promise<{ applied: number; generationChanged: boolean }> {
    let resp = await this.requestOps();
    const generationChanged = !!resp.generation
      && this.generation !== resp.generation
      && (this.generation !== null || this.cursor > 0);
    if (generationChanged && this.cursor > 0) {
      this.cursor = 0;
      resp = await this.requestOps();
    }
    if (resp.generation) this.generation = resp.generation;
    this.noteRejected(resp);
    let applied = this.applyOps(resp.ops);
    this.cursor = resp.cursor;
    while (resp.hasMore) {
      const cursorBefore = this.cursor;
      resp = await this.requestOps();
      this.noteRejected(resp);
      applied += this.applyOps(resp.ops);
      this.cursor = resp.cursor;
      // A server answering hasMore with the same cursor would keep this loop
      // going for good, and syncInFlight would never clear: every later
      // refresh would wait on it. Stop on a page that moved nothing.
      if (this.cursor === cursorBefore) {
        console.warn(
          `[opentodo-shortcodes] sync: hasMore with cursor ${this.cursor} unchanged, stopping`,
        );
        break;
      }
    }
    // Persisted on every pass, ops or not: the generation of a quiet log must
    // be remembered too (it is what detects a restore later).
    this.persistSyncState();
    return { applied, generationChanged };
  }

  private applyOp(op: SyncOp) {
    switch (op.entity) {
      case "task":
        this.applyEntityOp(this.tasks, op, blankTask);
        break;
      case "project":
        this.applyEntityOp(this.projects, op, blankProject);
        break;
      case "label":
        this.applyEntityOp(this.labels, op, blankLabel);
        break;
      case "section":
        this.applyEntityOp(this.sections, op, blankSection);
        break;
    }
  }

  /**
   * One op = one field written on the entity, which is created blank when this
   * device has never seen it. The merge itself lives in entities.ts
   * (`patchEntity`): this is the only place a dynamic field name is written.
   */
  private applyEntityOp<T extends Entity>(map: Map<string, T>, op: SyncOp, blank: (id: string) => T) {
    const entity = map.get(op.entityId) ?? blank(op.entityId);
    map.set(op.entityId, patchEntity(entity, { [op.field]: op.value } as Partial<T>));
  }

  /** Last failure reported by the exchange loop (see warnExchangeFailure). */
  private lastExchangeError: string | null = null;

  /**
   * Report a failed sync exchange. Logged once per distinct error: offline,
   * the poll fails the same way every 30 s, and printing the Error drags the
   * whole async chain of the poll into the console (dozens of frames per
   * failure). The message alone says enough for a network failure; anything
   * else keeps its stack.
   */
  private warnExchangeFailure(prefix: string, e: unknown): void {
    const msg = errorMessage(e);
    if (msg === this.lastExchangeError) return;
    this.lastExchangeError = msg;
    if (isOfflineFailure(msg)) console.warn(`[opentodo-shortcodes] ${prefix}: ${msg}`);
    else console.warn(`[opentodo-shortcodes] ${prefix}:`, e);
  }

  /**
   * The exchange went through again: forget the failure logged above, so a
   * later one is reported. Silent on purpose - the blocks and the queue row
   * already tell the user the connection is back, and the Obsidian lint rules
   * leave only warn/error for the console.
   */
  private clearExchangeFailure(): void {
    this.lastExchangeError = null;
  }

  private async doSyncExchange() {
    if (this.syncInFlight) return this.syncInFlight;
    this.syncInFlight = (async () => {
      try {
        const { applied, generationChanged } = await this.pullOps();
        this.clearExchangeFailure();
        if (generationChanged) {
          // The log was replaced (server restored from a backup): the cursor
          // was reset and the new log read from its start, but what the
          // restored backup no longer holds is still in our maps - only a
          // REST reload drops it.
          await this.initialLoad();
          return;
        }
        if (applied > 0) {
          this.notifyCacheChange();
          this.notifyListeners();
        }
        // The server answered: the connection is back, replay whatever was
        // created while it was down (no-op when the outbox is empty).
        await this.flushOutbox();
      } catch (e: unknown) {
        // Will retry on the next poll; logged once per distinct failure.
        this.warnExchangeFailure("sync exchange failed", e);
      } finally {
        this.syncInFlight = null;
      }
    })();
    return this.syncInFlight;
  }

  /** Force a sync exchange now (e.g. refresh button), coalescing calls. */
  async refresh(): Promise<void> {
    // If an exchange is already in flight, wait for it to settle, then run
    // a fresh one — the in-flight exchange may have been issued before the
    // user clicked, with a stale cursor.
    if (this.syncInFlight) {
      await this.syncInFlight.catch(() => {});
    }
    await this.doSyncExchange();
  }

  /** Retry the initial load after a failure (e.g. retry button). */
  async retry(): Promise<void> {
    if (this.loaded) return;
    this.stopped = false;
    try {
      await this.initialLoad();
      this.loadError = null;
      this.loadErrorFromStartup = false;
    } catch (e: unknown) {
      this.loadError = errorMessage(e);
      // Manual retry failure: do NOT set loadErrorFromStartup, so the
      // retry-on-focus handler stays out of the user's way.
      this.notifyListeners();
      return;
    }
    if (this.stopped) return;
    this.schedulePoll();
  }

  private schedulePoll() {
    // stop() clears the timer, but an in-flight exchange still calls back
    // here — without this guard a disconnected engine would keep polling.
    if (this.stopped) return;
    if (this.pollTimer) window.clearTimeout(this.pollTimer);
    this.pollTimer = window.setTimeout(() => {
      void this.doSyncExchange().then(() => this.schedulePoll());
    }, this.pollIntervalMs);
  }

  /** Polling rate changed in the settings — reschedule the pending poll. */
  setPollInterval(ms: number) {
    this.pollIntervalMs = Math.max(1000, ms);
    if (!this.stopped && this.pollTimer) this.schedulePoll();
  }

  /** Display settings changed: redraw the blocks without syncing. */
  refreshViews() {
    this.notifyListeners();
  }

  // --- Write operations ---

  /**
   * Create a task, or queue it when the server is unreachable or having a
   * bad moment (5xx). Every POST carries an Idempotency-Key: the server
   * derives the new task id from it, so replaying a queued creation (or
   * retrying after a lost response) cannot create a duplicate. A real
   * refusal (401, 400…) is thrown as before.
   */
  private async createOrQueue(payload: Partial<Task> & { title: string }): Promise<Task> {
    const key = crypto.randomUUID();
    // A subtask of a task that is itself still a queued creation cannot go
    // before its parent: queue it, the parent id is resolved on replay.
    if (payload.parent_id && isPendingTaskId(payload.parent_id)) {
      return this.queueCreate(payload, key);
    }
    try {
      const created = normalizeTask(await this.api.createTask(payload, key));
      this.tasks.set(created.id, created);
      this.notifyCacheChange();
      this.notifyListeners();
      return created;
    } catch (e: unknown) {
      const msg = errorMessage(e);
      if (!isRetryableError(e, msg)) throw e;
      return this.queueCreate(payload, key);
    }
  }

  /** Writes waiting to be sent (settings counter). */
  get pendingCount(): number {
    return this.outbox.length;
  }

  /**
   * Take an op out of the queue, and its placeholder row when it was a
   * creation. By identity, not by position: the user can remove an item while
   * a replay is running, and a `shift()` would then drop the *next* item
   * instead of the one that was sent.
   */
  private removeOutboxItem(op: OutboxOp): void {
    const i = this.outbox.indexOf(op);
    if (i >= 0) this.outbox.splice(i, 1);
    if (op.kind === "create") this.tasks.delete(pendingTaskId(op));
  }

  /**
   * Drop a queued creation for good: its pending row disappears from the
   * blocks and it is never sent (a mistaken entry). Takes the id of the
   * pending row, the one the blocks show (`pending:<key>`). The edits queued
   * behind the creation go with it; an item whose POST is already in flight
   * cannot be recalled: if the server creates it, the row becomes the real
   * task.
   */
  dropOutboxItem(pendingId: string): void {
    if (!this.cancelQueuedCreate(pendingId)) return;
    this.onOutboxChange?.([...this.outbox]);
    this.notifyListeners();
  }

  /**
   * Take a queued creation out of the queue with the ops waiting behind it
   * (edits made to that task while offline). The placeholder row goes too.
   * Returns false when the id names no queued creation.
   */
  private cancelQueuedCreate(pendingId: string): boolean {
    const i = this.outbox.findIndex(
      (op) => op.kind === "create" && pendingTaskId(op) === pendingId,
    );
    if (i < 0) return false;

    // The queued subtree goes with it. A creation queued under this one
    // carries `parent_id: "pending:<key>"`, an id that will never exist: its
    // POST would be refused by the server (400, parent not found) and the
    // subtask lost behind an "op rejected" notice. Same for the ops queued
    // against the cancelled row. Deleting a real task already walks its
    // subtree (pushDeleteTask, descendantIds): this is the queued counterpart.
    const doomed = new Set<string>([pendingId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const op of this.outbox) {
        if (op.kind !== "create" || !op.payload.parent_id) continue;
        if (!doomed.has(op.payload.parent_id)) continue;
        const childId = pendingTaskId(op);
        if (!doomed.has(childId)) {
          doomed.add(childId);
          grew = true;
        }
      }
    }
    for (let j = this.outbox.length - 1; j >= 0; j--) {
      const op = this.outbox[j];
      const dead =
        op.kind === "create"
          ? doomed.has(pendingTaskId(op))
          : op.taskId !== undefined && doomed.has(op.taskId);
      if (dead) this.outbox.splice(j, 1);
    }
    for (const id of doomed) this.tasks.delete(id);
    return true;
  }

  /**
   * Remove the queued updates of a task (its deletion makes them moot).
   * Returns true when something was removed.
   */
  private dropQueuedUpdates(taskId: string): boolean {
    let dropped = false;
    for (let i = this.outbox.length - 1; i >= 0; i--) {
      const op = this.outbox[i];
      if (op.kind === "update" && op.taskId === taskId) {
        this.outbox.splice(i, 1);
        dropped = true;
      }
    }
    return dropped;
  }

  /** Keep a failed creation in the outbox and show a placeholder right away. */
  private queueCreate(payload: Partial<Task> & { title: string }, key: string): Task {
    const op: OutboxOp = { id: key, kind: "create", payload, createdAt: Date.now() };
    this.outbox.push(op);
    const pending = pendingTaskFromOp(op);
    this.tasks.set(pending.id, pending);
    this.onOutboxChange?.([...this.outbox]);
    this.notifyListeners();
    return pending;
  }

  /**
   * Replay the queue in order now that the server answers again: a task
   * created offline is created first, then the ops queued for it run against
   * the id the POST returned. Stops at the first network error or 5xx
   * (transient: the queue is kept for the next poll) and at a 401/403 (the
   * credentials are in cause, not the op); any other 4xx is a permanent
   * refusal of that op - a 404 means the task is gone on the server (deleted
   * elsewhere) - so the op is dropped and reported, and the queue goes on.
   */
  private async flushOutbox(): Promise<void> {
    if (this.outbox.length === 0) return;
    if (this.flushInFlight) return this.flushInFlight;
    this.flushInFlight = (async () => {
      let sent = 0;
      let dropped = false;
      while (this.outbox.length > 0) {
        const op = this.outbox[0];
        try {
          await this.replayOp(op);
          sent++;
        } catch (e: unknown) {
          const msg = errorMessage(e);
          // Still offline, or the server is having a bad moment (5xx, 429,
          // 408): keep the queue for the next poll.
          if (isOfflineFailure(msg) || isTransientServerError(e)) break;
          // Credentials refused (bad or revoked token): the whole queue would
          // fail the same way, so keep it and leave the user to fix the token.
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) break;
          // Permanent refusal of this op (400, 404, 409, 422…): drop it, report it.
          this.removeOutboxItem(op);
          dropped = true;
          // The local task still carries the refused change (the outbox was
          // replayed onto it): take the server's version back. A dropped
          // creation has no task to restore (its placeholder row is gone).
          if (op.kind !== "create" && op.taskId && !isPendingTaskId(op.taskId)) {
            await this.refreshTaskFromServer(op.taskId);
          }
          this.onOutboxError?.(op, msg, this.opTitle(op));
        }
      }
      if (sent === 0 && !dropped) return;
      // What is left is replayed on top of the local tasks (a task whose
      // first op went through but whose second one is still queued keeps its
      // badge and its patched fields).
      this.materializeOutbox();
      this.onOutboxChange?.([...this.outbox]);
      this.notifyCacheChange();
      this.notifyListeners();
      if (sent > 0) this.onOutboxSent?.(sent);
    })();
    try {
      await this.flushInFlight;
    } finally {
      this.flushInFlight = null;
    }
  }

  /**
   * Replace a task with the server's version. Called after a queued op was
   * refused: `materializeOutbox` had already written the op's fields into the
   * cached task, and nothing else would ever revert them (the server never
   * accepted the change, and its next poll only carries ops for changes it
   * did record), so the blocks - and the snapshot on disk - would keep a
   * value the server never took. A 404 means the task is gone there: it
   * leaves the maps. Any other failure (network, 5xx) leaves the local copy
   * alone, the next full load will replace it.
   */
  private async refreshTaskFromServer(taskId: string): Promise<void> {
    try {
      const fresh = normalizeTask(await this.api.getTask(taskId));
      this.tasks.set(fresh.id, fresh);
    } catch (e: unknown) {
      if (e instanceof ApiError && e.status === 404) {
        this.tasks.delete(taskId);
        return;
      }
      // Anything else (network, 5xx): the local copy stays until the next
      // full load replaces it. Logged so a silent stale row can be diagnosed.
      console.warn(`[opentodo-shortcodes] refresh of task ${taskId} failed:`, e);
    }
  }

  /** Send one queued op to the server and apply its answer locally. */
  private async replayOp(op: OutboxOp): Promise<void> {
    if (op.kind === "create") {
      const created = normalizeTask(await this.api.createTask(
        op.payload as Partial<Task> & { title: string },
        op.id,
      ));
      const pendingId = pendingTaskId(op);
      this.removeOutboxItem(op);
      this.tasks.delete(pendingId);
      // Ops queued behind this creation (edited offline) now have a server
      // id to point at, and stay replayable if the queue has to wait again.
      this.resolveTempId(pendingId, created.id);
      this.tasks.set(created.id, created);
      return;
    }
    const target = op.taskId ?? "";
    if (!target || isPendingTaskId(target)) {
      // The creation it waited behind left the queue: there is nothing to
      // touch on the server (reported as a dropped op, like a 404).
      throw new ApiError(404, `OpenTodo API 404: task ${target} was never created`);
    }
    if (op.kind === "update") {
      const updated = normalizeTask(await this.api.updateTask(target, op.payload));
      this.removeOutboxItem(op);
      this.tasks.set(updated.id, updated);
      return;
    }
    await this.api.deleteTask(target);
    this.removeOutboxItem(op);
    this.tasks.delete(target);
  }

  /**
   * A queued creation got its server id: point the ops queued behind it (and
   * the subtasks waiting for it as their parent) at that id.
   */
  private resolveTempId(pendingId: string, serverId: string): void {
    for (const op of this.outbox) {
      if (op.taskId === pendingId) op.taskId = serverId;
      if (op.kind === "create" && op.payload.parent_id === pendingId) {
        op.payload = { ...op.payload, parent_id: serverId };
      }
    }
  }

  /** Task title shown in the notices about a queued op. */
  private opTitle(op: OutboxOp): string {
    if (op.kind === "create") return op.payload.title ?? "";
    return (op.taskId ? this.tasks.get(op.taskId)?.title : undefined) ?? op.payload.title ?? "";
  }

  async pushCreateTask(task: Partial<Task> & { title: string }): Promise<Task> {
    return this.createOrQueue(task);
  }

  /**
   * Create a project from its name (palette command, autocomplete popup).
   * `idempotencyKey` is passed on as Idempotency-Key, so a retry of the same
   * creation cannot leave a duplicate project behind (see createTokenEntity,
   * which keeps one key per name for the retry window).
   */
  async pushCreateProject(name: string, idempotencyKey?: string): Promise<Project> {
    const created = normalizeProject(await this.api.createProject(name, idempotencyKey));
    this.projects.set(created.id, created);
    this.notifyCacheChange();
    this.notifyListeners();
    return created;
  }

  /** Create a label from its name (palette command, autocomplete popup). */
  async pushCreateLabel(name: string, idempotencyKey?: string): Promise<Label> {
    const created = normalizeLabel(await this.api.createLabel(name, idempotencyKey));
    this.labels.set(created.id, created);
    this.notifyCacheChange();
    this.notifyListeners();
    return created;
  }

  /** Live descendants of a task (children, grandchildren…), deepest first. */
  private descendantIds(id: string): string[] {
    const childrenOf = new Map<string, string[]>();
    for (const task of this.tasks.values()) {
      if (!task.parent_id || task.deleted_at) continue;
      const list = childrenOf.get(task.parent_id) ?? [];
      list.push(task.id);
      childrenOf.set(task.parent_id, list);
    }
    const out: string[] = [];
    const seen = new Set<string>([id]);
    const walk = (parent: string) => {
      for (const child of childrenOf.get(parent) ?? []) {
        // The server refuses cycles, but a walk over local data must end.
        if (seen.has(child)) continue;
        seen.add(child);
        walk(child);
        out.push(child);
      }
    };
    walk(id);
    return out;
  }

  /**
   * Complete a task, and its open descendants with it: OpenTodo's apps do the
   * same, and the server does not cascade (the client sends one write per
   * task). Completing the parent alone would leave it done with open
   * subtasks once the app reads it.
   */
  async pushCompleteTask(id: string): Promise<WriteOutcome> {
    const task = this.tasks.get(id);
    if (!task) return "sent";
    const at = Date.now();
    const open = this.descendantIds(id).filter((childId) => !this.tasks.get(childId)?.completed_at);
    let outcome = await this.patchOrQueue(id, { completed_at: at });
    for (const childId of open) {
      const childOutcome = await this.patchOrQueue(childId, { completed_at: at });
      if (childOutcome === "queued") outcome = "queued";
    }
    return outcome;
  }

  async pushReopenTask(id: string): Promise<WriteOutcome> {
    const task = this.tasks.get(id);
    if (!task) return "sent";
    return this.patchOrQueue(id, { completed_at: null });
  }

  async pushUpdateTask(id: string, patch: Partial<Task>): Promise<WriteOutcome> {
    return this.patchOrQueue(id, patch);
  }

  /**
   * PATCH a task, or keep the change in the outbox when the server cannot be
   * reached (offline, 5xx). The change is applied to the local task either
   * way, so the block shows it and the row a *Queued* badge. A real refusal
   * (400, 404…) is thrown as before.
   */
  private async patchOrQueue(id: string, patch: Partial<Task>): Promise<WriteOutcome> {
    // A task created offline has no server id yet: its change can only wait
    // in the queue, behind the POST that will create it. An earlier change
    // of the same task is still waiting too: stay behind it, or the older
    // queued patch would overwrite this one on the next replay.
    if (isPendingTaskId(id)) return this.queueUpdate(id, patch);
    if (this.outbox.some((op) => op.kind === "update" && op.taskId === id)) {
      return this.queueUpdate(id, patch);
    }
    try {
      const updated = normalizeTask(await this.api.updateTask(id, patch));
      this.tasks.set(updated.id, updated);
      this.notifyCacheChange();
      this.notifyListeners();
      return "sent";
    } catch (e: unknown) {
      const msg = errorMessage(e);
      if (!isRetryableError(e, msg)) throw e;
      return this.queueUpdate(id, patch);
    }
  }

  /**
   * Keep a change in the outbox and apply it locally. The fields are folded
   * into the pending patch of the same task when it already has one: a PATCH
   * sets the fields it names, so the last value wins without sending twice.
   */
  private queueUpdate(taskId: string, patch: Partial<Task>): WriteOutcome {
    const pending = this.outbox.find((op) => op.kind === "update" && op.taskId === taskId);
    if (pending) {
      patchEntity(pending.payload, patch);
    } else {
      this.outbox.push({
        id: crypto.randomUUID(),
        kind: "update",
        payload: patch,
        taskId,
        createdAt: Date.now(),
      });
    }
    const task = this.tasks.get(taskId);
    if (task) {
      patchEntity(task, patch);
      task.queued = true;
    }
    this.onOutboxChange?.([...this.outbox]);
    this.notifyCacheChange();
    this.notifyListeners();
    return "queued";
  }

  /**
   * DELETE a task, or queue the deletion when the server cannot be reached.
   * A task created offline and never sent has nothing to delete on the
   * server: its queued creation, and the edits waiting behind it, are simply
   * dropped (the row is gone either way).
   */
  /**
   * Drop a queued creation that never left the device: deleting it *is* the
   * deletion, there is nothing on the server yet. Its queued edits go too.
   */
  private cancelPendingCreate(id: string): void {
    if (!this.cancelQueuedCreate(id)) {
      // No creation left in the queue: nothing was ever sent for it.
      this.tasks.delete(id);
      return;
    }
    this.onOutboxChange?.([...this.outbox]);
  }

  async pushDeleteTask(id: string): Promise<WriteOutcome> {
    if (isPendingTaskId(id)) {
      this.cancelPendingCreate(id);
      this.notifyListeners();
      return "sent";
    }
    // The whole subtree goes to the Trash, as the apps do: the server does not
    // cascade, so each task gets its own DELETE. Deepest first, so a failure
    // half-way does not leave a subtree of orphans behind its parent.
    let outcome: WriteOutcome = "sent";
    for (const taskId of [...this.descendantIds(id), id]) {
      if (isPendingTaskId(taskId)) {
        // A queued creation among the descendants: cancelling it is its
        // deletion (a DELETE on a pending id would be a 404).
        this.cancelPendingCreate(taskId);
        continue;
      }
      const one = await this.deleteOne(taskId);
      if (one === "queued") outcome = "queued";
    }
    this.notifyCacheChange();
    this.notifyListeners();
    return outcome;
  }

  /** DELETE one task, or queue it when the server cannot be reached. */
  private async deleteOne(id: string): Promise<WriteOutcome> {
    try {
      await this.api.deleteTask(id);
      this.tasks.delete(id);
      // The queued edits of that task died with it.
      if (this.dropQueuedUpdates(id)) this.onOutboxChange?.([...this.outbox]);
      return "sent";
    } catch (e: unknown) {
      const msg = errorMessage(e);
      if (e instanceof ApiError && e.status === 404) {
        // Already gone on the server (deleted elsewhere): nothing to delete
        // there, the row goes away here too. The outbox drops 404s the same
        // way, so a stale subtree cannot block the deletion of its parent.
        this.tasks.delete(id);
        // Announced like the other paths: without it the op left memory but
        // stayed in state.outbox, to come back at the next start and be
        // replayed against a task that is gone.
        if (this.dropQueuedUpdates(id)) this.onOutboxChange?.([...this.outbox]);
        return "sent";
      }
      if (!isRetryableError(e, msg)) throw e;
      return this.queueDelete(id);
    }
  }

  /** Keep a deletion in the outbox; the row disappears right away. */
  private queueDelete(taskId: string): WriteOutcome {
    this.dropQueuedUpdates(taskId);
    this.outbox.push({
      id: crypto.randomUUID(),
      kind: "delete",
      payload: {},
      taskId,
      createdAt: Date.now(),
    });
    this.tasks.delete(taskId);
    this.onOutboxChange?.([...this.outbox]);
    this.notifyCacheChange();
    this.notifyListeners();
    return "queued";
  }

  async pushCreateSubtask(
    parentId: string,
    title: string,
    defaults: { projectId: string | null; due: DueDate | null; labels?: string[] },
  ): Promise<Task> {
    const payload: Partial<Task> & { title: string } = { title };
    payload.parent_id = parentId;
    if (defaults.projectId) payload.project_id = defaults.projectId;
    if (defaults.due) payload.due = defaults.due;
    if (defaults.labels && defaults.labels.length > 0) payload.labels = defaults.labels;
    return this.createOrQueue(payload);
  }

  // Helpers for filter evaluation
  getProjectName(id: string | null): string | null {
    if (!id) return null;
    return this.projects.get(id)?.name ?? null;
  }

  getLabelName(id: string): string | null {
    return this.labels.get(id)?.name ?? null;
  }

  getSectionName(id: string | null): string | null {
    if (!id) return null;
    return this.sections.get(id)?.name ?? null;
  }

  getProjectAncestors(projectId: string): string[] {
    const ids: string[] = [projectId];
    let current = this.projects.get(projectId);
    while (current?.parent_id) {
      ids.push(current.parent_id);
      current = this.projects.get(current.parent_id);
    }
    return ids;
  }

  findProjectByName(name: string): Project | undefined {
    for (const p of this.projects.values()) {
      if (p.name.toLowerCase() === name.toLowerCase() && !p.deleted_at) return p;
    }
    return undefined;
  }

  findLabelByName(name: string): Label | undefined {
    for (const l of this.labels.values()) {
      if (l.name.toLowerCase() === name.toLowerCase() && !l.deleted_at) return l;
    }
    return undefined;
  }
}
