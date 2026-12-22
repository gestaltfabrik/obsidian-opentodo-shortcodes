import { ApiError } from "./api";
import type { OpenTodoAPI } from "./api";
import type { Task, Project, Label, Section, SyncOp, DueDate, SyncCache, OutboxItem } from "./types";
import { normalizeOutbox, pendingTaskFromItem, pendingTaskId } from "./outbox";
import { isNetworkError } from "./neterror";

type Entity = Task | Project | Label | Section;

/**
 * 5xx: the server is momentarily unable to answer (restart, reverse proxy
 * waiting for the back-end, overload). Like a network error, it says nothing
 * about the request itself, so the outbox keeps the item for a later poll.
 */
function isTransientServerError(e: unknown): boolean {
  return e instanceof ApiError && e.status >= 500;
}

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
  private api: OpenTodoAPI;
  private pollIntervalMs: number;
  private startPromise: Promise<void> | null = null;
  private stopped = false;
  private syncInFlight: Promise<void> | null = null;
  private onSyncStateChange: ((state: { cursor: number; generation: string | null }) => void) | null = null;
  private onCacheChange: (() => void) | null = null;

  /** Creations waiting for the connection (persisted in data.json). */
  private outbox: OutboxItem[] = [];
  private flushInFlight: Promise<void> | null = null;
  private onOutboxChange: ((items: OutboxItem[]) => void) | null = null;
  private onOutboxError: ((item: OutboxItem, message: string) => void) | null = null;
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
      /** Persisted creations still waiting for the connection. */
      initialOutbox?: OutboxItem[] | null;
      /** Called whenever the outbox content changes (for persistence). */
      onOutboxChange?: (items: OutboxItem[]) => void;
      /** A queued creation was refused by the server (4xx) and dropped. */
      onOutboxError?: (item: OutboxItem, message: string) => void;
      /** N queued creations went through once the connection came back. */
      onOutboxSent?: (count: number) => void;
    },
  ) {
    this.api = api;
    this.deviceId = opts.deviceId ?? `obsidian-shortcodes:${crypto.randomUUID()}`;
    this.cursor = opts.initialCursor ?? 0;
    this.generation = opts.initialGeneration ?? null;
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
   * Put the queued creations back into the task map as pending placeholders,
   * so blocks show them before (or without) the network.
   */
  private materializeOutbox() {
    for (const item of this.outbox) {
      const pending = pendingTaskFromItem(item);
      this.tasks.set(pending.id, pending);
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
    fill(this.tasks, cache.tasks ?? []);
    fill(this.projects, cache.projects ?? []);
    fill(this.labels, cache.labels ?? []);
    fill(this.sections, cache.sections ?? []);
    // Hydrated data counts as "loaded" only in the offline/error sense:
    // blocks render instantly; initialLoad() still refreshes from the API
    // and replaces everything authoritatively.
  }

  /** Build a snapshot of the current maps for persistence. */
  snapshot(): SyncCache {
    return {
      savedAt: Date.now(),
      // Pending rows are local only and come back from the outbox itself.
      tasks: [...this.tasks.values()].filter((t) => !t.pending),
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
    for (const cb of this.listeners) cb();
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
        this.loadError = e instanceof Error ? e.message : String(e);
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
    this.tasks.clear();
    for (const t of tasks) this.tasks.set(t.id, t);
    this.projects.clear();
    for (const p of projects) this.projects.set(p.id, p);
    this.labels.clear();
    for (const l of labels) this.labels.set(l.id, l);
    this.sections.clear();
    for (const s of sections) this.sections.set(s.id, s);
    this.materializeOutbox();
    this.notifyCacheChange();

    // Do an initial sync exchange (from the persisted cursor if any) to
    // catch up on changes missed while the plugin was not running.
    try {
      const resp = await this.api.sync({
        device: this.deviceId,
        cursor: this.cursor,
        ops: [],
        features: ["clock_skew"],
      });
      // Pull all remaining ops
      this.applyOps(resp.ops);
      this.cursor = resp.cursor;
      if (resp.generation) this.generation = resp.generation;
      let hasMore = resp.hasMore;
      while (hasMore) {
        const next = await this.api.sync({
          device: this.deviceId,
          cursor: this.cursor,
          ops: [],
          features: ["clock_skew"],
        });
        this.applyOps(next.ops);
        this.cursor = next.cursor;
        hasMore = next.hasMore;
      }
      this.persistSyncState();
    } catch (e: unknown) {
      // If sync exchange fails, we still have REST data; log for diagnosis
      // (recurring exchange failures are visible in doSyncExchange's catch)
      console.warn("[opentodo-shortcodes] initial sync exchange failed:", e);
    }
    this.loaded = true;
    this.notifyListeners();
    try {
      await this.flushOutbox();
    } catch (e: unknown) {
      // A failure here must not turn the (already loaded) store into a load
      // error: the outbox replays again on the next exchange.
      console.warn("[opentodo-shortcodes] outbox flush after load failed:", e);
    }
  }

  private persistSyncState() {
    this.onSyncStateChange?.({ cursor: this.cursor, generation: this.generation });
  }

  /** Persisted device identity (to avoid creating a new server-side device entry on every plugin restart). */
  get persistentDeviceId(): string {
    return this.deviceId;
  }

  private applyOps(ops: SyncOp[]) {
    for (const op of ops) {
      this.applyOp(op);
    }
  }

  private applyOp(op: SyncOp) {
    switch (op.entity) {
      case "task":
        this.applyEntityOp(this.tasks, op);
        break;
      case "project":
        this.applyEntityOp(this.projects, op);
        break;
      case "label":
        this.applyEntityOp(this.labels, op);
        break;
      case "section":
        this.applyEntityOp(this.sections, op);
        break;
    }
  }

  private applyEntityOp<T extends Entity>(map: Map<string, T>, op: SyncOp) {
    let entity = map.get(op.entityId);
    if (!entity) {
      entity = { id: op.entityId } as T;
      map.set(op.entityId, entity);
    }
    (entity as unknown as Record<string, unknown>)[op.field] = op.value;
  }

  private async doSyncExchange() {
    if (this.syncInFlight) return this.syncInFlight;
    this.syncInFlight = (async () => {
      try {
        const resp = await this.api.sync({
          device: this.deviceId,
          cursor: this.cursor,
          ops: [],
          features: ["clock_skew"],
        });
        if (resp.generation && this.generation && resp.generation !== this.generation) {
          await this.initialLoad();
          return;
        }
        if (resp.ops.length > 0) {
          this.applyOps(resp.ops);
          this.cursor = resp.cursor;
          if (resp.generation) this.generation = resp.generation;
          let hasMore = resp.hasMore;
          while (hasMore) {
            const next = await this.api.sync({
              device: this.deviceId,
              cursor: this.cursor,
              ops: [],
              features: ["clock_skew"],
            });
            this.applyOps(next.ops);
            this.cursor = next.cursor;
            hasMore = next.hasMore;
          }
          this.persistSyncState();
          this.notifyCacheChange();
          this.notifyListeners();
        } else {
          this.cursor = resp.cursor;
          this.persistSyncState();
        }
        // The server answered: the connection is back, replay whatever was
        // created while it was down (no-op when the outbox is empty).
        await this.flushOutbox();
      } catch (e: unknown) {
        // Will retry on the next poll; log for diagnosis
        console.warn("[opentodo-shortcodes] sync exchange failed:", e);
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
      this.loadError = e instanceof Error ? e.message : String(e);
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
    try {
      const created = await this.api.createTask(payload, key);
      this.tasks.set(created.id, created);
      this.notifyCacheChange();
      this.notifyListeners();
      return created;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!isNetworkError(msg) && !isTransientServerError(e)) throw e;
      return this.queueCreate(payload, key);
    }
  }

  /** Creations waiting to be sent (settings counter). */
  get pendingCount(): number {
    return this.outbox.length;
  }

  /**
   * Take an item out of the queue and drop its pending row. By identity, not
   * by position: the user can remove an item while a replay is running, and
   * a `shift()` would then drop the *next* item instead of the one that was
   * sent.
   */
  private removeOutboxItem(item: OutboxItem): void {
    const i = this.outbox.indexOf(item);
    if (i >= 0) this.outbox.splice(i, 1);
    this.tasks.delete(pendingTaskId(item));
  }

  /**
   * Drop a queued creation for good: its pending row disappears from the
   * blocks and it is never sent (a mistaken entry). Takes the id of the
   * pending row, the one the blocks show (`pending:<key>`). An item whose
   * POST is already in flight cannot be recalled: if the server creates it,
   * the row becomes the real task.
   */
  dropOutboxItem(pendingId: string): void {
    const item = this.outbox.find((i) => pendingTaskId(i) === pendingId);
    if (!item) return;
    this.removeOutboxItem(item);
    this.onOutboxChange?.([...this.outbox]);
    this.notifyListeners();
  }

  /** Keep a failed creation in the outbox and show a placeholder right away. */
  private queueCreate(payload: Partial<Task> & { title: string }, key: string): Task {
    const item: OutboxItem = { id: key, payload, createdAt: Date.now() };
    this.outbox.push(item);
    const pending = pendingTaskFromItem(item);
    this.tasks.set(pending.id, pending);
    this.onOutboxChange?.([...this.outbox]);
    this.notifyListeners();
    return pending;
  }

  /**
   * Replay the queued creations now that the server answers again. Stops at
   * the first network error or 5xx (transient: the queue is kept for the next
   * poll) and at a 401/403 (the credentials are in cause, not the item); any
   * other 4xx is a permanent refusal, so the item is dropped and reported.
   */
  private async flushOutbox(): Promise<void> {
    if (this.outbox.length === 0) return;
    if (this.flushInFlight) return this.flushInFlight;
    this.flushInFlight = (async () => {
      let sent = 0;
      let dropped = false;
      while (this.outbox.length > 0) {
        const item = this.outbox[0];
        try {
          const created = await this.api.createTask(item.payload, item.id);
          this.removeOutboxItem(item);
          this.tasks.set(created.id, created);
          sent++;
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          // Still offline, or the server is having a bad moment (5xx): keep
          // the queue for the next poll.
          if (isNetworkError(msg) || isTransientServerError(e)) break;
          // Credentials refused (bad or revoked token): the whole queue would
          // fail the same way, so keep it and leave the user to fix the token.
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) break;
          // Permanent refusal of this item (400, 409, 422…): drop it, report it.
          this.removeOutboxItem(item);
          dropped = true;
          this.onOutboxError?.(item, msg);
        }
      }
      if (sent === 0 && !dropped) return;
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
    const created = await this.api.createProject(name, idempotencyKey);
    this.projects.set(created.id, created);
    this.notifyCacheChange();
    this.notifyListeners();
    return created;
  }

  /** Create a label from its name (palette command, autocomplete popup). */
  async pushCreateLabel(name: string, idempotencyKey?: string): Promise<Label> {
    const created = await this.api.createLabel(name, idempotencyKey);
    this.labels.set(created.id, created);
    this.notifyCacheChange();
    this.notifyListeners();
    return created;
  }

  async pushCompleteTask(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!task) return;
    const now = Date.now();
    await this.api.updateTask(id, { completed_at: now });
    task.completed_at = now;
    this.notifyCacheChange();
    this.notifyListeners();
  }

  async pushReopenTask(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!task) return;
    await this.api.updateTask(id, { completed_at: null });
    task.completed_at = null;
    this.notifyCacheChange();
    this.notifyListeners();
  }

  async pushUpdateTask(id: string, patch: Partial<Task>): Promise<void> {
    const updated = await this.api.updateTask(id, patch);
    this.tasks.set(updated.id, updated);
    this.notifyCacheChange();
    this.notifyListeners();
  }

  async pushDeleteTask(id: string): Promise<void> {
    await this.api.deleteTask(id);
    this.tasks.delete(id);
    this.notifyCacheChange();
    this.notifyListeners();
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
