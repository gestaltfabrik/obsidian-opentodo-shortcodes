import type { OpenTodoAPI } from "./api";
import type { Task, Project, Label, Section, SyncOp } from "./types";

type Entity = Task | Project | Label | Section;

export class SyncEngine {
  private cursor = 0;
  private generation: string | null = null;
  readonly deviceId: string;
  private sseAbort: AbortController | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private sseConnected = false;
  private retryDelay = 1000;
  private maxRetryDelay = 30_000;

  loaded = false;
  tasks: Map<string, Task> = new Map();
  projects: Map<string, Project> = new Map();
  labels: Map<string, Label> = new Map();
  sections: Map<string, Section> = new Map();

  private listeners: Set<() => void> = new Set();
  private api: OpenTodoAPI;
  private pollIntervalConnected: number;
  private pollIntervalDisconnected: number;

  constructor(
    api: OpenTodoAPI,
    opts: { pollIntervalConnected: number; pollIntervalDisconnected: number },
  ) {
    this.api = api;
    this.deviceId = `obsidian-shortcodes:${crypto.randomUUID()}`;
    this.pollIntervalConnected = opts.pollIntervalConnected;
    this.pollIntervalDisconnected = opts.pollIntervalDisconnected;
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
    await this.initialLoad();
    this.connectSSE();
    this.schedulePoll();
  }

  stop() {
    this.sseAbort?.abort();
    this.sseAbort = null;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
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

    // Do an initial sync exchange to get a cursor
    try {
      const resp = await this.api.sync({
        device: this.deviceId,
        cursor: 0,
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
    } catch {
      // If sync exchange fails, we still have REST data
    }
    this.loaded = true;
    this.notifyListeners();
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
        this.notifyListeners();
      } else {
        this.cursor = resp.cursor;
      }
    } catch {
      // Will retry on next poll or SSE event
    }
  }

  private connectSSE() {
    if (!this.api.configured) return;

    this.sseAbort?.abort();
    const abort = new AbortController();
    this.sseAbort = abort;

    const url = this.api.sseUrl(this.deviceId);

    this.startSSE(url, abort.signal);
  }

  private async startSSE(url: string, signal: AbortSignal) {
    try {
      const resp = await fetch(url, {
        headers: {
          Authorization: this.api.authHeader,
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
        },
        signal,
      });

      if (!resp.ok || !resp.body) {
        this.sseConnected = false;
        this.scheduleSSERetry(signal);
        return;
      }

      this.sseConnected = true;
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
            this.doSyncExchange();
          }
        }
      }

      if (!signal.aborted) {
        this.sseConnected = false;
        this.scheduleSSERetry(signal);
      }
    } catch {
      if (signal.aborted) return;
      this.sseConnected = false;
      this.scheduleSSERetry(signal);
    }
  }

  private scheduleSSERetry(signal: AbortSignal) {
    const jitter = Math.random() * this.retryDelay * 0.5;
    const delay = this.retryDelay + jitter;
    this.retryDelay = Math.min(this.retryDelay * 2, this.maxRetryDelay);
    setTimeout(() => {
      if (!signal.aborted) {
        this.startSSE(this.api.sseUrl(this.deviceId), signal);
      }
    }, delay);
  }

  private schedulePoll() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    const interval = this.sseConnected
      ? this.pollIntervalConnected
      : this.pollIntervalDisconnected;
    this.pollTimer = setTimeout(async () => {
      await this.doSyncExchange();
      this.schedulePoll();
    }, interval);
  }

  // --- Write operations ---

  async pushCreateTask(task: Partial<Task> & { title: string }): Promise<Task> {
    const created = await this.api.createTask(task);
    this.tasks.set(created.id, created);
    this.notifyListeners();
    return created;
  }

  async pushCompleteTask(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!task) return;
    const now = Date.now();
    await this.api.updateTask(id, { completed_at: now });
    task.completed_at = now;
    this.notifyListeners();
  }

  async pushReopenTask(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!task) return;
    await this.api.updateTask(id, { completed_at: null });
    task.completed_at = null;
    this.notifyListeners();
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
