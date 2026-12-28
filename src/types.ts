export interface DueDate {
  date: string; // YYYY-MM-DD
  time?: string; // HH:MM
  tz?: string;
}

export interface TaskOrigin {
  /** url, email, issue, import, obsidian, note… (a later version may add one). */
  kind: string;
  id?: string;
  url?: string;
  /** Provider of an import (github, linear, todoist…), when there is one. */
  provider?: string;
  title?: string;
}

export interface Task {
  id: string;
  title: string;
  description?: string;
  project_id: string | null;
  parent_id?: string | null;
  section_id?: string | null;
  priority: number; // 1-4, 1=highest, 4=default
  due: DueDate | null;
  labels: string[];
  estimate_minutes?: number | null;
  deadline?: string | null; // YYYY-MM-DD
  start?: string | null; // "someday", YYYY-MM-DD, or null
  evening?: boolean;
  day_part?: "morning" | "afternoon" | null;
  energy?: "deep" | "medium" | "low" | null;
  blocked_by?: string[];
  recurrence?: string | null;
  habit?: boolean;
  /**
   * Set on the occurrence record a skipped habit day writes (the record also
   * carries `completed_at`): not a completion, the app hides it everywhere.
   */
  skipped?: boolean;
  /**
   * When the habit was graduated (unix ms): a graduated habit is in no list,
   * projection or Today limit, its records stay.
   */
  habit_graduated_at?: number | null;
  assignee_id?: string | null;
  origin?: TaskOrigin | null;
  /** Custom field values, by field definition id. */
  fields?: Record<string, unknown>;
  /**
   * Time sector: an ISO week "2026-W44", a month "2026-11", a quarter
   * "2026-Q4", or "" / null for none.
   */
  sector?: string | null;
  billable?: boolean;
  /** A service desk request: who opened it (an object) or null. */
  requester?: { name?: string; email?: string } | null;
  /** "", new, open, waiting, resolved or closed (an unknown value reads as open). */
  request_status?: string | null;
  /** "sequential" offers this task's open subtasks one at a time. */
  flow_mode?: string;
  /** Set on the occurrence record of a recurring series. */
  series_id?: string | null;
  occurrence_date?: string | null;
  /** Workspace of a task without a project (null = the default workspace). */
  workspace_id?: string | null;
  completed_at: number | null; // unix ms
  deleted_at: number | null; // unix ms
  created_at: number; // unix ms
  position?: number;
  /**
   * Local-only flag: the task is still in the outbox (creation queued while
   * offline) and has no server id yet. Never sent, never persisted in the
   * disk cache.
   */
  pending?: boolean;
  /**
   * Local-only flag: the task has unsent changes in the outbox (a queued
   * update, replayed by the next successful sync exchange). Never sent,
   * never persisted in the disk cache: it is recomputed from the queue.
   */
  queued?: boolean;
}

export interface Project {
  id: string;
  name: string;
  parent_id: string | null;
  archived?: boolean;
  deleted_at: number | null;
  position?: number;
  /** "parallel" (default), "sequential" or "area". */
  flow_mode?: string;
  /** Every task of the project is billable. */
  billable?: boolean;
  workspace_id?: string | null;
}

export interface Label {
  id: string;
  name: string;
  color?: string;
  deleted_at: number | null;
}

export interface Section {
  id: string;
  name: string;
  project_id: string;
  deleted_at: number | null;
  /**
   * When the section was archived (unix ms): the app shows an archived
   * section, and its tasks, under a folded "Archived sections" group of the
   * project instead of the project's list and board.
   */
  archived_at?: number | null;
  position?: number;
  /** "parallel", "sequential", or empty to follow the project's flow. */
  flow_mode?: string;
}

/** A custom field definition (the `field` entity of the sync log). */
export interface CustomField {
  id: string;
  name: string;
  /** text, number, date, choice, choices, link or checkbox. */
  type: string;
  project_id?: string | null;
  /**
   * Set when the field is not the project's own: a workspace id makes it a
   * workspace field (every project of that workspace), "*" a global field
   * (every project of the account), null the default workspace's. Absent for
   * a field defined on a project.
   */
  workspace_id?: string | null;
  /** A choice field's options, one per line. */
  options?: string;
  deleted_at?: number | null;
  position?: number;
}

/** One stretch of tracked work on a task (the `time_entry` entity). */
export interface TimeEntry {
  id: string;
  task_id?: string;
  started_at?: number;
  /** null while the entry is running. */
  ended_at?: number | null;
  deleted_at?: number | null;
}

export interface SyncOp {
  id: string;
  entity: string;
  entityId: string;
  field: string;
  value: unknown;
  ts: number;
  device: string;
  actor?: string;
}

export interface SyncRequest {
  device: string;
  cursor: number;
  ops: SyncOp[];
  features?: string[];
}

export interface SyncResponse {
  applied: number;
  duplicates: number;
  ops: SyncOp[];
  cursor: number;
  hasMore: boolean;
  serverTime: number;
  generation?: string;
  /**
   * Ops the server refused one by one: `{ id, reason }` (for example
   * `not_a_member` on an `assignee_id` write). The plugin sends no ops of its
   * own, so this is empty today; read anyway so a refusal is never silent.
   */
  rejected?: Array<{ id: string; reason: string }>;
  /**
   * The caller's memberships, one entry per shared project, with its members
   * (name and email): what `assigned: <name>` resolves against. Additive.
   */
  memberships?: Membership[];
  /**
   * Purge markers: entities removed from the server for good (Trash emptied,
   * retention job). The client deletes the rows and any outbox op for them.
   * Additive, listed by the docs as ignorable for older clients.
   */
  purged?: PurgeMarker[];
  /**
   * The account's workspaces, sent with every exchange: a directory, not a
   * sync scope. What `workspace: <name>` resolves against.
   */
  workspaces?: Workspace[];
}

/** One workspace of the account, as the sync response lists it. */
export interface Workspace {
  id: string;
  name?: string;
  default?: boolean;
}

/** One project membership of the account, as the sync response lists it. */
export interface Membership {
  projectId: string;
  role?: string;
  ownerId?: string;
  members?: Array<{ userId: string; name?: string; email?: string; role?: string }>;
}

/** One purged entity of the sync response (`purged`). */
export interface PurgeMarker {
  entity: string;
  entityId: string;
}

/** Kind of write kept in the offline outbox. */
export type OutboxKind = "create" | "update" | "delete";

/**
 * One write waiting for the connection to come back (outbox). The queue is
 * replayed in order, so a task created offline and then edited sends its
 * POST first and the operations queued behind it run against the server id
 * the POST returned.
 */
export interface OutboxOp {
  /**
   * Create: the Idempotency-Key sent with the POST (and the local id of the
   * placeholder row). Update/delete: a random key that only names the op.
   */
  id: string;
  kind: OutboxKind;
  /** create: body of the POST /api/v1/tasks. update: the PATCH fields. */
  payload: Partial<Task>;
  /**
   * update/delete: the task they touch. A `pending:<key>` id when the task
   * itself is still a queued creation (resolved when its POST is replayed).
   */
  taskId?: string;
  /** When the operation was queued (unix ms). */
  createdAt: number;
}

/** What the user configures: data.json, small and rewritten on every toggle. */
export interface PluginSettings {
  serverUrl: string;
  apiToken: string;
  /** Polling interval in seconds: the plugin's sync rate. */
  pollInterval: number;
  /** Edit existing tasks from the blocks (inline title, checkbox, menu,
   *  subtask button). Off = read-only blocks; clicking a task opens it in
   *  OpenTodo instead. */
  allowEdit: boolean;
  /** Clicking a task title (or its metadata line) edits the title inline.
   *  Off = the click opens the task editor modal instead, or the task page
   *  in OpenTodo when allowEdit is off too. Ctrl/Cmd+click always opens
   *  the task in OpenTodo. */
  inlineEdit: boolean;
  /** Quick-add input at the top of the blocks. */
  allowCreate: boolean;
  /** Metadata line under the title (due, priority, project, labels, badges). */
  showMeta: boolean;
  /** Ribbon icon opening the block builder (the command stays available). */
  ribbonIcon: boolean;
  connectedUser: string | null;
  connectedVersion: string | null;
}

/**
 * What the plugin tracks while it runs: state.json, next to data.json.
 *
 * Kept apart from the settings because the cache is large (about 1 MB for
 * 2 000 tasks): while both lived in data.json, toggling a setting rewrote the
 * whole cache. See src/pluginstate.ts for the split and the upgrade.
 */
export interface PluginState {
  /** Persisted sync cursor: enables incremental resume on startup. */
  syncCursor: number;
  /** Persisted generation: full reload is triggered when it changes. */
  syncGeneration: string | null;
  deviceId: string | null;
  /**
   * Disk cache of the synced data: hydrated at startup for instant
   * rendering (before the network fetch completes) and offline reading.
   */
  cache: SyncCache | null;
  /**
   * Writes made while the server was unreachable, replayed in order by the
   * next successful sync exchange (see src/outbox.ts).
   */
  outbox: OutboxOp[];
}

export interface SyncCache {
  /** Saved when the cache was written; used as created_at fallback. */
  savedAt: number;
  tasks: Task[];
  projects: Project[];
  labels: Label[];
  sections: Section[];
  /** Custom field definitions and tracked time: optional (older caches). */
  fields?: CustomField[];
  timeEntries?: TimeEntry[];
}

export const DEFAULT_SETTINGS: PluginSettings = {
  serverUrl: "",
  apiToken: "",
  pollInterval: 30,
  allowEdit: true,
  inlineEdit: true,
  allowCreate: true,
  showMeta: true,
  ribbonIcon: true,
  connectedUser: null,
  connectedVersion: null,
};

export const DEFAULT_STATE: PluginState = {
  syncCursor: 0,
  syncGeneration: null,
  deviceId: null,
  cache: null,
  outbox: [],
};
