import { ApiError } from "./api";
import type { OpenTodoAPI } from "./api";
import type {
  Task,
  Project,
  Label,
  Section,
  CustomField,
  TimeEntry,
  SyncOp,
  SyncResponse,
  DueDate,
  SyncCache,
  OutboxOp,
  Workspace,
} from "./types";
import { OutboxQueue, isPendingTaskId, pendingTaskFromOp, pendingTaskId } from "./outbox";
import {
  blankField,
  blankLabel,
  blankProject,
  blankSection,
  blankTask,
  blankTimeEntry,
  normalizeField,
  normalizeLabel,
  normalizeProject,
  normalizeSection,
  normalizeTask,
  normalizeTimeEntry,
  patchEntity,
  patchOp,
} from "./entities";
import { classifyError, errorMessage, isOfflineFailure } from "./neterror";
import { normalizeCache } from "./pluginstate";

type Entity = Task | Project | Label | Section | CustomField | TimeEntry;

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
  /** Custom field definitions (the `field` entity), for the custom filters. */
  readonly fields: Map<string, CustomField>;
  /** Tracked time (the `time_entry` entity), for `tracked`. */
  readonly timeEntries: Map<string, TimeEntry>;
  readonly loaded: boolean;
  readonly loadError: string | null;
  /** Account id of the signed-in user (from /api/v1/me), null until known. */
  readonly myUserId: string | null;

  refresh(): Promise<void>;
  retry(): Promise<void>;

  /**
   * Account ids of the members whose name or email matches, ignoring case:
   * what `assigned: <name>` resolves to. Empty when the name is unknown.
   */
  memberIdsByName(name: string): string[];

  /**
   * Workspace ids whose name matches, ignoring case (plus the default
   * workspace's id for the empty name): what `workspace: <name>` resolves to.
   */
  workspaceIdsByName(name: string): string[];

  /** Id of the account's default workspace, or null until one was received. */
  readonly defaultWorkspaceId: string | null;

  getProjectName(id: string | null): string | null;
  getLabelName(id: string): string | null;
  getSectionName(id: string | null): string | null;
  getProjectAncestors(projectId: string): string[];
  findProjectByName(name: string): Project | undefined;
  findLabelByName(name: string): Label | undefined;
}

/**
 * Fields of a queued payload that differ from `flight`, the JSON the same
 * payload was when its request left. An edit made while a PATCH is in flight
 * is folded into that op (OutboxQueue.enqueueUpdate patches the pending
 * payload): this is what the user changed meanwhile, which the server has
 * not seen, whether the request went through (B53) or was refused (B74).
 */
function fieldsEditedSince(payload: Partial<Task>, flight: string): Record<string, unknown> {
  const sent = JSON.parse(flight) as Record<string, unknown>;
  const changed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (JSON.stringify(value) !== JSON.stringify(sent[key])) changed[key] = value;
  }
  return changed;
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
  fields: Map<string, CustomField> = new Map();
  timeEntries: Map<string, TimeEntry> = new Map();
  /** The account's workspaces, replaced by every exchange (see noteWorkspaces). */
  private workspaces: Workspace[] = [];
  /** The signed-in account, read from /api/v1/me (see noteMe). */
  myUserId: string | null = null;
  /**
   * The account keeps its open subtasks open when a task is completed (the
   * app's own setting, read from /api/v1/me): `pushCompleteTask` then stops
   * cascading to the descendants.
   */
  keepOpenSubtasks = false;
  /** Members seen so far (name and email), for `assigned: <name>`. */
  private members = new Map<string, { name: string; email: string }>();

  private listeners: Set<() => void> = new Set();
  /**
   * Bumped on every change notification. A reader that memoizes a derived
   * result (a block's filtered list) keys its memo on it: any applied write,
   * sync op or setting change makes the version move.
   */
  private storeVersion = 0;
  private api: OpenTodoAPI;
  private pollIntervalMs: number;
  private loadPromise: Promise<void> | null = null;
  private stopped = false;
  private syncInFlight: Promise<void> | null = null;
  private onSyncStateChange: ((state: { cursor: number; generation: string | null }) => void) | null = null;
  private onCacheChange: (() => void) | null = null;

  /** Writes waiting for the connection, in replay order (persisted in state.json). */
  private outbox: OutboxQueue;
  private flushInFlight: Promise<void> | null = null;
  private onOutboxError: ((op: OutboxOp, message: string, title: string) => void) | null = null;
  private onOutboxSent: ((count: number) => void) | null = null;

  /**
   * A new log generation forced a REST reload that did not go through yet
   * (B76). The generation and the cursor are stored before the reload, so the
   * next exchange would see the same generation and never retry it: the
   * entities the restored backup no longer holds would stay in the maps.
   */
  private reloadPending = false;
  /**
   * Tasks whose refused change could not be reverted: the GET that reads the
   * server's version back failed (B78). Nothing would ever correct the local
   * copy (the server never accepted the change, so its log carries no op for
   * it), so these tasks stay out of the cache snapshot and are retried on the
   * next exchange.
   */
  private restorePending = new Set<string>();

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
    this.outbox = new OutboxQueue(opts.initialOutbox ?? []);
    // The queue notifies at every mutation; the engine only forwards, so
    // there is one place that decides what is written to disk (see B44).
    this.outbox.onChange((ops) => opts.onOutboxChange?.(ops));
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
   *
   * The only writer of those two flags (R24): every mutation of the queue
   * calls this instead of editing the row or the flag itself, so the local
   * view cannot drift from the queue. It also drops a placeholder row whose
   * creation left the queue (cancelled, or sent: its real task took over).
   */
  private materializeOutbox() {
    const queuedCreates = new Set<string>();
    for (const op of this.outbox.content) {
      if (op.kind === "create") queuedCreates.add(pendingTaskId(op));
    }
    for (const id of [...this.tasks.keys()]) {
      if (isPendingTaskId(id) && !queuedCreates.has(id)) this.tasks.delete(id);
    }
    for (const task of this.tasks.values()) {
      delete task.queued;
      // A real task is never pending: a stray flag (an older cache) goes.
      if (!isPendingTaskId(task.id)) delete task.pending;
    }
    for (const op of this.outbox.content) {
      if (op.kind === "create") this.tasks.set(pendingTaskId(op), pendingTaskFromOp(op));
    }
    for (const op of this.outbox.content) {
      if (op.kind !== "delete" || !op.taskId) continue;
      this.tasks.delete(op.taskId);
    }
    for (const op of this.outbox.content) {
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
  private hydrateCache(raw: SyncCache) {
    // The cache comes from a JSON file: the shape is checked here as well as
    // in normalizeState(), because the engine can also be handed a cache that
    // did not go through it. A malformed one is dropped instead of throwing
    // in the constructor, before the commands and the listeners exist (B79).
    const cache = normalizeCache(raw);
    if (!cache) return;
    const fill = <T extends Entity>(map: Map<string, T>, list: T[]) => {
      for (const item of list) {
        // Never overwrite live data with cache data
        if (!map.has(item.id)) map.set(item.id, item);
      }
    };
    // A cache written by an older version can miss a field the types require
    // today: normalising here is what keeps the store's invariant.
    fill(this.tasks, cache.tasks.map(normalizeTask));
    fill(this.projects, cache.projects.map(normalizeProject));
    fill(this.labels, cache.labels.map(normalizeLabel));
    fill(this.sections, cache.sections.map(normalizeSection));
    // Optional in the cache (written by versions that did not keep them yet).
    fill(this.fields, (cache.fields ?? []).map(normalizeField));
    fill(this.timeEntries, (cache.timeEntries ?? []).map(normalizeTimeEntry));
    // Hydrated data counts as "loaded" only in the offline/error sense:
    // blocks render instantly; initialLoad() still refreshes from the API
    // and replaces everything authoritatively.
  }

  /** Build a snapshot of the current maps for persistence. */
  snapshot(): SyncCache {
    return {
      savedAt: Date.now(),
      // Pending rows and the queued flag are local only: placeholders come
      // back from the outbox itself and the flag is recomputed from it. A
      // task carrying a refused value the server never took stays out too
      // until its restore goes through (B78).
      tasks: [...this.tasks.values()]
        .filter((t) => !t.pending && !this.restorePending.has(t.id))
        .map((t) => {
          const copy = { ...t };
          delete copy.pending;
          delete copy.queued;
          return copy;
        }),
      projects: [...this.projects.values()],
      labels: [...this.labels.values()],
      sections: [...this.sections.values()],
      fields: [...this.fields.values()],
      timeEntries: [...this.timeEntries.values()],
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
    await this.joinInitialLoad(true);
  }

  stop() {
    this.stopped = true;
    if (this.pollTimer) {
      window.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async initialLoad() {
    // The account itself, best effort: its id (`assigned: me`) and
    // `keep_open_subtasks`. Started in its own microtask so a client without
    // `me()` (or a server that refuses it) cannot take the load down with it.
    const mePromise = Promise.resolve()
      .then(() => this.api.me())
      .catch(() => null);
    // Custom field definitions and tracked time also come from the log, but
    // an install whose cursor is already past their ops would never get them:
    // read from REST too, best effort (a server that refuses, a client
    // without the route, leaves the maps as the ops will fill them).
    const fieldsPromise = Promise.resolve()
      .then(() => this.api.getFields())
      .catch(() => null);
    const entriesPromise = this.fetchTimeEntries().catch(() => null);
    const [tasks, projects, labels, sections, fields, entries, me] = await Promise.all([
      this.api.getTasks(),
      this.api.getProjects(),
      this.api.getLabels(),
      this.api.getSections(),
      fieldsPromise,
      entriesPromise,
      mePromise,
    ]);
    this.noteMe(me);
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
    if (fields) {
      this.fields.clear();
      for (const f of fields) this.fields.set(f.id, normalizeField(f));
    }
    if (entries) {
      this.timeEntries.clear();
      for (const e of entries) this.timeEntries.set(e.id, e);
    }
    // The maps now hold the server's version of everything: a restore that
    // was still pending found its answer here (B78).
    this.restorePending.clear();
    this.materializeOutbox();
    this.notifyCacheChange();

    // Do an initial sync exchange (from the persisted cursor if any) to
    // catch up on changes missed while the plugin was not running. A cursor
    // taken on another log (server restored from a backup) is detected and
    // reset inside pullOps, which then reads the new log from its start.
    try {
      // No per-page publish here: this load notifies once, below, with the
      // store complete.
      await this.pullOps(false);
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

  /** The tracked time of a task the server purged: it goes with the task. */
  private dropTimeEntries(taskId: string): void {
    for (const [id, entry] of [...this.timeEntries]) {
      if (entry.task_id === taskId) this.timeEntries.delete(id);
    }
  }

  /**
   * Apply a batch of ops; returns how many were applied. Ops for entities
   * this client does not keep (notes, comments, reminders, views…) apply
   * nothing and are not counted: counting them made every poll with a comment
   * rewrite the cache and redraw every block.
   */
  private applyOps(ops: SyncOp[]): number {
    let applied = 0;
    for (const op of ops) {
      if (this.applyOp(op)) applied++;
    }
    return applied;
  }

  /**
   * Purge markers: the server removed these entities for good (Trash emptied,
   * retention job), so no op of theirs will ever come. They leave the maps and
   * the outbox drops what it still holds for them: the server discards late
   * ops for a purged entity, and a queued write would otherwise replay
   * against a row that no longer exists. Returns how many rows were removed.
   */
  private applyPurged(resp: SyncResponse): number {
    const markers = resp.purged;
    if (!markers || markers.length === 0) return 0;
    let removed = 0;
    for (const marker of markers) {
      const { entity, entityId } = marker;
      switch (entity) {
        case "task":
          if (this.tasks.delete(entityId)) removed++;
          this.outbox.dropTask(entityId);
          this.dropTimeEntries(entityId);
          break;
        case "project":
          if (this.projects.delete(entityId)) removed++;
          // Purging a project purges its tasks and sections with it. The
          // markers name them one by one too; removing them here as well
          // keeps the store in step even when a page stops mid-cascade.
          for (const task of [...this.tasks.values()]) {
            if (task.project_id !== entityId) continue;
            this.tasks.delete(task.id);
            this.outbox.dropTask(task.id);
            this.dropTimeEntries(task.id);
            removed++;
          }
          for (const section of [...this.sections.values()]) {
            if (section.project_id === entityId) this.sections.delete(section.id);
          }
          for (const field of [...this.fields.values()]) {
            if (field.project_id === entityId) this.fields.delete(field.id);
          }
          break;
        case "label":
          if (this.labels.delete(entityId)) removed++;
          break;
        case "section":
          if (this.sections.delete(entityId)) removed++;
          break;
        case "time_entry":
          if (this.timeEntries.delete(entityId)) removed++;
          break;
        case "field":
          if (this.fields.delete(entityId)) removed++;
          break;
        default:
          // Notes, comments, reminders, views: entities this client does
          // not keep.
          break;
      }
    }
    return removed;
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
   * The account as `/api/v1/me` describes it: its id and name (the
   * `assigned:` filter, which used to compare against nothing) and
   * `keep_open_subtasks` (the app keeps a completed task's subtasks open when
   * the account asks for it; the plugin cascaded either way).
   */
  private noteMe(me: Record<string, unknown> | null): void {
    if (!me) return;
    const user = me.user as Record<string, unknown> | undefined;
    const id = typeof user?.id === "string" ? user.id : null;
    if (id) {
      this.myUserId = id;
      this.noteMember(id, user?.name, user?.email);
    }
    this.keepOpenSubtasks = me.keep_open_subtasks === true;
  }

  /**
   * One known member: the id `assigned:` compares, the name it looks up. True
   * when the member was unknown or its name or email changed.
   */
  private noteMember(userId: string, name: unknown, email: unknown): boolean {
    const entry = {
      name: typeof name === "string" ? name : "",
      email: typeof email === "string" ? email : "",
    };
    const previous = this.members.get(userId);
    if (previous && previous.name === entry.name && previous.email === entry.email) return false;
    this.members.set(userId, entry);
    return true;
  }

  /**
   * Remember the members the exchange reports (`memberships`, one list per
   * shared project): what `assigned: <name or email>` resolves against. True
   * when a new member was learned or a name or email changed.
   */
  private noteMemberships(resp: SyncResponse): boolean {
    let changed = false;
    for (const membership of resp.memberships ?? []) {
      for (const member of membership.members ?? []) {
        if (typeof member?.userId === "string" && member.userId) {
          if (this.noteMember(member.userId, member.name, member.email)) changed = true;
        }
      }
    }
    return changed;
  }

  /**
   * The account's workspaces: sent with every exchange and replaced each time
   * (a directory, not a sync scope). What `workspace: <name>` resolves
   * against, and which one is the default for a task without one. True when
   * the list differs from the one already held.
   */
  private noteWorkspaces(resp: SyncResponse): boolean {
    if (!resp.workspaces) return false;
    const next = resp.workspaces.filter((w) => typeof w?.id === "string" && w.id.length > 0);
    // The directory comes in the same shape on every exchange: comparing the
    // serialised form is enough to tell a real change from the same list.
    const changed = JSON.stringify(next) !== JSON.stringify(this.workspaces);
    this.workspaces = next;
    return changed;
  }

  workspaceIdsByName(name: string): string[] {
    const wanted = name.trim().toLowerCase();
    if (!wanted) return [];
    return this.workspaces
      .filter((w) => (w.name ?? "").toLowerCase() === wanted)
      .map((w) => w.id);
  }

  get defaultWorkspaceId(): string | null {
    return this.workspaces.find((w) => w.default === true)?.id ?? null;
  }

  /**
   * The account's tracked time, page by page (`nextCursor`). Only the two
   * dates matter here: `tracked` sums (ended_at - started_at) per task, and
   * a running entry (ended_at null) counts up to now.
   */
  private async fetchTimeEntries(): Promise<TimeEntry[]> {
    const entries: TimeEntry[] = [];
    let cursor: string | undefined;
    // A cap, so a huge account cannot turn the startup load into a long
    // chain of requests: 20 pages of 500 entries. Past that the oldest
    // entries are left out and `tracked` under-counts.
    for (let page = 0; page < 20; page++) {
      const resp = await this.api.getTimeEntries({ cursor, limit: 500 });
      for (const raw of resp.entries ?? []) {
        if (!raw?.id) continue;
        entries.push(
          normalizeTimeEntry({
            id: raw.id,
            task_id: raw.taskId,
            started_at: raw.startedAt,
            ended_at: raw.endedAt ?? null,
          }),
        );
      }
      if (!resp.nextCursor) break;
      cursor = resp.nextCursor;
    }
    return entries;
  }

  memberIdsByName(name: string): string[] {
    const wanted = name.trim().toLowerCase();
    if (!wanted) return [];
    const ids: string[] = [];
    for (const [id, member] of this.members) {
      if (member.name.toLowerCase() === wanted || member.email.toLowerCase() === wanted) {
        ids.push(id);
      }
    }
    return ids;
  }

  /**
   * One sync exchange request at the current cursor. No `features`: the list
   * the docs give (`clock_skew`, `backfill_ack`, `latest_docs`, `push_only`,
   * `invalid_ops`) names protocol additions, each of which changes what the
   * server answers, and this client implements none of them. Sending one
   * would be claiming to handle it: `push_only` is for a device that only
   * writes and this one pulls, `latest_docs` drops ops the client has to be
   * able to merge, and `invalid_ops` makes the server refuse a bad op alone
   * instead of the whole batch. (B13 sent `clock_skew`, an encryption error
   * code that meant nothing here.)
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
   *
   * Every page is published as soon as it is applied (unless `publish` is
   * false: initialLoad() notifies once the store is rebuilt from REST).
   */
  private async pullOps(publish = true): Promise<{ generationChanged: boolean }> {
    let resp = await this.requestOps();
    const generationChanged = !!resp.generation
      && this.generation !== resp.generation
      && (this.generation !== null || this.cursor > 0);
    if (generationChanged && this.cursor > 0) {
      this.cursor = 0;
      resp = await this.requestOps();
    }
    if (resp.generation) this.generation = resp.generation;
    const first = this.applyPage(resp);
    if (publish && (first.applied > 0 || first.directory)) this.publishApplied();
    while (resp.hasMore) {
      const cursorBefore = this.cursor;
      resp = await this.requestOps();
      const page = this.applyPage(resp);
      if (publish && (page.applied > 0 || page.directory)) this.publishApplied();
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
    return { generationChanged };
  }

  /** Apply one page of the exchange: notes, ops, purge markers, cursor. */
  private applyPage(resp: SyncResponse): { applied: number; directory: boolean } {
    this.noteRejected(resp);
    // Members and workspaces arrive outside the ops and feed the `assigned:`
    // and `workspace:` filters: a page that carries nothing but a renamed
    // workspace or a new member still has to publish, or the memoized
    // selection of every block keeps the old answer (B83).
    const members = this.noteMemberships(resp);
    const workspaces = this.noteWorkspaces(resp);
    const applied = this.applyOps(resp.ops) + this.applyPurged(resp);
    this.cursor = resp.cursor;
    return { applied, directory: members || workspaces };
  }

  /**
   * Publish what the pages applied so far: the queue's view is rebuilt on top
   * of the server's version (an op for a task queued for deletion recreates it
   * blank, and a queued patch must stay on top), then the blocks redraw and
   * the cache snapshot is taken.
   *
   * Called after every page, not once at the end of the drain: a page 2 that
   * failed left the ops of page 1 applied in the maps with the cursor already
   * past them, and the next exchange - which then brings nothing new - never
   * published them: invisible to the blocks and absent from the cache, for
   * good (B77).
   */
  private publishApplied(): void {
    this.materializeOutbox();
    this.notifyCacheChange();
    this.notifyListeners();
    // The published page is also what the disk must hold: a restart replays
    // from the stored cursor.
    this.persistSyncState();
  }

  /** Apply one op; false when it names an entity this client does not keep. */
  private applyOp(op: SyncOp): boolean {
    switch (op.entity) {
      case "task":
        this.applyEntityOp(this.tasks, op, blankTask);
        return true;
      case "project":
        this.applyEntityOp(this.projects, op, blankProject);
        return true;
      case "label":
        this.applyEntityOp(this.labels, op, blankLabel);
        return true;
      case "section":
        this.applyEntityOp(this.sections, op, blankSection);
        return true;
      case "field":
        this.applyEntityOp(this.fields, op, blankField);
        return true;
      case "time_entry":
        this.applyEntityOp(this.timeEntries, op, blankTimeEntry);
        return true;
      default:
        return false;
    }
  }

  /**
   * One op = one field written on the entity, which is created blank when this
   * device has never seen it. The merge itself lives in entities.ts
   * (`patchOp`, which also folds the per-key `fields.<id>` values into the
   * task's `fields` map): this is the only place a dynamic field name is
   * written.
   */
  private applyEntityOp<T extends Entity>(map: Map<string, T>, op: SyncOp, blank: (id: string) => T) {
    const entity = map.get(op.entityId) ?? blank(op.entityId);
    map.set(op.entityId, patchOp(entity, op.field, op.value));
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
        const { generationChanged } = await this.pullOps();
        this.clearExchangeFailure();
        if (generationChanged) this.reloadPending = true;
        if (this.reloadPending) {
          // The log was replaced (server restored from a backup): the cursor
          // was reset and the new log read from its start, but what the
          // restored backup no longer holds is still in our maps - only a
          // REST reload drops it. The flag stays set until the reload goes
          // through: the generation is already stored, so the next exchange
          // would not see it again and would never retry (B76).
          await this.initialLoad();
          this.reloadPending = false;
          return;
        }
        // A refused change whose server version could not be read back last
        // time (B78): the server answers again.
        if (this.restorePending.size > 0) await this.retryPendingRestores();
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
    // Manual retry: `fromStartup` false, so the failure does not set
    // loadErrorFromStartup and the retry-on-focus handler stays out of the
    // user's way.
    await this.joinInitialLoad(false);
  }

  /**
   * Run the initial load once, or join the one already in flight: `start()`
   * (startup, reconnect) and `retry()` (retry button, focus) could otherwise
   * run two loads side by side, each clearing the maps and refilling them
   * from its own REST answer.
   */
  private async joinInitialLoad(fromStartup: boolean): Promise<void> {
    if (this.loadPromise) return this.loadPromise;
    this.stopped = false;
    this.loadPromise = (async () => {
      try {
        await this.initialLoad();
        this.loadError = null;
        this.loadErrorFromStartup = false;
      } catch (e: unknown) {
        this.loadError = errorMessage(e);
        this.loadErrorFromStartup = fromStartup;
        this.notifyListeners();
        return;
      }
      if (this.stopped) return;
      this.schedulePoll();
    })();
    try {
      await this.loadPromise;
    } finally {
      this.loadPromise = null;
    }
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
      if (classifyError(e) !== "retry") throw e;
      return this.queueCreate(payload, key);
    }
  }

  /** Writes waiting to be sent (settings counter). */
  get pendingCount(): number {
    return this.outbox.length;
  }

  /**
   * Take an op out of the queue, and its placeholder row when it was a
   * creation. The queue removes it by identity, so an item the user drops
   * while a replay is running cannot take its neighbour's place.
   */
  private removeOutboxItem(op: OutboxOp): void {
    this.outbox.remove(op);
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
    this.notifyListeners();
  }

  /**
   * Take a queued creation out of the queue with the ops waiting behind it
   * (edits made to that task while offline) and its placeholder row. Returns
   * false when the id names no queued creation.
   */
  private cancelQueuedCreate(pendingId: string): boolean {
    const doomed = this.outbox.cancelCreate(pendingId);
    if (!doomed) return false;
    // The rows go with the ops: materializeOutbox drops every placeholder row
    // that no queued creation backs any more (R24).
    this.materializeOutbox();
    return true;
  }

  /** Keep a failed creation in the outbox and show a placeholder right away. */
  private queueCreate(payload: Partial<Task> & { title: string }, key: string): Task {
    const op = this.outbox.enqueueCreate(payload, key);
    this.materializeOutbox();
    this.notifyListeners();
    // The placeholder row materializeOutbox just laid down for this op.
    return this.tasks.get(pendingTaskId(op))!;
  }

  /**
   * Replay the queue in order now that the server answers again: a task
   * created offline is created first, then the ops queued for it run against
   * the id the POST returned. Stops at the first transient failure (see
   * classifyError: offline, 5xx, 429, 408 - the queue is kept for the next
   * poll) and at a credentials failure (a 401, or a 403 about the connection
   * itself: the account is in cause, not the op); any other refusal is
   * permanent for that op - a 404 means the task is gone on the server
   * (deleted elsewhere), a 403 forbidden that the role of a shared project
   * refuses this write - so the op is dropped and reported, and the queue
   * goes on. The queue tells its listener at every removal; what is left is
   * replayed on the local tasks here.
   */
  private async flushOutbox(): Promise<void> {
    if (this.outbox.length === 0) return;
    if (this.flushInFlight) return this.flushInFlight;
    this.flushInFlight = (async () => {
      let sent = 0;
      let dropped = false;
      // Ops to leave for the next exchange (see the refusal branch below).
      const later = new Set<OutboxOp>();
      // stop() (a disconnection, a reconnection) abandons the loop between
      // two ops: the API object is shared, so an op replayed once the
      // credentials moved on would be written to the account we just switched
      // to (B73). The op already in flight cannot be recalled; its answer only
      // lands in this engine's maps, which nobody reads any more.
      while (!this.stopped && this.outbox.length > 0) {
        const op = this.outbox.peek();
        if (!op) break;
        // Its turn is the next exchange: the loop sent everything queued
        // ahead of it already.
        if (later.has(op)) break;
        // The payload as it is when the request leaves: an edit made while
        // the request is in flight is folded into this very op (see
        // OutboxQueue.enqueueUpdate), so comparing with this snapshot tells
        // what the user changed meanwhile (B53 on success, B74 on a refusal).
        const flight = JSON.stringify(op.payload);
        try {
          await this.replayOp(op, flight);
          sent++;
        } catch (e: unknown) {
          // Still offline or a bad moment on the server, or credentials
          // refused: keep the queue as it is for a later replay.
          const kind = classifyError(e);
          if (kind === "retry" || kind === "credentials") break;
          // Permanent refusal of this op (400, 404, 409, 422, 403 forbidden…):
          // drop it, report it.
          if (op.kind === "create") {
            // Take the queued subtree with the refused creation: an op left
            // behind would point at a pending id that no longer exists and
            // be refused in turn (OutboxQueue's invariant).
            this.cancelQueuedCreate(pendingTaskId(op));
          } else {
            this.removeOutboxItem(op);
          }
          dropped = true;
          // The fields edited while the refused PATCH was in flight were
          // folded into the op that just came back refused: they queue again
          // on their own, or the server would never see them (B74). They wait
          // for the next exchange - retrying them here would report a second
          // refusal for the same cause.
          if (op.kind === "update" && op.taskId && !isPendingTaskId(op.taskId)) {
            const changed = fieldsEditedSince(op.payload, flight);
            if (Object.keys(changed).length > 0) {
              later.add(this.outbox.enqueueUpdate(op.taskId, changed));
            }
          }
          // The local task still carries the refused change (the outbox was
          // replayed onto it): take the server's version back. A dropped
          // creation has no task to restore (its placeholder row is gone).
          if (op.kind !== "create" && op.taskId && !isPendingTaskId(op.taskId)) {
            await this.refreshTaskFromServer(op.taskId);
          }
          this.onOutboxError?.(op, errorMessage(e), this.opTitle(op));
        }
      }
      if (sent === 0 && !dropped) return;
      // What is left is replayed on top of the local tasks (a task whose
      // first op went through but whose second one is still queued keeps its
      // badge and its patched fields).
      this.materializeOutbox();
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
   * carrying the refused value: the task is kept out of the cache snapshot
   * and the restore is retried on the next exchange (B78). True when the task
   * was restored or found gone.
   */
  private async refreshTaskFromServer(taskId: string): Promise<boolean> {
    try {
      const fresh = normalizeTask(await this.api.getTask(taskId));
      this.tasks.set(fresh.id, fresh);
      this.restorePending.delete(taskId);
      return true;
    } catch (e: unknown) {
      if (classifyError(e) === "gone") {
        this.tasks.delete(taskId);
        this.restorePending.delete(taskId);
        return true;
      }
      // Anything else (network, 5xx): the local copy stays until a later
      // exchange restores it. Logged once, when the task enters the pending
      // set: a server that stays down would otherwise print it on every poll.
      const alreadyPending = this.restorePending.has(taskId);
      this.restorePending.add(taskId);
      if (!alreadyPending) {
        console.warn(`[opentodo-shortcodes] refresh of task ${taskId} failed:`, e);
      }
      return false;
    }
  }

  /**
   * Retry the server version of the tasks whose refused change could not be
   * reverted when the op was dropped (B78). Nothing else would fix them: the
   * server never took the change, so no op of its log ever names it.
   */
  private async retryPendingRestores(): Promise<void> {
    let restored = false;
    for (const taskId of [...this.restorePending]) {
      if (await this.refreshTaskFromServer(taskId)) restored = true;
    }
    if (!restored) return;
    // A queued patch of the same task must stay on top of the version read
    // back (the task object was just replaced).
    this.materializeOutbox();
    this.notifyCacheChange();
    this.notifyListeners();
  }

  /**
   * Send one queued op to the server and apply its answer locally. `flight` is
   * the op's payload as it was when the request left (see flushOutbox).
   */
  private async replayOp(op: OutboxOp, flight: string): Promise<void> {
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
      this.outbox.resolveTempId(pendingId, created.id);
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
      // An edit made while the PATCH is in flight is folded into this very op
      // (OutboxQueue.enqueueUpdate patches the pending payload): the body sent
      // is the one below, so anything that changed since has to survive the
      // removal of the op, or it would disappear from the server and the
      // screen.
      const updated = normalizeTask(await this.api.updateTask(target, op.payload));
      const changed = fieldsEditedSince(op.payload, flight);
      this.removeOutboxItem(op);
      if (Object.keys(changed).length > 0) {
        this.outbox.enqueueUpdate(target, changed);
      }
      this.tasks.set(updated.id, updated);
      return;
    }
    try {
      await this.api.deleteTask(target);
    } catch (e: unknown) {
      // Already gone on the server (deleted elsewhere): the deletion is
      // done, as `deleteOne` reads the same 404. Dropping the op is not a
      // failure to report.
      if (classifyError(e) !== "gone") throw e;
    }
    this.removeOutboxItem(op);
    this.tasks.delete(target);
  }

  /**
   * Task title shown in the notices about a queued op. A queued deletion
   * carries its title in the payload: the row leaves the blocks as soon as
   * the deletion is queued, and a refused deletion whose restore GET also
   * fails would otherwise be announced with no name at all (B101).
   */
  private opTitle(op: OutboxOp): string {
    if (op.kind === "create") return op.payload.title ?? "";
    return (op.taskId ? this.tasks.get(op.taskId)?.title : undefined) || op.payload.title || "";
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
   *
   * An account that asked to keep its open subtasks open (`keep_open_subtasks`
   * in /api/v1/me) gets the single write instead: cascading then contradicts
   * the setting the app itself follows.
   */
  async pushCompleteTask(id: string): Promise<WriteOutcome> {
    const task = this.tasks.get(id);
    if (!task) return "sent";
    const at = Date.now();
    if (this.keepOpenSubtasks) return this.patchOrQueue(id, { completed_at: at });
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
    if (this.outbox.hasUpdate(id)) return this.queueUpdate(id, patch);
    try {
      const updated = normalizeTask(await this.api.updateTask(id, patch));
      this.tasks.set(updated.id, updated);
      this.notifyCacheChange();
      this.notifyListeners();
      return "sent";
    } catch (e: unknown) {
      if (classifyError(e) !== "retry") throw e;
      return this.queueUpdate(id, patch);
    }
  }

  /** Keep a change in the outbox (folded into the pending patch) and apply it locally. */
  private queueUpdate(taskId: string, patch: Partial<Task>): WriteOutcome {
    this.outbox.enqueueUpdate(taskId, patch);
    // The fields and the queued flag come from the queue, through the one
    // writer (R24): the row reads exactly what the replay will send.
    this.materializeOutbox();
    this.notifyCacheChange();
    this.notifyListeners();
    return "queued";
  }

  /**
   * Drop a queued creation that never left the device: deleting it *is* the
   * deletion, there is nothing on the server yet. Its queued edits go too.
   */
  private cancelPendingCreate(id: string): void {
    if (!this.cancelQueuedCreate(id)) {
      // No creation left in the queue: nothing was ever sent for it.
      this.tasks.delete(id);
    }
  }

  /**
   * DELETE a task, or queue the deletion when the server cannot be reached.
   * A task created offline and never sent has nothing to delete on the
   * server: its queued creation, and the edits waiting behind it, are simply
   * dropped (the row is gone either way).
   */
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
      this.outbox.dropUpdates(id);
      return "sent";
    } catch (e: unknown) {
      const kind = classifyError(e);
      if (kind === "gone") {
        // Already gone on the server (deleted elsewhere): nothing to delete
        // there, the row goes away here too. The outbox drops 404s the same
        // way, so a stale subtree cannot block the deletion of its parent.
        this.tasks.delete(id);
        // Announced like the other paths (the queue notifies its listener):
        // without it the op left memory but stayed in state.outbox, to come
        // back at the next start and be replayed against a task that is gone.
        this.outbox.dropUpdates(id);
        return "sent";
      }
      if (kind !== "retry") throw e;
      return this.queueDelete(id);
    }
  }

  /** Keep a deletion in the outbox; the row disappears right away. */
  private queueDelete(taskId: string): WriteOutcome {
    // The row leaves the blocks here, so the op keeps the title: a refusal
    // reported at the next replay still names the task (B101).
    this.outbox.enqueueDelete(taskId, this.tasks.get(taskId)?.title ?? "");
    // The row goes with the op (materializeOutbox hides a queued deletion).
    this.materializeOutbox();
    this.notifyCacheChange();
    this.notifyListeners();
    return "queued";
  }

  async pushCreateSubtask(
    parentId: string,
    title: string,
    defaults: {
      projectId: string | null;
      due: DueDate | null;
      labels?: string[];
      priority?: number | null;
    },
  ): Promise<Task> {
    const payload: Partial<Task> & { title: string } = { title };
    payload.parent_id = parentId;
    if (defaults.projectId) payload.project_id = defaults.projectId;
    if (defaults.due) payload.due = defaults.due;
    if (defaults.labels && defaults.labels.length > 0) payload.labels = defaults.labels;
    if (defaults.priority !== undefined && defaults.priority !== null) {
      payload.priority = defaults.priority;
    }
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
    // A walk over local data must end: the REST routes refuse a cycle of
    // projects, but a state.json restored or edited, or an op log the server
    // accepted without the tree check, can still hold one, and the recursive
    // `##Project` filter and the custom-field lookup run this for every task
    // on the main thread (B89). Same guard as descendantIds().
    const seen = new Set<string>(ids);
    let current = this.projects.get(projectId);
    while (current?.parent_id && !seen.has(current.parent_id)) {
      ids.push(current.parent_id);
      seen.add(current.parent_id);
      current = this.projects.get(current.parent_id);
    }
    return ids;
  }

  findProjectByName(name: string): Project | undefined {
    for (const p of this.projects.values()) {
      // An archived project is out of the lists and out of the autocomplete:
      // a task created there would be hidden from every block, so a typed
      // `#Archived` token attaches nothing instead.
      if (p.name.toLowerCase() === name.toLowerCase() && !p.deleted_at && !p.archived) return p;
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
