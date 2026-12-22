export interface DueDate {
  date: string; // YYYY-MM-DD
  time?: string; // HH:MM
  tz?: string;
}

export interface TaskOrigin {
  kind: "url" | "email" | "issue" | "import" | "obsidian";
  id?: string;
  url?: string;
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
  assignee_id?: string | null;
  origin?: TaskOrigin | null;
  fields?: Record<string, unknown>;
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
}

export interface Project {
  id: string;
  name: string;
  parent_id: string | null;
  archived?: boolean;
  deleted_at: number | null;
  position?: number;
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
  position?: number;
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
  rejected?: Array<{ op: string; reason: string }>;
}

/** A task creation waiting for the connection to come back (outbox). */
export interface OutboxItem {
  /** Idempotency-Key sent with the POST — also the id of the pending row. */
  id: string;
  /** Body of the POST /api/v1/tasks that could not be sent. */
  payload: Partial<Task> & { title: string };
  /** When the creation was queued (unix ms). */
  createdAt: number;
}

export interface PluginSettings {
  serverUrl: string;
  apiToken: string;
  /** Polling interval in seconds — the plugin's sync rate. */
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
  /** Persisted sync cursor — enables incremental resume on startup. */
  syncCursor: number;
  /** Persisted generation — full reload is triggered when it changes. */
  syncGeneration: string | null;
  deviceId: string | null;
  /**
   * Disk cache of the synced data — hydrated at startup for instant
   * rendering (before the network fetch completes) and offline reading.
   */
  cache?: SyncCache | null;
  /**
   * Creations made while the server was unreachable — replayed by the next
   * successful sync exchange (see src/outbox.ts).
   */
  outbox?: OutboxItem[];
}

export interface SyncCache {
  /** Saved when the cache was written; used as created_at fallback. */
  savedAt: number;
  tasks: Task[];
  projects: Project[];
  labels: Label[];
  sections: Section[];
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
  syncCursor: 0,
  syncGeneration: null,
  deviceId: null,
  cache: null,
  outbox: [],
};
