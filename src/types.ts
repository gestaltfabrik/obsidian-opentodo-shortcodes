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

export interface PluginSettings {
  serverUrl: string;
  apiToken: string;
  pollIntervalConnected: number;
  pollIntervalDisconnected: number;
  defaultProjectId: string | null;
  connectedUser: string | null;
  connectedVersion: string | null;
  /** Persisted sync cursor — enables incremental resume on startup. */
  syncCursor: number;
  /** Persisted generation — full reload is triggered when it changes. */
  syncGeneration: string | null;
  deviceId: string | null;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  serverUrl: "",
  apiToken: "",
  pollIntervalConnected: 300_000,
  pollIntervalDisconnected: 30_000,
  defaultProjectId: null,
  connectedUser: null,
  connectedVersion: null,
  syncCursor: 0,
  syncGeneration: null,
  deviceId: null,
};
