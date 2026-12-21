import type { OpenTodoAPI } from "./api";
import type { Task, Project, Label, Section, SyncOp, DueDate, SyncCache } from "./types";

type Entity = Task | Project | Label | Section;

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
  private sseAbort: AbortController | null = null;
  private pollTimer: number | null = null;
  private sseConnected = false;
  private sseWarned = false;

  /** True while the SSE stream is up (real-time updates; otherwise polling). */
  get realtimeConnected(): boolean {
    return this.sseConnected;
  }

  /** State change: re-render listeners so the sync indicator follows. */
  private setSSEConnected(connected: boolean) {
    if (this.sseConnected === connected) return;
    this.sseConnected = connected;
    this.notifyListeners();
  }

  /**
   * Warn once: the stream is a cross-origin fetch (requestUrl buffers the
   * whole response, so it cannot stream) and OpenTodo servers answer no CORS
   * preflight — a permanent failure would otherwise be retried in silent
   * exponential backoff.
   */
  private warnSSEUnavailable(reason: unknown) {
    if (this.sseWarned) return;
    this.sseWarned = true;
    console.warn("[opentodo-shortcodes] SSE stream unavailable, polling instead:", reason);
  }
  private retryDelay = 1000;
  private maxRetryDelay = 30_000;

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
  private sseRetryTimer: number | null = null;
  private syncDebounceTimer: number | null = null;
  private syncInFlight: Promise<void> | null = null;
  private onSyncStateChange: ((state: { cursor: number; generation: string | null }) => void) | null = null;
  private onCacheChange: (() => void) | null = null;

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
      /** Polling interval in milliseconds (SSE never connects — no CORS). */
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
    },
  ) {
    this.api = api;
    this.deviceId = opts.deviceId ?? `obsidian-shortcodes:${crypto.randomUUID()}`;
    this.cursor = opts.initialCursor ?? 0;
    this.generation = opts.initialGeneration ?? null;
    this.onSyncStateChange = opts.onSyncStateChange ?? null;
    this.onCacheChange = opts.onCacheChange ?? null;
    this.pollIntervalMs = Math.max(1000, opts.pollInterval);
    if (opts.initialCache) this.hydrateCache(opts.initialCache);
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
      tasks: [...this.tasks.values()],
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
      this.connectSSE();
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
    this.sseAbort?.abort();
    this.sseAbort = null;
    if (this.pollTimer) {
      window.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.sseRetryTimer) {
      window.clearTimeout(this.sseRetryTimer);
      this.sseRetryTimer = null;
    }
    if (this.syncDebounceTimer) {
      window.clearTimeout(this.syncDebounceTimer);
      this.syncDebounceTimer = null;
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
      } catch (e: unknown) {
        // Will retry on next poll or SSE event; log for diagnosis
        console.warn("[opentodo-shortcodes] sync exchange failed:", e);
      } finally {
        this.syncInFlight = null;
      }
    })();
    return this.syncInFlight;
  }

  private connectSSE() {
    if (!this.api.configured) return;

    this.sseAbort?.abort();
    const abort = new AbortController();
    this.sseAbort = abort;

    const url = this.api.sseUrl(this.deviceId);

    void this.startSSE(url, abort.signal);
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
    this.connectSSE();
    this.schedulePoll();
  }

  private async startSSE(url: string, signal: AbortSignal) {
    if (this.stopped) return;
    try {
      // requestUrl() cannot be used here: it buffers the whole response,
      // while Server-Sent Events require incremental streaming of resp.body.
      const resp = await fetch(url, {
        headers: {
          Authorization: this.api.authHeader,
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
        },
        signal,
      });

      if (!resp.ok || !resp.body) {
        this.warnSSEUnavailable(`HTTP ${resp.status}`);
        this.setSSEConnected(false);
        this.scheduleSSERetry();
        return;
      }

      this.setSSEConnected(true);
      this.retryDelay = 1000;

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done || signal.aborted) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (line.startsWith("event: ops") || line.startsWith("data: {")) {
            this.scheduleSyncExchange();
          }
        }
      }

      if (!signal.aborted) {
        this.setSSEConnected(false);
        this.scheduleSSERetry();
      }
    } catch (e: unknown) {
      if (signal.aborted) return;
      this.warnSSEUnavailable(e);
      this.setSSEConnected(false);
      this.scheduleSSERetry();
    }
  }

  private scheduleSSERetry() {
    if (this.stopped) return;
    if (this.sseRetryTimer) window.clearTimeout(this.sseRetryTimer);
    const jitter = Math.random() * this.retryDelay * 0.5;
    const delay = this.retryDelay + jitter;
    this.retryDelay = Math.min(this.retryDelay * 2, this.maxRetryDelay);
    this.sseRetryTimer = window.setTimeout(() => {
      this.sseRetryTimer = null;
      if (this.stopped) return;
      if (!this.sseAbort) {
        // Engine was fully stopped (SSE never connected) — reconnect cleanly
        this.connectSSE();
        return;
      }
      void this.startSSE(this.api.sseUrl(this.deviceId), this.sseAbort.signal);
    }, delay);
  }

  /**
   * Debounced sync exchange: the server may push several SSE events at once
   * (one per op); without a debounce each triggers a full exchange.
   */
  private scheduleSyncExchange() {
    if (this.syncDebounceTimer) return;
    this.syncDebounceTimer = window.setTimeout(() => {
      this.syncDebounceTimer = null;
      void this.doSyncExchange();
    }, 200);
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

  async pushCreateTask(task: Partial<Task> & { title: string }): Promise<Task> {
    const created = await this.api.createTask(task);
    this.tasks.set(created.id, created);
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
    defaults: { projectId: string | null; due: DueDate | null },
  ): Promise<Task> {
    const payload: Partial<Task> & { title: string } = { title };
    payload.parent_id = parentId;
    if (defaults.projectId) payload.project_id = defaults.projectId;
    if (defaults.due) payload.due = defaults.due;
    const created = await this.api.createTask(payload);
    this.tasks.set(created.id, created);
    this.notifyCacheChange();
    this.notifyListeners();
    return created;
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
