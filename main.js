var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/main.ts
var main_exports = {};
__export(main_exports, {
  default: () => OpenTodoShortcodesPlugin
});
module.exports = __toCommonJS(main_exports);
var import_obsidian17 = require("obsidian");

// src/types.ts
var DEFAULT_SETTINGS = {
  serverUrl: "",
  apiToken: "",
  pollInterval: 30,
  allowEdit: true,
  inlineEdit: true,
  allowCreate: true,
  showMeta: true,
  ribbonIcon: true,
  connectedUser: null,
  connectedVersion: null
};
var DEFAULT_STATE = {
  syncCursor: 0,
  syncGeneration: null,
  deviceId: null,
  cache: null,
  outbox: []
};

// src/entities.ts
function blankTask(id) {
  return {
    id,
    title: "",
    project_id: null,
    priority: 4,
    due: null,
    labels: [],
    completed_at: null,
    deleted_at: null,
    created_at: 0
  };
}
function blankProject(id) {
  return { id, name: "", parent_id: null, deleted_at: null };
}
function blankLabel(id) {
  return { id, name: "", deleted_at: null };
}
function blankSection(id) {
  return { id, name: "", project_id: "", deleted_at: null };
}
function blankField(id) {
  return { id, name: "", type: "", deleted_at: null };
}
function blankTimeEntry(id) {
  return { id, started_at: 0, ended_at: null, deleted_at: null };
}
function patchEntity(target, patch) {
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (value !== void 0) target[key] = value;
  }
  return target;
}
function patchOp(target, field, value) {
  const nested = /^fields\.(.+)$/.exec(field);
  if (!nested) return patchEntity(target, { [field]: value });
  const holder = target;
  holder.fields = { ...holder.fields ?? {}, [nested[1]]: value };
  return target;
}
function normalizeTask(raw) {
  return patchEntity(blankTask(raw.id), raw);
}
function normalizeProject(raw) {
  return patchEntity(blankProject(raw.id), raw);
}
function normalizeLabel(raw) {
  return patchEntity(blankLabel(raw.id), raw);
}
function normalizeSection(raw) {
  return patchEntity(blankSection(raw.id), raw);
}
function normalizeField(raw) {
  return patchEntity(blankField(raw.id), raw);
}
function normalizeTimeEntry(raw) {
  return patchEntity(blankTimeEntry(raw.id), raw);
}

// src/outbox.ts
var PENDING_ID_PREFIX = "pending:";
function pendingTaskId(op) {
  return PENDING_ID_PREFIX + op.id;
}
function isPendingTaskId(id) {
  return id.startsWith(PENDING_ID_PREFIX);
}
function pendingTaskFromOp(op) {
  const payload = { ...op.payload };
  delete payload.id;
  delete payload.pending;
  delete payload.queued;
  delete payload.created_at;
  delete payload.completed_at;
  delete payload.deleted_at;
  const task = patchEntity(
    { ...blankTask(pendingTaskId(op)), created_at: op.createdAt, pending: true },
    payload
  );
  task.parent_id = task.parent_id ?? null;
  task.section_id = task.section_id ?? null;
  return task;
}
function normalizeOutbox(raw) {
  if (!Array.isArray(raw)) return [];
  const ops = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry;
    if (typeof e.id !== "string" || e.id.length === 0) continue;
    const kind = e.kind === void 0 ? "create" : e.kind;
    if (kind !== "create" && kind !== "update" && kind !== "delete") continue;
    const payload = e.payload;
    if (typeof payload !== "object" || payload === null) continue;
    const fields = payload;
    if (kind === "create" && (typeof fields.title !== "string" || fields.title.length === 0)) {
      continue;
    }
    if (kind !== "create" && (typeof e.taskId !== "string" || e.taskId.length === 0)) continue;
    const op = {
      id: e.id,
      kind,
      payload: fields,
      createdAt: typeof e.createdAt === "number" ? e.createdAt : Date.now()
    };
    if (kind !== "create") op.taskId = e.taskId;
    ops.push(op);
  }
  return ops;
}
var OutboxQueue = class {
  ops;
  listener = null;
  constructor(initial = []) {
    this.ops = normalizeOutbox(initial);
  }
  /** Register (or clear, with null) the single listener. */
  onChange(listener) {
    this.listener = listener;
  }
  /** The queue in replay order. Read-only: every change goes through a method. */
  get content() {
    return this.ops;
  }
  get length() {
    return this.ops.length;
  }
  /** Head of the queue: the op the next replay sends. */
  peek() {
    return this.ops[0];
  }
  /** True when this task already has an update waiting in the queue. */
  hasUpdate(taskId) {
    return this.ops.some((op) => op.kind === "update" && op.taskId === taskId);
  }
  /** Queue a creation under the idempotency key the POST will carry. */
  enqueueCreate(payload, key) {
    const op = { id: key, kind: "create", payload, createdAt: Date.now() };
    this.ops.push(op);
    this.notify();
    return op;
  }
  /**
   * Queue an update. The fields are folded into the pending patch of the same
   * task when it already has one: a PATCH sets the fields it names, so the
   * last value wins without sending twice.
   */
  enqueueUpdate(taskId, patch) {
    const pending = this.ops.find((op2) => op2.kind === "update" && op2.taskId === taskId);
    if (pending) {
      patchEntity(pending.payload, patch);
      this.notify();
      return pending;
    }
    const op = {
      id: crypto.randomUUID(),
      kind: "update",
      payload: patch,
      taskId,
      createdAt: Date.now()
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
  enqueueDelete(taskId, title = "") {
    this.removeUpdates(taskId);
    const op = {
      id: crypto.randomUUID(),
      kind: "delete",
      payload: title ? { title } : {},
      taskId,
      createdAt: Date.now()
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
  remove(op) {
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
  dropUpdates(taskId) {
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
  dropTask(taskId) {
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
  cancelCreate(pendingId) {
    const queued = this.ops.some(
      (op) => op.kind === "create" && pendingTaskId(op) === pendingId
    );
    if (!queued) return null;
    const doomed = /* @__PURE__ */ new Set([pendingId]);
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
      const dead = op.kind === "create" ? doomed.has(pendingTaskId(op)) : op.taskId !== void 0 && doomed.has(op.taskId);
      if (dead) this.ops.splice(j, 1);
    }
    this.notify();
    return [...doomed];
  }
  /**
   * A queued creation got its server id: point the ops queued behind it (and
   * the subtasks waiting for it as their parent) at that id.
   */
  resolveTempId(pendingId, serverId) {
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
  notify() {
    this.listener?.(this.ops.slice());
  }
  /** Drop the queued updates of a task without notifying (caller does). */
  removeUpdates(taskId) {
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
};

// src/pluginstate.ts
var LEGACY_STATE_KEYS = [
  "syncCursor",
  "syncGeneration",
  "deviceId",
  "cache",
  "outbox"
];
function normalizeCache(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw;
  const list = (value) => Array.isArray(value) ? value.filter(
    (item) => typeof item === "object" && item !== null && typeof item.id === "string"
  ) : [];
  const cache = {
    savedAt: typeof c.savedAt === "number" ? c.savedAt : 0,
    tasks: list(c.tasks),
    projects: list(c.projects),
    labels: list(c.labels),
    sections: list(c.sections),
    fields: list(c.fields),
    timeEntries: list(c.timeEntries)
  };
  const kept = cache.tasks.length + cache.projects.length + cache.labels.length + cache.sections.length + (cache.fields?.length ?? 0) + (cache.timeEntries?.length ?? 0);
  return kept > 0 ? cache : null;
}
function normalizeState(raw) {
  const s = raw ?? {};
  return {
    syncCursor: typeof s.syncCursor === "number" ? s.syncCursor : DEFAULT_STATE.syncCursor,
    syncGeneration: typeof s.syncGeneration === "string" ? s.syncGeneration : null,
    deviceId: typeof s.deviceId === "string" ? s.deviceId : null,
    cache: normalizeCache(s.cache),
    outbox: normalizeOutbox(s.outbox)
  };
}
function normalizeSettings(raw) {
  const s = raw;
  const poll = typeof s.pollInterval === "number" && Number.isFinite(s.pollInterval) ? s.pollInterval : 0;
  const bool = (value, fallback) => typeof value === "boolean" ? value : fallback;
  const text = (value, fallback) => typeof value === "string" ? value : fallback;
  return {
    // Keys this version does not know (a setting added by a later one) ride
    // along untouched: downgrading must not throw them away.
    ...raw,
    serverUrl: text(s.serverUrl, DEFAULT_SETTINGS.serverUrl),
    apiToken: text(s.apiToken, DEFAULT_SETTINGS.apiToken),
    // Any positive number goes through; the engine floors it at one second.
    pollInterval: poll > 0 ? poll : DEFAULT_SETTINGS.pollInterval,
    allowEdit: bool(s.allowEdit, DEFAULT_SETTINGS.allowEdit),
    inlineEdit: bool(s.inlineEdit, DEFAULT_SETTINGS.inlineEdit),
    allowCreate: bool(s.allowCreate, DEFAULT_SETTINGS.allowCreate),
    showMeta: bool(s.showMeta, DEFAULT_SETTINGS.showMeta),
    ribbonIcon: bool(s.ribbonIcon, DEFAULT_SETTINGS.ribbonIcon),
    connectedUser: typeof s.connectedUser === "string" ? s.connectedUser : null,
    connectedVersion: typeof s.connectedVersion === "string" ? s.connectedVersion : null
  };
}
function splitPluginData(saved, stored) {
  const data = { ...saved ?? {} };
  const legacy = {};
  for (const key of LEGACY_STATE_KEYS) {
    if (key in data) {
      legacy[key] = data[key];
      delete data[key];
    }
  }
  return {
    settings: normalizeSettings(data),
    state: normalizeState(stored ?? legacy),
    needsStateWrite: stored === null
  };
}
function dataJsonPayload(settings, state, statePersisted) {
  return statePersisted ? { ...settings } : { ...settings, ...state };
}
function mergeCacheSnapshot(previous, snapshot, authoritative = false) {
  const hasData = snapshot.tasks.length > 0 || snapshot.projects.length > 0;
  const hadData = (previous?.tasks.length ?? 0) > 0 || (previous?.projects.length ?? 0) > 0;
  if (!hasData && hadData && !authoritative) return previous ?? null;
  return snapshot;
}

// src/persistence.ts
var SETTINGS_DEBOUNCE_MS = 400;
var STATE_DEBOUNCE_MS = 400;
var CACHE_SNAPSHOT_MS = 2e3;
var PluginPersistence = class {
  constructor(files, view) {
    this.files = files;
    this.view = view;
  }
  files;
  view;
  settingsTimer = null;
  stateTimer = null;
  cacheTimer = null;
  /** Last content written to data.json / state.json (see the header). */
  lastDataJson = null;
  lastStateJson = null;
  /** Written files asked for and not written yet (see the write loop). */
  settingsDirty = false;
  stateDirty = false;
  /** The running write loop, or null when nothing is in flight. */
  loop = null;
  /**
   * Read state.json back. A missing file answers null; an unreadable one is
   * set aside as `.corrupt.json` for a look and answers null, so startup
   * falls back on what data.json still carries instead of overwriting the
   * only copy on the next write.
   */
  async readState() {
    const path = this.files.statePath();
    if (!path) return null;
    try {
      const text = await this.files.readText(path);
      if (text === null) return null;
      return JSON.parse(text);
    } catch (e) {
      console.error("OpenTodo Shortcodes: could not read state.json", e);
      try {
        await this.files.rename(path, path.replace(/\.json$/, ".corrupt.json"));
      } catch (renameError) {
        console.error("OpenTodo Shortcodes: could not set state.json aside", renameError);
      }
      return null;
    }
  }
  /**
   * The state.json just read holds this state: arm `lastStateJson`, so that
   * data.json stops carrying a copy of the state and a save with no change
   * does not rewrite the file.
   */
  markStateRead(state) {
    this.lastStateJson = JSON.stringify(state);
  }
  /**
   * Debounced data.json write for text inputs: onChange fires on every
   * keystroke, and writing per character is wasteful.
   */
  scheduleSettings() {
    if (this.settingsTimer !== null) window.clearTimeout(this.settingsTimer);
    this.settingsTimer = window.setTimeout(() => {
      this.settingsTimer = null;
      void this.saveSettings();
    }, SETTINGS_DEBOUNCE_MS);
  }
  /** Debounced state.json write (cursor, outbox). */
  scheduleState() {
    if (this.stateTimer !== null) window.clearTimeout(this.stateTimer);
    this.stateTimer = window.setTimeout(() => {
      this.stateTimer = null;
      void this.saveState();
    }, STATE_DEBOUNCE_MS);
  }
  /**
   * A fresh snapshot of the synced data arrived: fold it into the state once
   * the burst of ops settles, then save. One timer is enough - the snapshot
   * is read when the timer fires, so a burst coalesces into its last value.
   */
  scheduleCacheSnapshot() {
    if (this.cacheTimer !== null) return;
    this.cacheTimer = window.setTimeout(() => {
      this.cacheTimer = null;
      this.mergeSnapshot();
      void this.saveState();
    }, CACHE_SNAPSHOT_MS);
  }
  /**
   * Drop every pending timer without writing. Used when the credentials are
   * cleared: what the timers would write belongs to an account we just left.
   */
  cancelPending() {
    if (this.settingsTimer !== null) window.clearTimeout(this.settingsTimer);
    if (this.stateTimer !== null) window.clearTimeout(this.stateTimer);
    if (this.cacheTimer !== null) window.clearTimeout(this.cacheTimer);
    this.settingsTimer = null;
    this.stateTimer = null;
    this.cacheTimer = null;
  }
  /**
   * Write data.json now. The promise settles when the write is over: written,
   * skipped (same content), or failed (logged).
   */
  saveSettings() {
    if (this.settingsTimer !== null) {
      window.clearTimeout(this.settingsTimer);
      this.settingsTimer = null;
    }
    this.settingsDirty = true;
    return this.run();
  }
  /**
   * Write state.json now. A pending cache snapshot is merged first, so the
   * latest data reaches the disk even when this save comes from a quit.
   */
  saveState() {
    if (this.stateTimer !== null) {
      window.clearTimeout(this.stateTimer);
      this.stateTimer = null;
    }
    if (this.cacheTimer !== null) {
      window.clearTimeout(this.cacheTimer);
      this.cacheTimer = null;
      this.mergeSnapshot();
    }
    this.stateDirty = true;
    return this.run();
  }
  /**
   * The write loop: one write in flight at a time, the dirty flags saying
   * what is left to write. The content is read here, not when the write was
   * asked for, so a burst of changes ends with the last value on disk.
   */
  run() {
    if (this.loop) return this.loop;
    this.loop = (async () => {
      try {
        while (this.settingsDirty || this.stateDirty) {
          if (this.settingsDirty) {
            this.settingsDirty = false;
            await this.writeSettings();
          }
          if (this.stateDirty) {
            this.stateDirty = false;
            await this.writeState();
          }
        }
      } finally {
        this.loop = null;
      }
    })();
    return this.loop;
  }
  async writeSettings() {
    const payload = dataJsonPayload(
      this.view.settings(),
      this.view.state(),
      this.lastStateJson !== null
    );
    const json = JSON.stringify(payload);
    if (json === this.lastDataJson) return;
    try {
      await this.files.writeData(payload);
      this.lastDataJson = json;
    } catch (e) {
      console.error("OpenTodo Shortcodes: could not write data.json", e);
    }
  }
  async writeState() {
    const path = this.files.statePath();
    if (!path) return;
    const json = JSON.stringify(this.view.state());
    if (json === this.lastStateJson) return;
    try {
      await this.files.writeText(path, json);
      this.lastStateJson = json;
    } catch (e) {
      console.error("OpenTodo Shortcodes: could not write state.json", e);
    }
  }
  /** Fold the pending cache snapshot into the state (guarded, see mergeCacheSnapshot). */
  mergeSnapshot() {
    const snap = this.view.snapshot();
    if (!snap) return;
    const state = this.view.state();
    state.cache = mergeCacheSnapshot(state.cache, snap.cache, snap.authoritative);
  }
};

// src/api.ts
var import_obsidian = require("obsidian");

// src/serverurl.ts
var SCHEME = /^([a-z][a-z0-9+.-]*):\/\//i;
function normalizeServerUrl(raw) {
  let url = raw.trim();
  if (url === "") return "";
  const scheme = SCHEME.exec(url);
  if (scheme) {
    const name = scheme[1].toLowerCase();
    if (name !== "http" && name !== "https") return "";
    url = name + "://" + url.slice(scheme[0].length);
  } else {
    url = "https://" + url;
  }
  url = url.replace(/\/+$/, "");
  if (url === "https:" || url === "http:") return "";
  return url;
}

// src/neterror.ts
function errorMessage(e) {
  return e instanceof Error ? e.message : String(e);
}
var ApiError = class extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "ApiError";
  }
  status;
  code;
};
var NETWORK_ERROR = new RegExp(
  [
    "ERR_INTERNET_DISCONNECTED",
    "ERR_NETWORK_CHANGED",
    "ERR_NAME_NOT_RESOLVED",
    "ERR_CONNECTION_(REFUSED|TIMED_OUT|RESET|CLOSED)",
    "net::ERR",
    "ENOTFOUND",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "EHOSTUNREACH",
    "socket hang up",
    "NetworkError",
    "Failed to fetch",
    "Load failed"
  ].join("|"),
  "i"
);
function isNetworkError(msg) {
  return NETWORK_ERROR.test(msg);
}
var INVALID_RESPONSE = "invalid response: body is not JSON";
function isOfflineFailure(msg) {
  return isNetworkError(msg) || msg.includes(INVALID_RESPONSE);
}
var OP_REFUSAL_CODES = /* @__PURE__ */ new Set(["forbidden", "not_permitted"]);
function classifyError(e) {
  if (isOfflineFailure(errorMessage(e))) return "retry";
  if (e instanceof ApiError) {
    if (e.status >= 500 || e.status === 429 || e.status === 408) return "retry";
    if (e.status === 401) return "credentials";
    if (e.status === 403) {
      return e.code !== void 0 && OP_REFUSAL_CODES.has(e.code) ? "refused" : "credentials";
    }
    if (e.status === 404) return "gone";
  }
  return "refused";
}

// src/api.ts
var OpenTodoAPI = class {
  constructor(serverUrl, token) {
    this.serverUrl = serverUrl;
    this.token = token;
  }
  serverUrl;
  token;
  updateCredentials(serverUrl, token) {
    this.serverUrl = serverUrl;
    this.token = token;
  }
  get configured() {
    return normalizeServerUrl(this.serverUrl).length > 0 && this.token.length > 0;
  }
  baseUrl() {
    return normalizeServerUrl(this.serverUrl);
  }
  async request(path, options = {}) {
    const url = this.baseUrl() + path;
    const resp = await (0, import_obsidian.requestUrl)({
      url,
      method: options.method ?? "GET",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
        ...options.headers
      },
      body: options.body,
      throw: false
    });
    if (resp.status >= 400) {
      let body;
      try {
        body = JSON.parse(resp.text || "null");
      } catch {
        body = null;
      }
      const msg = body?.error?.message ?? (resp.text || `HTTP ${resp.status}`);
      throw new ApiError(resp.status, `OpenTodo API ${resp.status}: ${msg}`, body?.error?.code);
    }
    if (!resp.text.trim()) return void 0;
    try {
      return JSON.parse(resp.text);
    } catch {
      throw new Error(`OpenTodo API ${resp.status}: ${INVALID_RESPONSE}`);
    }
  }
  async healthz() {
    return this.request("/healthz");
  }
  async me() {
    return this.request("/api/v1/me");
  }
  /**
   * `completed_after` / `completed_before` take a date, a time or unix ms; a
   * bare date is midnight in `timezone` (an IANA zone name), UTC without it.
   */
  async getTasks(params) {
    let qs = "";
    if (params) {
      const parts = [];
      if (params.completed_after) parts.push(`completed_after=${encodeURIComponent(params.completed_after)}`);
      if (params.completed_before) parts.push(`completed_before=${encodeURIComponent(params.completed_before)}`);
      if (params.timezone) parts.push(`timezone=${encodeURIComponent(params.timezone)}`);
      if (parts.length) qs = "?" + parts.join("&");
    }
    const resp = await this.request(`/api/v1/tasks${qs}`);
    return resp.tasks ?? [];
  }
  /** GET /api/v1/tasks/{id} - the task as the server holds it (404 when gone). */
  async getTask(id) {
    return this.request(`/api/v1/tasks/${encodeURIComponent(id)}`);
  }
  async getProjects() {
    const resp = await this.request("/api/v1/projects");
    return resp.projects ?? [];
  }
  async getLabels() {
    const resp = await this.request("/api/v1/labels");
    return resp.labels ?? [];
  }
  async getSections() {
    const resp = await this.request("/api/v1/sections");
    return resp.sections ?? [];
  }
  /** GET /api/v1/fields - the custom field definitions of the account. */
  async getFields() {
    const resp = await this.request("/api/v1/fields");
    return resp.fields ?? [];
  }
  /**
   * GET /api/v1/time-entries - the tracked time the account can read, newest
   * first, page by page (`nextCursor`). The entries come in the REST shape
   * (camelCase, `minutes` computed by the server); the engine keeps the two
   * dates it needs.
   */
  async getTimeEntries(params) {
    const parts = [];
    if (params?.cursor) parts.push(`cursor=${encodeURIComponent(params.cursor)}`);
    if (params?.limit) parts.push(`limit=${params.limit}`);
    const qs = parts.length ? "?" + parts.join("&") : "";
    const resp = await this.request(`/api/v1/time-entries${qs}`);
    return { entries: resp.entries ?? [], nextCursor: resp.nextCursor };
  }
  /**
   * `idempotencyKey` is sent as Idempotency-Key: the server derives the new
   * task id from it, so retrying the same creation (offline outbox replay,
   * lost response) cannot create a duplicate. Same key with a different body
   * answers 409 idempotency_conflict.
   */
  async createTask(task, idempotencyKey) {
    return this.request("/api/v1/tasks", {
      method: "POST",
      body: JSON.stringify(task),
      headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : void 0
    });
  }
  /**
   * POST /api/v1/projects - a name is all the server needs (201).
   * `idempotencyKey` works as on createTask: a retry of the same creation
   * (the POST may have succeeded even though the answer never came back)
   * returns that project instead of creating a second one.
   */
  async createProject(name, idempotencyKey) {
    return this.request("/api/v1/projects", {
      method: "POST",
      body: JSON.stringify({ name }),
      headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : void 0
    });
  }
  /**
   * POST /api/v1/labels - a name is all the server needs. An existing label
   * of the same name in the workspace is returned as is (200, not 201).
   * `idempotencyKey` as on createProject.
   */
  async createLabel(name, idempotencyKey) {
    return this.request("/api/v1/labels", {
      method: "POST",
      body: JSON.stringify({ name }),
      headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : void 0
    });
  }
  async updateTask(id, patch) {
    return this.request(`/api/v1/tasks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    });
  }
  async deleteTask(id) {
    await this.request(`/api/v1/tasks/${encodeURIComponent(id)}`, {
      method: "DELETE"
    });
  }
  async sync(req) {
    return this.request("/api/v1/sync", {
      method: "POST",
      body: JSON.stringify(req)
    });
  }
};

// src/sync.ts
function fieldsEditedSince(payload, flight) {
  const sent = JSON.parse(flight);
  const changed = {};
  for (const [key, value] of Object.entries(payload)) {
    if (JSON.stringify(value) !== JSON.stringify(sent[key])) changed[key] = value;
  }
  return changed;
}
var SyncEngine = class {
  cursor = 0;
  generation = null;
  deviceId;
  pollTimer = null;
  loaded = false;
  tasks = /* @__PURE__ */ new Map();
  projects = /* @__PURE__ */ new Map();
  labels = /* @__PURE__ */ new Map();
  sections = /* @__PURE__ */ new Map();
  fields = /* @__PURE__ */ new Map();
  timeEntries = /* @__PURE__ */ new Map();
  /** The account's workspaces, replaced by every exchange (see noteWorkspaces). */
  workspaces = [];
  /** The signed-in account, read from /api/v1/me (see noteMe). */
  myUserId = null;
  /**
   * The account keeps its open subtasks open when a task is completed (the
   * app's own setting, read from /api/v1/me): `pushCompleteTask` then stops
   * cascading to the descendants.
   */
  keepOpenSubtasks = false;
  /** Members seen so far (name and email), for `assigned: <name>`. */
  members = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Set();
  /**
   * Bumped on every change notification. A reader that memoizes a derived
   * result (a block's filtered list) keys its memo on it: any applied write,
   * sync op or setting change makes the version move.
   */
  storeVersion = 0;
  api;
  pollIntervalMs;
  loadPromise = null;
  stopped = false;
  syncInFlight = null;
  onSyncStateChange = null;
  onCacheChange = null;
  /** Writes waiting for the connection, in replay order (persisted in state.json). */
  outbox;
  flushInFlight = null;
  onOutboxError = null;
  onOutboxSent = null;
  /**
   * A new log generation forced a REST reload that did not go through yet
   * (B76). The generation and the cursor are stored before the reload, so the
   * next exchange would see the same generation and never retry it: the
   * entities the restored backup no longer holds would stay in the maps.
   */
  reloadPending = false;
  /**
   * Tasks whose refused change could not be reverted: the GET that reads the
   * server's version back failed (B78). Nothing would ever correct the local
   * copy (the server never accepted the change, so its log carries no op for
   * it), so these tasks stay out of the cache snapshot and are retried on the
   * next exchange.
   */
  restorePending = /* @__PURE__ */ new Set();
  /** Non-null when the initial load failed (server unreachable). */
  loadError = null;
  /**
   * Set when `loadError` came from the startup path (network loss at boot).
   * The retry-on-focus handler only reacts to startup failures — a user's
   * failed manual retry shouldn't be re-triggered behind their back while
   * they are, say, fixing the server URL in settings.
   */
  loadErrorFromStartup = false;
  constructor(api, opts) {
    this.api = api;
    this.deviceId = opts.deviceId ?? `obsidian-shortcodes:${crypto.randomUUID()}`;
    this.cursor = opts.initialCursor ?? 0;
    this.generation = opts.initialGeneration ?? null;
    if (opts.deviceId) {
      this.persistedCursor = this.cursor;
      this.persistedGeneration = this.generation;
    } else {
      this.persistedCursor = -1;
    }
    this.onSyncStateChange = opts.onSyncStateChange ?? null;
    this.onCacheChange = opts.onCacheChange ?? null;
    this.pollIntervalMs = Math.max(1e3, opts.pollInterval);
    this.outbox = new OutboxQueue(opts.initialOutbox ?? []);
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
  materializeOutbox() {
    const queuedCreates = /* @__PURE__ */ new Set();
    for (const op of this.outbox.content) {
      if (op.kind === "create") queuedCreates.add(pendingTaskId(op));
    }
    for (const id of [...this.tasks.keys()]) {
      if (isPendingTaskId(id) && !queuedCreates.has(id)) this.tasks.delete(id);
    }
    for (const task of this.tasks.values()) {
      delete task.queued;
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
  hydrateCache(raw) {
    const cache = normalizeCache(raw);
    if (!cache) return;
    const fill = (map, list) => {
      for (const item of list) {
        if (!map.has(item.id)) map.set(item.id, item);
      }
    };
    fill(this.tasks, cache.tasks.map(normalizeTask));
    fill(this.projects, cache.projects.map(normalizeProject));
    fill(this.labels, cache.labels.map(normalizeLabel));
    fill(this.sections, cache.sections.map(normalizeSection));
    fill(this.fields, (cache.fields ?? []).map(normalizeField));
    fill(this.timeEntries, (cache.timeEntries ?? []).map(normalizeTimeEntry));
  }
  /** Build a snapshot of the current maps for persistence. */
  snapshot() {
    return {
      savedAt: Date.now(),
      // Pending rows and the queued flag are local only: placeholders come
      // back from the outbox itself and the flag is recomputed from it. A
      // task carrying a refused value the server never took stays out too
      // until its restore goes through (B78).
      tasks: [...this.tasks.values()].filter((t2) => !t2.pending && !this.restorePending.has(t2.id)).map((t2) => {
        const copy = { ...t2 };
        delete copy.pending;
        delete copy.queued;
        return copy;
      }),
      projects: [...this.projects.values()],
      labels: [...this.labels.values()],
      sections: [...this.sections.values()],
      fields: [...this.fields.values()],
      timeEntries: [...this.timeEntries.values()]
    };
  }
  notifyCacheChange() {
    this.onCacheChange?.();
  }
  addListener(cb) {
    this.listeners.add(cb);
  }
  removeListener(cb) {
    this.listeners.delete(cb);
  }
  notifyListeners() {
    this.storeVersion++;
    for (const cb of this.listeners) cb();
  }
  /** Changes whenever the store notifies its listeners (see notifyListeners). */
  get version() {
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
  async initialLoad() {
    const mePromise = Promise.resolve().then(() => this.api.me()).catch(() => null);
    const fieldsPromise = Promise.resolve().then(() => this.api.getFields()).catch(() => null);
    const entriesPromise = this.fetchTimeEntries().catch(() => null);
    const [tasks, projects, labels, sections, fields, entries, me] = await Promise.all([
      this.api.getTasks(),
      this.api.getProjects(),
      this.api.getLabels(),
      this.api.getSections(),
      fieldsPromise,
      entriesPromise,
      mePromise
    ]);
    this.noteMe(me);
    this.tasks.clear();
    for (const t2 of tasks) this.tasks.set(t2.id, normalizeTask(t2));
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
    this.restorePending.clear();
    this.materializeOutbox();
    this.notifyCacheChange();
    try {
      await this.pullOps(false);
      this.clearExchangeFailure();
    } catch (e) {
      this.warnExchangeFailure("initial sync exchange failed", e);
    }
    this.loaded = true;
    this.notifyListeners();
    try {
      await this.flushOutbox();
    } catch (e) {
      this.warnExchangeFailure("outbox flush after load failed", e);
    }
  }
  /**
   * Persist cursor and generation — only when they actually moved: they are
   * reported at every poll, but an idle exchange answers the same cursor, and
   * the caller writes the whole plugin data (cache included) on each call.
   */
  persistSyncState() {
    if (this.cursor === this.persistedCursor && this.generation === this.persistedGeneration) {
      return;
    }
    this.persistedCursor = this.cursor;
    this.persistedGeneration = this.generation;
    this.onSyncStateChange?.({ cursor: this.cursor, generation: this.generation });
  }
  /** Last values handed to onSyncStateChange (see persistSyncState). */
  persistedCursor = 0;
  persistedGeneration = null;
  /** Persisted device identity (to avoid creating a new server-side device entry on every plugin restart). */
  get persistentDeviceId() {
    return this.deviceId;
  }
  /** The tracked time of a task the server purged: it goes with the task. */
  dropTimeEntries(taskId) {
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
  applyOps(ops) {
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
  applyPurged(resp) {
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
  noteRejected(resp) {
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
  noteMe(me) {
    if (!me) return;
    const user = me.user;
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
  noteMember(userId, name, email) {
    const entry = {
      name: typeof name === "string" ? name : "",
      email: typeof email === "string" ? email : ""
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
  noteMemberships(resp) {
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
  noteWorkspaces(resp) {
    if (!resp.workspaces) return false;
    const next = resp.workspaces.filter((w) => typeof w?.id === "string" && w.id.length > 0);
    const changed = JSON.stringify(next) !== JSON.stringify(this.workspaces);
    this.workspaces = next;
    return changed;
  }
  workspaceIdsByName(name) {
    const wanted = name.trim().toLowerCase();
    if (!wanted) return [];
    return this.workspaces.filter((w) => (w.name ?? "").toLowerCase() === wanted).map((w) => w.id);
  }
  get defaultWorkspaceId() {
    return this.workspaces.find((w) => w.default === true)?.id ?? null;
  }
  /**
   * The account's tracked time, page by page (`nextCursor`). Only the two
   * dates matter here: `tracked` sums (ended_at - started_at) per task, and
   * a running entry (ended_at null) counts up to now.
   */
  async fetchTimeEntries() {
    const entries = [];
    let cursor;
    for (let page = 0; page < 20; page++) {
      const resp = await this.api.getTimeEntries({ cursor, limit: 500 });
      for (const raw of resp.entries ?? []) {
        if (!raw?.id) continue;
        entries.push(
          normalizeTimeEntry({
            id: raw.id,
            task_id: raw.taskId,
            started_at: raw.startedAt,
            ended_at: raw.endedAt ?? null
          })
        );
      }
      if (!resp.nextCursor) break;
      cursor = resp.nextCursor;
    }
    return entries;
  }
  memberIdsByName(name) {
    const wanted = name.trim().toLowerCase();
    if (!wanted) return [];
    const ids = [];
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
  requestOps() {
    return this.api.sync({
      device: this.deviceId,
      cursor: this.cursor,
      ops: []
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
  async pullOps(publish = true) {
    let resp = await this.requestOps();
    const generationChanged = !!resp.generation && this.generation !== resp.generation && (this.generation !== null || this.cursor > 0);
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
      if (this.cursor === cursorBefore) {
        console.warn(
          `[opentodo-shortcodes] sync: hasMore with cursor ${this.cursor} unchanged, stopping`
        );
        break;
      }
    }
    this.persistSyncState();
    return { generationChanged };
  }
  /** Apply one page of the exchange: notes, ops, purge markers, cursor. */
  applyPage(resp) {
    this.noteRejected(resp);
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
  publishApplied() {
    this.materializeOutbox();
    this.notifyCacheChange();
    this.notifyListeners();
    this.persistSyncState();
  }
  /** Apply one op; false when it names an entity this client does not keep. */
  applyOp(op) {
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
  applyEntityOp(map, op, blank) {
    const entity = map.get(op.entityId) ?? blank(op.entityId);
    map.set(op.entityId, patchOp(entity, op.field, op.value));
  }
  /** Last failure reported by the exchange loop (see warnExchangeFailure). */
  lastExchangeError = null;
  /**
   * Report a failed sync exchange. Logged once per distinct error: offline,
   * the poll fails the same way every 30 s, and printing the Error drags the
   * whole async chain of the poll into the console (dozens of frames per
   * failure). The message alone says enough for a network failure; anything
   * else keeps its stack.
   */
  warnExchangeFailure(prefix, e) {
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
  clearExchangeFailure() {
    this.lastExchangeError = null;
  }
  async doSyncExchange() {
    if (this.syncInFlight) return this.syncInFlight;
    this.syncInFlight = (async () => {
      try {
        const { generationChanged } = await this.pullOps();
        this.clearExchangeFailure();
        if (generationChanged) this.reloadPending = true;
        if (this.reloadPending) {
          await this.initialLoad();
          this.reloadPending = false;
          return;
        }
        if (this.restorePending.size > 0) await this.retryPendingRestores();
        await this.flushOutbox();
      } catch (e) {
        this.warnExchangeFailure("sync exchange failed", e);
      } finally {
        this.syncInFlight = null;
      }
    })();
    return this.syncInFlight;
  }
  /** Force a sync exchange now (e.g. refresh button), coalescing calls. */
  async refresh() {
    if (this.syncInFlight) {
      await this.syncInFlight.catch(() => {
      });
    }
    await this.doSyncExchange();
  }
  /** Retry the initial load after a failure (e.g. retry button). */
  async retry() {
    if (this.loaded) return;
    await this.joinInitialLoad(false);
  }
  /**
   * Run the initial load once, or join the one already in flight: `start()`
   * (startup, reconnect) and `retry()` (retry button, focus) could otherwise
   * run two loads side by side, each clearing the maps and refilling them
   * from its own REST answer.
   */
  async joinInitialLoad(fromStartup) {
    if (this.loadPromise) return this.loadPromise;
    this.stopped = false;
    this.loadPromise = (async () => {
      try {
        await this.initialLoad();
        this.loadError = null;
        this.loadErrorFromStartup = false;
      } catch (e) {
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
  schedulePoll() {
    if (this.stopped) return;
    if (this.pollTimer) window.clearTimeout(this.pollTimer);
    this.pollTimer = window.setTimeout(() => {
      void this.doSyncExchange().then(() => this.schedulePoll());
    }, this.pollIntervalMs);
  }
  /** Polling rate changed in the settings — reschedule the pending poll. */
  setPollInterval(ms) {
    this.pollIntervalMs = Math.max(1e3, ms);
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
  async createOrQueue(payload) {
    const key = crypto.randomUUID();
    if (payload.parent_id && isPendingTaskId(payload.parent_id)) {
      return this.queueCreate(payload, key);
    }
    try {
      const created = normalizeTask(await this.api.createTask(payload, key));
      this.tasks.set(created.id, created);
      this.notifyCacheChange();
      this.notifyListeners();
      return created;
    } catch (e) {
      if (classifyError(e) !== "retry") throw e;
      return this.queueCreate(payload, key);
    }
  }
  /** Writes waiting to be sent (settings counter). */
  get pendingCount() {
    return this.outbox.length;
  }
  /**
   * Take an op out of the queue, and its placeholder row when it was a
   * creation. The queue removes it by identity, so an item the user drops
   * while a replay is running cannot take its neighbour's place.
   */
  removeOutboxItem(op) {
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
  dropOutboxItem(pendingId) {
    if (!this.cancelQueuedCreate(pendingId)) return;
    this.notifyListeners();
  }
  /**
   * Take a queued creation out of the queue with the ops waiting behind it
   * (edits made to that task while offline) and its placeholder row. Returns
   * false when the id names no queued creation.
   */
  cancelQueuedCreate(pendingId) {
    const doomed = this.outbox.cancelCreate(pendingId);
    if (!doomed) return false;
    this.materializeOutbox();
    return true;
  }
  /** Keep a failed creation in the outbox and show a placeholder right away. */
  queueCreate(payload, key) {
    const op = this.outbox.enqueueCreate(payload, key);
    this.materializeOutbox();
    this.notifyListeners();
    return this.tasks.get(pendingTaskId(op));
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
  async flushOutbox() {
    if (this.outbox.length === 0) return;
    if (this.flushInFlight) return this.flushInFlight;
    this.flushInFlight = (async () => {
      let sent = 0;
      let dropped = false;
      const later = /* @__PURE__ */ new Set();
      while (!this.stopped && this.outbox.length > 0) {
        const op = this.outbox.peek();
        if (!op) break;
        if (later.has(op)) break;
        const flight = JSON.stringify(op.payload);
        try {
          await this.replayOp(op, flight);
          sent++;
        } catch (e) {
          const kind = classifyError(e);
          if (kind === "retry" || kind === "credentials") break;
          if (op.kind === "create") {
            this.cancelQueuedCreate(pendingTaskId(op));
          } else {
            this.removeOutboxItem(op);
          }
          dropped = true;
          if (op.kind === "update" && op.taskId && !isPendingTaskId(op.taskId)) {
            const changed = fieldsEditedSince(op.payload, flight);
            if (Object.keys(changed).length > 0) {
              later.add(this.outbox.enqueueUpdate(op.taskId, changed));
            }
          }
          if (op.kind !== "create" && op.taskId && !isPendingTaskId(op.taskId)) {
            await this.refreshTaskFromServer(op.taskId);
          }
          this.onOutboxError?.(op, errorMessage(e), this.opTitle(op));
        }
      }
      if (sent === 0 && !dropped) return;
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
  async refreshTaskFromServer(taskId) {
    try {
      const fresh = normalizeTask(await this.api.getTask(taskId));
      this.tasks.set(fresh.id, fresh);
      this.restorePending.delete(taskId);
      return true;
    } catch (e) {
      if (classifyError(e) === "gone") {
        this.tasks.delete(taskId);
        this.restorePending.delete(taskId);
        return true;
      }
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
  async retryPendingRestores() {
    let restored = false;
    for (const taskId of [...this.restorePending]) {
      if (await this.refreshTaskFromServer(taskId)) restored = true;
    }
    if (!restored) return;
    this.materializeOutbox();
    this.notifyCacheChange();
    this.notifyListeners();
  }
  /**
   * Send one queued op to the server and apply its answer locally. `flight` is
   * the op's payload as it was when the request left (see flushOutbox).
   */
  async replayOp(op, flight) {
    if (op.kind === "create") {
      const created = normalizeTask(await this.api.createTask(
        op.payload,
        op.id
      ));
      const pendingId = pendingTaskId(op);
      this.removeOutboxItem(op);
      this.tasks.delete(pendingId);
      this.outbox.resolveTempId(pendingId, created.id);
      this.tasks.set(created.id, created);
      return;
    }
    const target = op.taskId ?? "";
    if (!target || isPendingTaskId(target)) {
      throw new ApiError(404, `OpenTodo API 404: task ${target} was never created`);
    }
    if (op.kind === "update") {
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
    } catch (e) {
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
  opTitle(op) {
    if (op.kind === "create") return op.payload.title ?? "";
    return (op.taskId ? this.tasks.get(op.taskId)?.title : void 0) || op.payload.title || "";
  }
  async pushCreateTask(task) {
    return this.createOrQueue(task);
  }
  /**
   * Create a project from its name (palette command, autocomplete popup).
   * `idempotencyKey` is passed on as Idempotency-Key, so a retry of the same
   * creation cannot leave a duplicate project behind (see createTokenEntity,
   * which keeps one key per name for the retry window).
   */
  async pushCreateProject(name, idempotencyKey) {
    const created = normalizeProject(await this.api.createProject(name, idempotencyKey));
    this.projects.set(created.id, created);
    this.notifyCacheChange();
    this.notifyListeners();
    return created;
  }
  /** Create a label from its name (palette command, autocomplete popup). */
  async pushCreateLabel(name, idempotencyKey) {
    const created = normalizeLabel(await this.api.createLabel(name, idempotencyKey));
    this.labels.set(created.id, created);
    this.notifyCacheChange();
    this.notifyListeners();
    return created;
  }
  /** Live descendants of a task (children, grandchildren…), deepest first. */
  descendantIds(id) {
    const childrenOf = /* @__PURE__ */ new Map();
    for (const task of this.tasks.values()) {
      if (!task.parent_id || task.deleted_at) continue;
      const list = childrenOf.get(task.parent_id) ?? [];
      list.push(task.id);
      childrenOf.set(task.parent_id, list);
    }
    const out = [];
    const seen = /* @__PURE__ */ new Set([id]);
    const walk2 = (parent) => {
      for (const child of childrenOf.get(parent) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        walk2(child);
        out.push(child);
      }
    };
    walk2(id);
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
  async pushCompleteTask(id) {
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
  async pushReopenTask(id) {
    const task = this.tasks.get(id);
    if (!task) return "sent";
    return this.patchOrQueue(id, { completed_at: null });
  }
  async pushUpdateTask(id, patch) {
    return this.patchOrQueue(id, patch);
  }
  /**
   * PATCH a task, or keep the change in the outbox when the server cannot be
   * reached (offline, 5xx). The change is applied to the local task either
   * way, so the block shows it and the row a *Queued* badge. A real refusal
   * (400, 404…) is thrown as before.
   */
  async patchOrQueue(id, patch) {
    if (isPendingTaskId(id)) return this.queueUpdate(id, patch);
    if (this.outbox.hasUpdate(id)) return this.queueUpdate(id, patch);
    try {
      const updated = normalizeTask(await this.api.updateTask(id, patch));
      this.tasks.set(updated.id, updated);
      this.notifyCacheChange();
      this.notifyListeners();
      return "sent";
    } catch (e) {
      if (classifyError(e) !== "retry") throw e;
      return this.queueUpdate(id, patch);
    }
  }
  /** Keep a change in the outbox (folded into the pending patch) and apply it locally. */
  queueUpdate(taskId, patch) {
    this.outbox.enqueueUpdate(taskId, patch);
    this.materializeOutbox();
    this.notifyCacheChange();
    this.notifyListeners();
    return "queued";
  }
  /**
   * Drop a queued creation that never left the device: deleting it *is* the
   * deletion, there is nothing on the server yet. Its queued edits go too.
   */
  cancelPendingCreate(id) {
    if (!this.cancelQueuedCreate(id)) {
      this.tasks.delete(id);
    }
  }
  /**
   * DELETE a task, or queue the deletion when the server cannot be reached.
   * A task created offline and never sent has nothing to delete on the
   * server: its queued creation, and the edits waiting behind it, are simply
   * dropped (the row is gone either way).
   */
  async pushDeleteTask(id) {
    if (isPendingTaskId(id)) {
      this.cancelPendingCreate(id);
      this.notifyListeners();
      return "sent";
    }
    let outcome = "sent";
    for (const taskId of [...this.descendantIds(id), id]) {
      if (isPendingTaskId(taskId)) {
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
  async deleteOne(id) {
    try {
      await this.api.deleteTask(id);
      this.tasks.delete(id);
      this.outbox.dropUpdates(id);
      return "sent";
    } catch (e) {
      const kind = classifyError(e);
      if (kind === "gone") {
        this.tasks.delete(id);
        this.outbox.dropUpdates(id);
        return "sent";
      }
      if (kind !== "retry") throw e;
      return this.queueDelete(id);
    }
  }
  /** Keep a deletion in the outbox; the row disappears right away. */
  queueDelete(taskId) {
    this.outbox.enqueueDelete(taskId, this.tasks.get(taskId)?.title ?? "");
    this.materializeOutbox();
    this.notifyCacheChange();
    this.notifyListeners();
    return "queued";
  }
  async pushCreateSubtask(parentId, title, defaults) {
    const payload = { title };
    payload.parent_id = parentId;
    if (defaults.projectId) payload.project_id = defaults.projectId;
    if (defaults.due) payload.due = defaults.due;
    if (defaults.labels && defaults.labels.length > 0) payload.labels = defaults.labels;
    if (defaults.priority !== void 0 && defaults.priority !== null) {
      payload.priority = defaults.priority;
    }
    return this.createOrQueue(payload);
  }
  // Helpers for filter evaluation
  getProjectName(id) {
    if (!id) return null;
    return this.projects.get(id)?.name ?? null;
  }
  getLabelName(id) {
    return this.labels.get(id)?.name ?? null;
  }
  getSectionName(id) {
    if (!id) return null;
    return this.sections.get(id)?.name ?? null;
  }
  getProjectAncestors(projectId) {
    const ids = [projectId];
    const seen = new Set(ids);
    let current = this.projects.get(projectId);
    while (current?.parent_id && !seen.has(current.parent_id)) {
      ids.push(current.parent_id);
      seen.add(current.parent_id);
      current = this.projects.get(current.parent_id);
    }
    return ids;
  }
  findProjectByName(name) {
    for (const p of this.projects.values()) {
      if (p.name.toLowerCase() === name.toLowerCase() && !p.deleted_at && !p.archived) return p;
    }
    return void 0;
  }
  findLabelByName(name) {
    for (const l of this.labels.values()) {
      if (l.name.toLowerCase() === name.toLowerCase() && !l.deleted_at) return l;
    }
    return void 0;
  }
};

// src/renderer.ts
var import_obsidian13 = require("obsidian");

// src/blockoptions.ts
function parseBlockOptions(source) {
  const lines = source.split("\n");
  let sortMode = null;
  let sortDesc = false;
  let limit = null;
  let more = null;
  let subtasks = false;
  let sections = false;
  let showCompleted = false;
  let noinput = false;
  let nometa = false;
  const filterLines = [];
  for (const line of lines) {
    const trimmed = line.trim().toLowerCase();
    if (trimmed === "subtasks") {
      subtasks = true;
      continue;
    }
    if (trimmed === "sections") {
      sections = true;
      continue;
    }
    if (trimmed === "noinput") {
      noinput = true;
      continue;
    }
    if (trimmed === "nometa") {
      nometa = true;
      continue;
    }
    const showMatch = line.trim().match(/^show:\s*(.+)$/i);
    if (showMatch) {
      if (showMatch[1].trim().toLowerCase() === "completed") showCompleted = true;
      continue;
    }
    const sortMatch = line.trim().match(/^sort:\s*(.+)$/i);
    if (sortMatch) {
      const val = sortMatch[1].trim().toLowerCase();
      if (val.endsWith(" desc")) {
        sortDesc = true;
        sortMode = val.slice(0, -5).trim();
      } else {
        sortMode = val;
      }
      continue;
    }
    const limitMatch = line.trim().match(/^limit:\s*(\d+)$/i);
    if (limitMatch) {
      limit = parseInt(limitMatch[1]);
      continue;
    }
    const moreMatch = line.trim().match(/^more:\s*(\d+)$/i);
    if (moreMatch) {
      more = parseInt(moreMatch[1]);
      continue;
    }
    filterLines.push(line);
  }
  return {
    filterSource: filterLines.join("\n").trim(),
    sortMode,
    sortDesc,
    limit,
    more,
    subtasks,
    sections,
    showCompleted,
    noinput,
    nometa
  };
}

// src/dates.ts
function localDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function msToDate(ms) {
  return localDateStr(new Date(ms));
}
function todayStr() {
  return localDateStr(/* @__PURE__ */ new Date());
}
function addDays(dateStr, n) {
  const d = /* @__PURE__ */ new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + n);
  return localDateStr(d);
}
function isValidDateStr(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = /* @__PURE__ */ new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}
function dueEquals(a, b) {
  if (!a || !b) return !a && !b;
  return a.date === b.date && (a.time ?? null) === (b.time ?? null);
}

// src/localized-dates.ts
var DAY_VOCABULARY = {
  "today": { days: 0, spellings: ["today", "aujourd'hui"] },
  "tomorrow": { days: 1, spellings: ["tomorrow", "demain"] },
  "yesterday": { days: -1, spellings: ["yesterday", "hier"] },
  "day after tomorrow": { days: 2, spellings: ["day after tomorrow", "apr\xE8s-demain"] }
};
var DAY_WORDS = {};
for (const name of Object.keys(DAY_VOCABULARY)) {
  const { days, spellings } = DAY_VOCABULARY[name];
  for (const spelling of spellings) DAY_WORDS[spelling] = { name, days };
}
var DAY_WORD_SPELLINGS = Object.keys(DAY_WORDS).sort((a, b) => b.length - a.length);
function dayWordOffset(name) {
  return Object.hasOwn(DAY_VOCABULARY, name) ? DAY_VOCABULARY[name].days : null;
}
var WEEKDAY_NAMES = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday"
];
var WEEKDAY_WORDS = {
  // English
  "monday": 1,
  "tuesday": 2,
  "wednesday": 3,
  "thursday": 4,
  "friday": 5,
  "saturday": 6,
  "sunday": 0,
  // French
  "lundi": 1,
  "mardi": 2,
  "mercredi": 3,
  "jeudi": 4,
  "vendredi": 5,
  "samedi": 6,
  "dimanche": 0
};
function weekdayIndex(name) {
  return Object.hasOwn(WEEKDAY_WORDS, name.toLowerCase()) ? WEEKDAY_WORDS[name.toLowerCase()] : -1;
}
function weekdayName(dayIndex) {
  return WEEKDAY_NAMES[dayIndex];
}
function nextWeekdayDate(dayIndex, includeToday) {
  const now = /* @__PURE__ */ new Date();
  let diff = dayIndex - now.getDay();
  if (diff < 0) diff += 7;
  if (diff === 0 && !includeToday) diff = 7;
  return addDays(localDateStr(now), diff);
}
var MULTI_WORD_DAY_RESOLVERS = DAY_WORD_SPELLINGS.filter(
  (spelling) => spelling.includes(" ")
).map((spelling) => ({
  re: new RegExp(`^${spelling.split(" ").join("\\s+")}(?![\\p{L}\\d])`, "iu"),
  resolve: (m) => ({ days: DAY_WORDS[spelling].days, length: m[0].length })
}));
var PHRASE_RESOLVERS = [
  ...MULTI_WORD_DAY_RESOLVERS,
  {
    // "ce soir" / "this evening" → today
    re: /^(?:ce soir|this evening)(?![\p{L}\d])/iu,
    resolve: (m) => ({ days: 0, length: m[0].length })
  },
  {
    // "dans N jours" / "in N days"
    re: /^(?:dans|in)\s+(\d+)\s+(?:jours?|days?)(?![\p{L}\d])/iu,
    resolve: (m) => ({ days: parseInt(m[1]), length: m[0].length })
  },
  {
    // "il y a N jours"
    re: /^(?:il y a)\s+(\d+)\s+jours?(?![\p{L}\d])/iu,
    resolve: (m) => ({ days: -parseInt(m[1]), length: m[0].length })
  },
  {
    // "N days ago"
    re: /^(\d+)\s+days?\s+ago(?![\p{L}\d])/iu,
    resolve: (m) => ({ days: -parseInt(m[1]), length: m[0].length })
  }
];
function matchDatePhrase(text) {
  const trimmed = text.replace(/^\s+/, "");
  const leading = text.length - trimmed.length;
  for (const { re, resolve } of PHRASE_RESOLVERS) {
    const m = trimmed.match(re);
    if (m) {
      const r = resolve(m);
      return { days: r.days, length: r.length + leading };
    }
  }
  return null;
}
function matchPeriodWords(text) {
  const trimmed = text.replace(/^\s+/, "");
  const leading = text.length - trimmed.length;
  let m = trimmed.match(/^(this|last|next)\s+(week|month|quarter)(?![\p{L}\d])/iu);
  if (m) {
    return {
      prefix: m[1].toLowerCase(),
      unit: m[2].toLowerCase(),
      length: m[0].length + leading
    };
  }
  m = trimmed.match(/^(?:cette|ce|cet)\s+(semaine|mois|trimestre)(?![\p{L}\d])/iu);
  if (m) {
    return { prefix: "this", unit: frenchUnit(m[1]), length: m[0].length + leading };
  }
  m = trimmed.match(
    /^(?:la|le)\s+(semaine|mois|trimestre)\s+(derni(?:er|ère)|prochain(?:e)?)(?![\p{L}\d])/iu
  );
  if (m) {
    const prefix = m[2].toLowerCase().startsWith("derni") ? "last" : "next";
    return { prefix, unit: frenchUnit(m[1]), length: m[0].length + leading };
  }
  return null;
}
function frenchUnit(word) {
  const w = word.toLowerCase();
  return w === "semaine" ? "week" : w === "mois" ? "month" : "quarter";
}

// src/filter/datevalue.ts
function resolveDateValue(value) {
  switch (value.kind) {
    case "relative": {
      const offset = dayWordOffset(value.name);
      if (offset !== null) return { type: "single", date: addDays(todayStr(), offset) };
      const dayIndex = weekdayIndex(value.name);
      if (dayIndex >= 0) return { type: "single", date: nextWeekdayDate(dayIndex, true) };
      return null;
    }
    case "absolute":
      return { type: "single", date: value.date };
    case "offset": {
      const today = todayStr();
      const days = value.direction === "past" ? -value.days : value.days;
      return { type: "single", date: addDays(today, days) };
    }
    case "period":
      return resolvePeriod(value.prefix, value.unit);
    case "month":
      return resolveMonth(value.year, value.month);
    case "week":
      return resolveWeek(value.year, value.week);
  }
}
function resolvePeriod(prefix, unit) {
  const now = /* @__PURE__ */ new Date();
  const offset = prefix === "last" ? -1 : prefix === "next" ? 1 : 0;
  if (unit === "week") {
    const day = now.getDay();
    const monday = new Date(now);
    monday.setDate(now.getDate() - (day + 6) % 7 + offset * 7);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return { type: "range", start: msToDate(monday.getTime()), end: msToDate(sunday.getTime()) };
  }
  if (unit === "month") {
    const year = now.getFullYear();
    const month = now.getMonth() + offset;
    const start = new Date(year, month, 1);
    const end = new Date(year, month + 1, 0);
    return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
  }
  const quarter = Math.floor(now.getMonth() / 3) + 1 + offset;
  return resolveQuarter(now.getFullYear(), quarter);
}
function resolveQuarter(year, quarter) {
  const startMonth = (quarter - 1) * 3;
  const start = new Date(year, startMonth, 1);
  const end = new Date(year, startMonth + 3, 0);
  return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
}
function parseStoredSector(period) {
  const upper = period.trim().toUpperCase();
  let m = upper.match(/^(\d{4})-W(\d{2})$/);
  if (m) return { unit: "week", year: Number(m[1]), value: Number(m[2]) };
  m = upper.match(/^(\d{4})-(\d{2})$/);
  if (m) return { unit: "month", year: Number(m[1]), value: Number(m[2]) };
  m = upper.match(/^(\d{4})-Q([1-4])$/);
  if (m) return { unit: "quarter", year: Number(m[1]), value: Number(m[2]) };
  return null;
}
function resolveSector(period) {
  const sector = parseStoredSector(period);
  if (!sector) return null;
  switch (sector.unit) {
    case "week":
      return resolveWeek(sector.year, sector.value);
    case "month":
      return resolveMonth(sector.year, sector.value);
    case "quarter":
      return resolveQuarter(sector.year, sector.value);
  }
}
function sectorUnit(period) {
  return parseStoredSector(period)?.unit ?? null;
}
function sectorPeriodFor(prefix, unit) {
  const range = resolvePeriod(prefix, unit);
  if (range.type !== "range") return null;
  const start = /* @__PURE__ */ new Date(`${range.start}T00:00:00`);
  if (unit === "week") {
    const info = isoWeekInfo(start);
    return `${info.year}-W${String(info.week).padStart(2, "0")}`;
  }
  if (unit === "month") {
    return `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}`;
  }
  return `${start.getFullYear()}-Q${Math.floor(start.getMonth() / 3) + 1}`;
}
function sectorIsCarried(period) {
  const range = resolveSector(period);
  if (!range || range.type !== "range") return false;
  const unit = sectorUnit(period);
  if (!unit) return false;
  const current = resolvePeriod("this", unit);
  if (current.type !== "range") return false;
  return range.end < current.start;
}
function resolveMonth(year, month) {
  if (month < 1 || month > 12) return null;
  const start = new Date(year, month - 1, 1);
  const end = new Date(year, month, 0);
  return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
}
function isValidIsoWeek(year, week) {
  return isoWeekStart(year, week) !== null;
}
function resolveWeek(year, week) {
  const start = isoWeekStart(year, week);
  if (!start) return null;
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
}
function isoWeekStart(year, week) {
  if (week < 1 || week > 53) return null;
  const jan4 = new Date(year, 0, 4);
  const jan4Day = jan4.getDay() === 0 ? 7 : jan4.getDay();
  const monday = new Date(year, 0, 4 - (jan4Day - 1) + (week - 1) * 7);
  const info = isoWeekInfo(monday);
  if (info.year !== year || info.week !== week) return null;
  return monday;
}
function isoWeekInfo(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay() === 0 ? 7 : d.getDay();
  d.setDate(d.getDate() + 4 - day);
  const year = d.getFullYear();
  const dayOfYear = Math.round(
    (Date.UTC(year, d.getMonth(), d.getDate()) - Date.UTC(year, 0, 1)) / 864e5
  ) + 1;
  const week = Math.ceil(dayOfYear / 7);
  return { year, week };
}

// src/i18n/index.ts
var import_obsidian2 = require("obsidian");

// src/i18n/fr.ts
var strings = {
  "loading": "Chargement\u2026",
  "empty": "Aucune t\xE2che ne correspond \xE0 ce filtre.",
  "not-connected": "Non connect\xE9 : renseignez l'adresse du serveur et le jeton d'API dans les r\xE9glages du plugin.",
  "retry": "R\xE9essayer",
  "open-settings": "Se connecter",
  "refresh": "Rafra\xEEchir",
  "edit-task": "\xC9diter la t\xE2che\u2026",
  "view-on-server": "Voir sur le serveur",
  "delete-task": "Supprimer la t\xE2che",
  "add-subtask": "Ajouter une sous-t\xE2che\u2026",
  "due-today": "Pour aujourd'hui",
  "due-tomorrow": "Pour demain",
  "due-next-week": "Dans une semaine",
  "clear-due": "Retirer la date",
  "badge.recurring": "R\xE9current",
  "badge.habit": "Habitude",
  "badge.pending": "En attente",
  "queue.remove": "Retirer de la file d'attente",
  "priority": "Priorit\xE9",
  "task-deleted": "T\xE2che supprim\xE9e",
  "title-saved": "Titre modifi\xE9",
  "add-task": "Ajouter une t\xE2che\u2026",
  "settings.connected": "Connect\xE9",
  "settings.disconnect-btn": "D\xE9connecter",
  "settings.server-url": "Adresse du serveur",
  "settings.server-url-desc": "Votre serveur OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Jeton API",
  "settings.api-token-desc": "Jeton d'acc\xE8s complet depuis R\xE9glages \u2192 Int\xE9grations \u2192 Jetons API",
  "settings.connect": "Connexion",
  "settings.connect-desc": "Tester la connexion et lancer la synchronisation",
  "settings.connect-btn": "Connecter",
  "settings.allow-edit": "Modifier les t\xE2ches",
  "settings.allow-edit-desc": "\xC9dition du titre, case \xE0 cocher, menu contextuel et ajout de sous-t\xE2che dans les blocs. D\xE9sactiv\xE9 : un clic sur la t\xE2che l'ouvre dans OpenTodo.",
  "settings.inline-edit": "Modification inline",
  "settings.inline-edit-desc": "Un clic sur le titre ou les m\xE9tadonn\xE9es modifie le titre sur place. D\xE9sactiv\xE9 : le clic ouvre la fen\xEAtre d'\xE9dition de la t\xE2che (ou la page de la t\xE2che sur le serveur si \xAB Modifier les t\xE2ches \xBB est d\xE9sactiv\xE9 aussi). Ctrl/Cmd+clic ouvre toujours la t\xE2che dans OpenTodo.",
  "settings.allow-create": "Ajouter des t\xE2ches",
  "settings.allow-create-desc": "Champ de saisie en haut des blocs (la commande \xAB Ajouter une t\xE2che \xBB reste disponible).",
  "settings.show-meta": "M\xE9tadonn\xE9es des t\xE2ches",
  "settings.show-meta-desc": "Ligne date, priorit\xE9, projet, \xE9tiquettes et badges sous le titre.",
  "settings.ribbon-icon": "Ic\xF4ne du ruban",
  "settings.ribbon-icon-desc": "Affiche une ic\xF4ne du ruban qui ouvre le constructeur de bloc (Construire un bloc). D\xE9sactiv\xE9e, la commande reste disponible dans la palette de commandes.",
  "settings.poll-interval": "Intervalle d'actualisation (secondes)",
  "settings.poll-interval-desc": "Fr\xE9quence d'interrogation du serveur. 30 par d\xE9faut, 10 minimum.",
  "settings.display-heading": "Affichage",
  "settings.queue-heading": "Modifications en attente",
  "settings.queue-pending-desc": "Cr\xE9\xE9es ou modifi\xE9es pendant que le serveur \xE9tait injoignable. Elles seront envoy\xE9es \xE0 la prochaine synchronisation r\xE9ussie.",
  "settings.send-now": "Envoyer maintenant",
  "offline-create": "Hors ligne - la modification n'a pas pu \xEAtre enregistr\xE9e. Reconnectez-vous et r\xE9essayez.",
  "change-queued": "Hors ligne - la modification sera envoy\xE9e \xE0 la prochaine synchronisation.",
  "offline-cache": "Hors ligne - t\xE2ches en cache, les modifications seront envoy\xE9es \xE0 la reconnexion.",
  "load-error-offline": "Hors ligne - impossible de charger les t\xE2ches.",
  "cancel": "Annuler",
  "create": "Cr\xE9er",
  "subtask-of": "Sous-t\xE2che de \xAB {title} \xBB",
  "subtask-placeholder": "Titre\u2026 (@\xE9tiquette p1 demain accept\xE9s)",
  "subtask-project-ignored": "Une sous-t\xE2che reste dans le projet de son parent : \xAB {name} \xBB ignor\xE9",
  "command.refresh": "Rafra\xEEchir",
  "command.insert-block": "Construire un bloc",
  "command.quick-add": "Ajouter une t\xE2che",
  "command.create-project": "Cr\xE9er un projet",
  "command.create-label": "Cr\xE9er une \xE9tiquette",
  "create-project.placeholder": "Nom du projet",
  "create-label.placeholder": "Nom de l'\xE9tiquette",
  "name-modal.hint": "Entr\xE9e pour cr\xE9er \xB7 \xC9chap pour fermer",
  "name-modal.quote": "Un nom ne peut pas contenir de guillemet",
  "quickadd.title": "Ajouter une t\xE2che",
  "quickadd.placeholder": "Titre\u2026 (#projet @\xE9tiquette p1 demain accept\xE9s)",
  "quickadd.hint": "Entr\xE9e pour cr\xE9er \xB7 \xC9chap pour fermer. Sans #projet ni date, la t\xE2che va dans la bo\xEEte de r\xE9ception.",
  "quickadd.inbox": "\u2192 bo\xEEte de r\xE9ception",
  "editor.title": "Titre",
  "editor.due": "\xC9ch\xE9ance",
  "editor.due-placeholder": "demain, dans 3 jours, 15/01/2027, 15h30\u2026",
  "editor.due-invalid": "Date non reconnue \u2014 l'\xE9ch\xE9ance ne sera pas modifi\xE9e",
  "editor.pick-date": "Choisir une date",
  "editor.project": "Projet",
  "editor.no-project": "Sans projet",
  "editor.labels": "\xC9tiquettes",
  "editor.new-project": "+ Nouveau projet\u2026",
  "editor.new-label": "+ Nouvelle \xE9tiquette\u2026",
  "editor.description": "Description",
  "editor.save": "Enregistrer",
  "task-saved": "T\xE2che modifi\xE9e",
  "editor.description-too-long": "Description trop longue : OpenTodo en garde 64 Ko au maximum.",
  "connect-read-token": "Ce jeton API est en lecture seule : la synchronisation demande un jeton complet (R\xE9glages \u2192 Int\xE9grations \u2192 Jetons API).",
  "command.not-configured": "OpenTodo : non connect\xE9 \u2014 r\xE9glages du plugin",
  "builder.title": "Construire un bloc",
  "builder.filter": "Filtre",
  "builder.add-condition": "+ Ajouter une condition",
  "builder.options": "Options du bloc",
  "builder.code-preview": "Aper\xE7u du code",
  "builder.task-preview": "T\xE2ches correspondantes",
  "builder.copy": "Copier le code",
  "builder.copied": "Code copi\xE9 dans le presse-papiers",
  "builder.no-match": "Aucune t\xE2che ne correspond",
  "builder.cancel": "Annuler",
  "builder.insert": "Ins\xE9rer",
  "builder.and": "ET",
  "builder.or": "OU",
  "builder.type.due": "\xC9ch\xE9ance",
  "builder.type.deadline": "Date limite",
  "builder.type.created": "Cr\xE9\xE9e le",
  "builder.type.project": "Projet",
  "builder.type.noproject": "Sans projet",
  "builder.type.nolabels": "Sans \xE9tiquette",
  "builder.type.label": "\xC9tiquette",
  "builder.type.priority": "Priorit\xE9",
  "builder.type.keyword": "Mot-cl\xE9",
  "builder.type.search": "Recherche",
  "builder.type.energy": "\xC9nergie",
  "builder.type.section": "Section",
  "builder.search-placeholder": "texte \xE0 chercher\u2026",
  "builder.section-placeholder": "nom de section\u2026",
  "builder.opt.subtasks": "Sous-t\xE2ches",
  "builder.opt.sections": "Sections",
  "builder.opt.show-completed": "Termin\xE9es",
  "builder.opt.noinput": "Sans saisie",
  "builder.opt.nometa": "Sans m\xE9tadonn\xE9es",
  "builder.opt.sort": "Tri",
  "builder.opt.sort-default": "d\xE9faut",
  "builder.opt.sort-priority": "priorit\xE9",
  "builder.opt.sort-due": "\xE9ch\xE9ance",
  "builder.opt.sort-created": "cr\xE9ation",
  "builder.opt.sort-title": "titre",
  "builder.opt.limit": "Limite",
  "builder.opt.more": "Voir plus"
};
var templates = {
  "show-more": (n) => `Voir plus (${n})`,
  "builder.match-count": (n) => `${n} t\xE2che${n !== 1 ? "s" : ""} correspond${n !== 1 ? "ent" : ""}`,
  "task-checkbox": (done) => done ? "Rouvrir la t\xE2che" : "Marquer la t\xE2che comme termin\xE9e",
  "parse-error": {
    "expected-name": "Nom attendu",
    "unterminated-quote": "Guillemet non ferm\xE9",
    "unexpected-text": (pos) => `Texte inattendu \xE0 la position ${pos}`,
    "expected-closing-paren": "Parenth\xE8se fermante attendue",
    "invalid-energy": (val) => `Niveau d'\xE9nergie invalide : ${val} (deep, medium ou low)`,
    "invalid-request-status": (val) => `Statut de demande invalide : ${val} (new, open, waiting, resolved ou closed)`,
    "invalid-sector": (val) => `Secteur invalide : ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `Terme inconnu \xE0 la position ${pos}`,
    "expected-date": (pos) => `Valeur de date attendue \xE0 la position ${pos}`,
    "invalid-comparison": (field) => `Comparaison invalide sur ${field} : seul = est accept\xE9`
  },
  "task-count": (open, done) => {
    let s = `${open} t\xE2che${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} termin\xE9e${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Erreur de rendu : ${msg}`,
  "filter-error": (msg) => `Erreur de filtre : ${msg}`,
  "task-created": (title) => `T\xE2che cr\xE9\xE9e : ${title}`,
  "name-modal.existing": (names) => `Existant : ${names}`,
  "name-modal.exists": (name) => `\xAB ${name} \xBB existe d\xE9j\xE0`,
  "autocomplete.create": (name) => `+ Cr\xE9er \xAB ${name} \xBB`,
  "project-created": (name) => `Projet cr\xE9\xE9 : ${name}`,
  "label-created": (name) => `\xC9tiquette cr\xE9\xE9e : ${name}`,
  "task-queued": (title) => `Hors ligne : \xAB ${title} \xBB est en attente, elle sera cr\xE9\xE9e au retour de la connexion`,
  "outbox-flushed": (n) => `${n} modification${n !== 1 ? "s" : ""} en attente envoy\xE9e${n !== 1 ? "s" : ""}`,
  "outbox-dropped": (title, msg) => `Modification en attente abandonn\xE9e : ${title} (${msg})`,
  "queue.removed": (title) => `Retir\xE9e de la file d'attente : ${title}`,
  "settings.queue-pending": (n) => `${n} modification${n !== 1 ? "s" : ""} en attente d'envoi`,
  "create-failed": (msg) => `\xC9chec de cr\xE9ation : ${msg}`,
  "update-failed": (msg) => `\xC9chec de mise \xE0 jour : ${msg}`,
  "delete-confirm": (title) => `Supprimer \xAB ${title} \xBB ?`,
  "connect-failed": (msg) => `\xC9chec de connexion : ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes : \xE9chec de connexion \u2014 ${msg}`,
  "load-error": (msg) => `Impossible de charger les t\xE2ches : ${msg}`,
  "connected": (version) => `Connect\xE9 \xE0 OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `Connect\xE9 \xE0 ${url} en tant que ${user} \xB7 OpenTodo ${version}` : `Connect\xE9 \xE0 ${url} en tant que ${user}`,
  // Credits: sentences split into segments so links sit on the text itself
  "credits.made-by": () => " par ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Signaler un bug",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "Demander une nouvelle fonctionnalit\xE9",
    after: ""
  })
};

// src/i18n/en.ts
var strings2 = {
  "loading": "Loading\u2026",
  "empty": "No tasks match this filter.",
  "not-connected": "Not connected: set the server address and API token in the plugin settings.",
  "retry": "Retry",
  "open-settings": "Connect",
  "refresh": "Refresh",
  "edit-task": "Edit task\u2026",
  "view-on-server": "View on the server",
  "delete-task": "Delete task",
  "add-subtask": "Add a subtask\u2026",
  "due-today": "Due today",
  "due-tomorrow": "Due tomorrow",
  "due-next-week": "In one week",
  "clear-due": "Clear due date",
  "badge.recurring": "Recurring",
  "badge.habit": "Habit",
  "badge.pending": "Queued",
  "queue.remove": "Remove from queue",
  "priority": "Priority",
  "task-deleted": "Task deleted",
  "title-saved": "Title updated",
  "add-task": "Add a task\u2026",
  "settings.connected": "Connected",
  "settings.disconnect-btn": "Disconnect",
  "settings.server-url": "Server address",
  "settings.server-url-desc": "Your OpenTodo server (e.g. todo.example.com)",
  "settings.api-token": "API token",
  "settings.api-token-desc": "Full-access token from Settings \u2192 Integrations \u2192 API tokens",
  "settings.connect": "Connection",
  "settings.connect-desc": "Test the connection and start syncing",
  "settings.connect-btn": "Connect",
  "settings.allow-edit": "Edit tasks",
  "settings.allow-edit-desc": "Inline title editing, checkbox, context menu and subtask button in blocks. When off, clicking a task opens it in OpenTodo.",
  "settings.inline-edit": "Inline editing",
  "settings.inline-edit-desc": "Clicking a task title or its metadata edits the title inline. When off, the click opens the task editor window instead (or the task page on the server if Edit tasks is off too). Ctrl/Cmd+click always opens the task in OpenTodo.",
  "settings.allow-create": "Add tasks",
  "settings.allow-create-desc": "Input field at the top of blocks (the \u201CAdd a task\u201D command stays available).",
  "settings.show-meta": "Task metadata",
  "settings.show-meta-desc": "Due date, priority, project, labels and badges line under the title.",
  "settings.ribbon-icon": "Ribbon icon",
  "settings.ribbon-icon-desc": "Show a ribbon icon that opens the block builder (Build a block). When off, the command stays available in the command palette.",
  "settings.poll-interval": "Refresh interval (seconds)",
  "settings.poll-interval-desc": "How often the server is polled. 30 by default, 10 minimum.",
  "settings.display-heading": "Display",
  "settings.queue-heading": "Pending changes",
  "settings.queue-pending-desc": "Created or edited while the server was unreachable. They are sent at the next successful sync.",
  "settings.send-now": "Send now",
  "offline-create": "Offline - the change could not be saved. Reconnect and try again.",
  "change-queued": "Offline - the change will be sent at the next sync.",
  "offline-cache": "Offline - showing cached tasks, changes will be sent when the connection is back.",
  "load-error-offline": "Offline - could not load the tasks.",
  "cancel": "Cancel",
  "create": "Create",
  "subtask-of": 'Subtask of "{title}"',
  "subtask-placeholder": "Title\u2026 (@label p1 tomorrow accepted)",
  "subtask-project-ignored": "A subtask stays in its parent's project: {name} ignored",
  "command.refresh": "Refresh",
  "command.insert-block": "Build a block",
  "command.quick-add": "Add a task",
  "command.create-project": "Create a project",
  "command.create-label": "Create a label",
  "create-project.placeholder": "Project name",
  "create-label.placeholder": "Label name",
  "name-modal.hint": "Enter to create \xB7 Esc to close",
  "name-modal.quote": "A name cannot contain a double quote",
  "quickadd.title": "Add a task",
  "quickadd.placeholder": "Title\u2026 (#project @label p1 tomorrow accepted)",
  "quickadd.hint": "Enter to create \xB7 Esc to close. Without #project or a date, the task goes to the inbox.",
  "quickadd.inbox": "\u2192 inbox",
  "editor.title": "Title",
  "editor.due": "Due date",
  "editor.due-placeholder": "tomorrow, in 3 days, 2027-01-15, 15:30\u2026",
  "editor.due-invalid": "Date not recognized \u2014 the due date will stay unchanged",
  "editor.pick-date": "Pick a date",
  "editor.project": "Project",
  "editor.no-project": "No project",
  "editor.labels": "Labels",
  "editor.new-project": "+ New project\u2026",
  "editor.new-label": "+ New label\u2026",
  "editor.description": "Description",
  "editor.save": "Save",
  "task-saved": "Task updated",
  "editor.description-too-long": "Description is too long: OpenTodo keeps at most 64 KB.",
  "connect-read-token": "This API token is read-only: syncing needs a full-access token (Settings \u2192 Integrations \u2192 API tokens).",
  "command.not-configured": "OpenTodo: not connected \u2014 plugin settings",
  "builder.title": "Build a block",
  "builder.filter": "Filter",
  "builder.add-condition": "+ Add a condition",
  "builder.options": "Block options",
  "builder.code-preview": "Code preview",
  "builder.task-preview": "Matching tasks",
  "builder.copy": "Copy code",
  "builder.copied": "Code copied to clipboard",
  "builder.no-match": "No tasks match",
  "builder.cancel": "Cancel",
  "builder.insert": "Insert",
  "builder.and": "AND",
  "builder.or": "OR",
  "builder.type.due": "Due date",
  "builder.type.deadline": "Deadline",
  "builder.type.created": "Created on",
  "builder.type.project": "Project",
  "builder.type.noproject": "No project",
  "builder.type.nolabels": "No labels",
  "builder.type.label": "Label",
  "builder.type.priority": "Priority",
  "builder.type.keyword": "Keyword",
  "builder.type.search": "Search",
  "builder.type.energy": "Energy",
  "builder.type.section": "Section",
  "builder.search-placeholder": "text to search\u2026",
  "builder.section-placeholder": "section name\u2026",
  "builder.opt.subtasks": "Subtasks",
  "builder.opt.sections": "Sections",
  "builder.opt.show-completed": "Completed",
  "builder.opt.noinput": "No input",
  "builder.opt.nometa": "No metadata",
  "builder.opt.sort": "Sort",
  "builder.opt.sort-default": "default",
  "builder.opt.sort-priority": "priority",
  "builder.opt.sort-due": "due date",
  "builder.opt.sort-created": "created",
  "builder.opt.sort-title": "title",
  "builder.opt.limit": "Limit",
  "builder.opt.more": "Show more"
};
var templates2 = {
  "show-more": (n) => `Show more (${n})`,
  "builder.match-count": (n) => `${n} matching task${n !== 1 ? "s" : ""}`,
  "task-checkbox": (done) => done ? "Reopen task" : "Mark task as done",
  "parse-error": {
    "expected-name": "Expected a name",
    "unterminated-quote": "Unterminated quoted name",
    "unexpected-text": (pos) => `Unexpected text at position ${pos}`,
    "expected-closing-paren": "Expected closing parenthesis",
    "invalid-energy": (val) => `Invalid energy value: ${val} (deep, medium or low)`,
    "invalid-request-status": (val) => `Invalid request status: ${val} (new, open, waiting, resolved or closed)`,
    "invalid-sector": (val) => `Invalid sector: ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `Unknown term at position ${pos}`,
    "expected-date": (pos) => `Expected a date value at position ${pos}`,
    "invalid-comparison": (field) => `Invalid comparison on ${field}: only = is accepted`
  },
  "task-count": (open, done) => {
    let s = `${open} task${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} done`;
    return s;
  },
  "render-error": (msg) => `Render error: ${msg}`,
  "filter-error": (msg) => `Filter error: ${msg}`,
  "task-created": (title) => `Task created: ${title}`,
  "name-modal.existing": (names) => `Existing: ${names}`,
  "name-modal.exists": (name) => `"${name}" already exists`,
  "autocomplete.create": (name) => `+ Create \u201C${name}\u201D`,
  "project-created": (name) => `Project created: ${name}`,
  "label-created": (name) => `Label created: ${name}`,
  "task-queued": (title) => `Offline: "${title}" is queued, it will be created when the connection is back`,
  "outbox-flushed": (n) => `${n} queued change${n !== 1 ? "s" : ""} sent`,
  "outbox-dropped": (title, msg) => `Queued change dropped: ${title} (${msg})`,
  "queue.removed": (title) => `Removed from the queue: ${title}`,
  "settings.queue-pending": (n) => `${n} queued change${n !== 1 ? "s" : ""} waiting to be sent`,
  "create-failed": (msg) => `Creation failed: ${msg}`,
  "update-failed": (msg) => `Update failed: ${msg}`,
  "delete-confirm": (title) => `Delete "${title}"?`,
  "connect-failed": (msg) => `Connection failed: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: connection failed \u2014 ${msg}`,
  "load-error": (msg) => `Could not load tasks: ${msg}`,
  "connected": (version) => `Connected to OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `Connected to ${url} as ${user} \xB7 OpenTodo ${version}` : `Connected to ${url} as ${user}`,
  "credits.made-by": () => " by ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Report a bug",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "request a new feature",
    after: ""
  })
};

// src/i18n/de.ts
var strings3 = {
  "loading": "Laden\u2026",
  "empty": "Keine Aufgaben entsprechen diesem Filter.",
  "not-connected": "Nicht verbunden: Serveradresse und API-Token in den Plugin-Einstellungen eintragen.",
  "retry": "Erneut versuchen",
  "open-settings": "Verbinden",
  "refresh": "Aktualisieren",
  "edit-task": "Aufgabe bearbeiten\u2026",
  "view-on-server": "Auf dem Server ansehen",
  "delete-task": "Aufgabe l\xF6schen",
  "add-subtask": "Teilaufgabe hinzuf\xFCgen\u2026",
  "due-today": "Heute f\xE4llig",
  "due-tomorrow": "Morgen f\xE4llig",
  "due-next-week": "In einer Woche",
  "clear-due": "F\xE4lligkeitsdatum entfernen",
  "badge.recurring": "Wiederkehrend",
  "badge.habit": "Gewohnheit",
  "badge.pending": "Ausstehend",
  "queue.remove": "Aus der Warteschlange entfernen",
  "priority": "Priorit\xE4t",
  "task-deleted": "Aufgabe gel\xF6scht",
  "title-saved": "Titel aktualisiert",
  "add-task": "Aufgabe hinzuf\xFCgen\u2026",
  "settings.connected": "Verbunden",
  "settings.disconnect-btn": "Trennen",
  "settings.server-url": "Serveradresse",
  "settings.server-url-desc": "Ihr OpenTodo-Server (z.\xA0B. todo.example.com)",
  "settings.api-token": "API-Token",
  "settings.api-token-desc": "Vollzugriffs-Token aus Einstellungen \u2192 Integrationen \u2192 API-Token",
  "settings.connect": "Verbindung",
  "settings.connect-desc": "Verbindung testen und Synchronisierung starten",
  "settings.connect-btn": "Verbinden",
  "settings.allow-edit": "Aufgaben bearbeiten",
  "settings.allow-edit-desc": "Inline-Titelbearbeitung, Kontrollk\xE4stchen, Kontextmen\xFC und Unteraufgaben-Schaltfl\xE4che in Bl\xF6cken. Deaktiviert: Ein Klick auf die Aufgabe \xF6ffnet sie in OpenTodo.",
  "settings.inline-edit": "Inline bearbeiten",
  "settings.inline-edit-desc": "Ein Klick auf Titel oder Metadaten bearbeitet den Titel direkt. Deaktiviert: Der Klick \xF6ffnet das Aufgaben-Bearbeitungsfenster (oder die Aufgabenseite auf dem Server, wenn \u201EAufgaben bearbeiten\u201C ebenfalls aus ist). Strg/Cmd+Klick \xF6ffnet die Aufgabe immer in OpenTodo.",
  "settings.allow-create": "Aufgaben hinzuf\xFCgen",
  "settings.allow-create-desc": "Eingabefeld oben in den Bl\xF6cken (der Befehl \u201EAufgabe hinzuf\xFCgen\u201C bleibt verf\xFCgbar).",
  "settings.show-meta": "Aufgaben-Metadaten",
  "settings.show-meta-desc": "Zeile mit F\xE4lligkeitsdatum, Priorit\xE4t, Projekt, Labels und Abzeichen unter dem Titel.",
  "settings.ribbon-icon": "Seitenleisten-Symbol",
  "settings.ribbon-icon-desc": "Zeigt ein Symbol in der Seitenleiste, das den Block-Generator \xF6ffnet (Block erstellen). Deaktiviert bleibt der Befehl in der Befehlspalette verf\xFCgbar.",
  "settings.poll-interval": "Aktualisierungsintervall (Sekunden)",
  "settings.poll-interval-desc": "Wie oft der Server abgefragt wird. Standard 30, Minimum 10.",
  "settings.display-heading": "Anzeige",
  "settings.queue-heading": "Ausstehende \xC4nderungen",
  "settings.queue-pending-desc": "Erstellt oder ge\xE4ndert, w\xE4hrend der Server nicht erreichbar war. Sie werden bei der n\xE4chsten erfolgreichen Synchronisierung gesendet.",
  "settings.send-now": "Jetzt senden",
  "offline-create": "Offline - die \xC4nderung konnte nicht gespeichert werden. Verbindung wiederherstellen und erneut versuchen.",
  "change-queued": "Offline - die \xC4nderung wird bei der n\xE4chsten Synchronisierung gesendet.",
  "offline-cache": "Offline - zwischengespeicherte Aufgaben, \xC4nderungen werden bei der n\xE4chsten Verbindung gesendet.",
  "load-error-offline": "Offline - die Aufgaben konnten nicht geladen werden.",
  "cancel": "Abbrechen",
  "create": "Erstellen",
  "subtask-of": 'Teilaufgabe von "{title}"',
  "subtask-placeholder": "Titel\u2026 (@label p1 morgen m\xF6glich)",
  "subtask-project-ignored": "Eine Teilaufgabe bleibt im Projekt der \xFCbergeordneten Aufgabe: {name} ignoriert",
  "command.refresh": "Aktualisieren",
  "command.insert-block": "Block erstellen",
  "command.quick-add": "Aufgabe hinzuf\xFCgen",
  "command.create-project": "Projekt erstellen",
  "command.create-label": "Label erstellen",
  "create-project.placeholder": "Projektname",
  "create-label.placeholder": "Labelname",
  "name-modal.hint": "Enter zum Erstellen \xB7 Esc zum Schlie\xDFen",
  "name-modal.quote": "Ein Name darf kein Anf\xFChrungszeichen enthalten",
  "quickadd.title": "Aufgabe hinzuf\xFCgen",
  "quickadd.placeholder": "Titel\u2026 (#Projekt @Label p1 morgen m\xF6glich)",
  "quickadd.hint": "Enter zum Erstellen \xB7 Esc zum Schlie\xDFen. Ohne #Projekt oder Datum landet die Aufgabe im Eingang.",
  "quickadd.inbox": "\u2192 Eingang",
  "editor.title": "Titel",
  "editor.due": "F\xE4lligkeitsdatum",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "Datum nicht erkannt \u2014 das F\xE4lligkeitsdatum bleibt unver\xE4ndert",
  "editor.pick-date": "Datum w\xE4hlen",
  "editor.project": "Projekt",
  "editor.no-project": "Kein Projekt",
  "editor.labels": "Labels",
  "editor.new-project": "+ Neues Projekt\u2026",
  "editor.new-label": "+ Neues Label\u2026",
  "editor.description": "Beschreibung",
  "editor.save": "Speichern",
  "task-saved": "Aufgabe aktualisiert",
  "editor.description-too-long": "Beschreibung zu lang: OpenTodo speichert h\xF6chstens 64 KB.",
  "connect-read-token": "Dieses API-Token ist schreibgesch\xFCtzt: F\xFCr die Synchronisierung ist ein Vollzugriffs-Token n\xF6tig (Einstellungen \u2192 Integrationen \u2192 API-Token).",
  "command.not-configured": "OpenTodo: nicht verbunden \u2014 Plugin-Einstellungen",
  "builder.title": "Block erstellen",
  "builder.filter": "Filter",
  "builder.add-condition": "+ Bedingung hinzuf\xFCgen",
  "builder.options": "Blockoptionen",
  "builder.code-preview": "Codevorschau",
  "builder.task-preview": "Passende Aufgaben",
  "builder.copy": "Code kopieren",
  "builder.copied": "Code in die Zwischenablage kopiert",
  "builder.no-match": "Keine passenden Aufgaben",
  "builder.cancel": "Abbrechen",
  "builder.insert": "Einf\xFCgen",
  "builder.and": "UND",
  "builder.or": "ODER",
  "builder.type.due": "F\xE4lligkeit",
  "builder.type.deadline": "Deadline",
  "builder.type.created": "Erstellt am",
  "builder.type.project": "Projekt",
  "builder.type.noproject": "Ohne Projekt",
  "builder.type.nolabels": "Ohne Labels",
  "builder.type.label": "Label",
  "builder.type.priority": "Priorit\xE4t",
  "builder.type.keyword": "Schl\xFCsselwort",
  "builder.type.search": "Suche",
  "builder.type.energy": "Energie",
  "builder.type.section": "Abschnitt",
  "builder.search-placeholder": "Suchtext\u2026",
  "builder.section-placeholder": "Abschnittsname\u2026",
  "builder.opt.subtasks": "Teilaufgaben",
  "builder.opt.sections": "Abschnitte",
  "builder.opt.show-completed": "Erledigte",
  "builder.opt.noinput": "Ohne Eingabe",
  "builder.opt.nometa": "Ohne Metadaten",
  "builder.opt.sort": "Sortierung",
  "builder.opt.sort-default": "Standard",
  "builder.opt.sort-priority": "Priorit\xE4t",
  "builder.opt.sort-due": "F\xE4lligkeit",
  "builder.opt.sort-created": "Erstellt",
  "builder.opt.sort-title": "Titel",
  "builder.opt.limit": "Limit",
  "builder.opt.more": "Mehr anzeigen"
};
var templates3 = {
  "show-more": (n) => `Mehr anzeigen (${n})`,
  "builder.match-count": (n) => `${n} passende Aufgabe${n !== 1 ? "n" : ""}`,
  "task-checkbox": (done) => done ? "Aufgabe wieder \xF6ffnen" : "Aufgabe als erledigt markieren",
  "parse-error": {
    "expected-name": "Name erwartet",
    "unterminated-quote": "Nicht geschlossener Name in Anf\xFChrungszeichen",
    "unexpected-text": (pos) => `Unerwarteter Text an Position ${pos}`,
    "expected-closing-paren": "Schlie\xDFende Klammer erwartet",
    "invalid-energy": (val) => `Ung\xFCltiger Energielevel: ${val} (deep, medium oder low)`,
    "invalid-request-status": (val) => `Ung\xFCltiger Anfragestatus: ${val} (new, open, waiting, resolved oder closed)`,
    "invalid-sector": (val) => `Ung\xFCltiger Zeitraum: ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `Unbekannter Begriff an Position ${pos}`,
    "expected-date": (pos) => `Datumswert an Position ${pos} erwartet`,
    "invalid-comparison": (field) => `Ung\xFCltiger Vergleich f\xFCr ${field}: nur = ist erlaubt`
  },
  "task-count": (open, done) => {
    let s = `${open} Aufgabe${open !== 1 ? "n" : ""}`;
    if (done > 0) s += ` \xB7 ${done} erledigt`;
    return s;
  },
  "render-error": (msg) => `Darstellungsfehler: ${msg}`,
  "filter-error": (msg) => `Filterfehler: ${msg}`,
  "task-created": (title) => `Aufgabe erstellt: ${title}`,
  "name-modal.existing": (names) => `Vorhanden: ${names}`,
  "name-modal.exists": (name) => `\u201E${name}\u201C existiert bereits`,
  "autocomplete.create": (name) => `+ \u201E${name}\u201C erstellen`,
  "project-created": (name) => `Projekt erstellt: ${name}`,
  "label-created": (name) => `Label erstellt: ${name}`,
  "task-queued": (title) => `Offline: \u201E${title}\u201C wartet und wird erstellt, sobald die Verbindung wieder da ist`,
  "outbox-flushed": (n) => `${n} ausstehende \xC4nderung${n !== 1 ? "en" : ""} gesendet`,
  "outbox-dropped": (title, msg) => `Ausstehende \xC4nderung verworfen: ${title} (${msg})`,
  "queue.removed": (title) => `Aus der Warteschlange entfernt: ${title}`,
  "settings.queue-pending": (n) => n === 1 ? "1 ausstehende \xC4nderung wartet auf das Senden" : `${n} ausstehende \xC4nderungen warten auf das Senden`,
  "create-failed": (msg) => `Erstellung fehlgeschlagen: ${msg}`,
  "update-failed": (msg) => `Aktualisierung fehlgeschlagen: ${msg}`,
  "delete-confirm": (title) => `"${title}" l\xF6schen?`,
  "connect-failed": (msg) => `Verbindung fehlgeschlagen: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: Verbindung fehlgeschlagen \u2014 ${msg}`,
  "load-error": (msg) => `Aufgaben konnten nicht geladen werden: ${msg}`,
  "connected": (version) => `Verbunden mit OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `Verbunden mit ${url} als ${user} \xB7 OpenTodo ${version}` : `Verbunden mit ${url} als ${user}`,
  "credits.made-by": () => " von ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Fehler melden",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "neue Funktion vorschlagen",
    after: ""
  })
};

// src/i18n/es.ts
var strings4 = {
  "loading": "Cargando\u2026",
  "empty": "Ninguna tarea coincide con este filtro.",
  "not-connected": "Sin conexi\xF3n: indica la direcci\xF3n del servidor y el token de API en los ajustes del plugin.",
  "retry": "Reintentar",
  "open-settings": "Conectar",
  "refresh": "Actualizar",
  "edit-task": "Editar tarea\u2026",
  "view-on-server": "Ver en el servidor",
  "delete-task": "Eliminar tarea",
  "add-subtask": "A\xF1adir subtarea\u2026",
  "due-today": "Para hoy",
  "due-tomorrow": "Para ma\xF1ana",
  "due-next-week": "En una semana",
  "clear-due": "Quitar fecha",
  "badge.recurring": "Recurrente",
  "badge.habit": "H\xE1bito",
  "badge.pending": "En cola",
  "queue.remove": "Quitar de la cola",
  "priority": "Prioridad",
  "task-deleted": "Tarea eliminada",
  "title-saved": "T\xEDtulo actualizado",
  "add-task": "A\xF1adir una tarea\u2026",
  "settings.connected": "Conectado",
  "settings.disconnect-btn": "Desconectar",
  "settings.server-url": "Direcci\xF3n del servidor",
  "settings.server-url-desc": "Tu servidor OpenTodo (ej. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acceso completo desde Ajustes \u2192 Integraciones \u2192 Tokens API",
  "settings.connect": "Conexi\xF3n",
  "settings.connect-desc": "Probar la conexi\xF3n e iniciar la sincronizaci\xF3n",
  "settings.connect-btn": "Conectar",
  "settings.allow-edit": "Editar tareas",
  "settings.allow-edit-desc": "Edici\xF3n del t\xEDtulo, casilla, men\xFA contextual y bot\xF3n de subtarea en los bloques. Desactivado: hacer clic en la tarea la abre en OpenTodo.",
  "settings.inline-edit": "Edici\xF3n en l\xEDnea",
  "settings.inline-edit-desc": "Hacer clic en el t\xEDtulo o en los metadatos edita el t\xEDtulo en el sitio. Desactivado: el clic abre la ventana de edici\xF3n de la tarea (o la p\xE1gina de la tarea en el servidor si \xABEditar tareas\xBB tambi\xE9n est\xE1 desactivado). Ctrl/Cmd+clic abre siempre la tarea en OpenTodo.",
  "settings.allow-create": "A\xF1adir tareas",
  "settings.allow-create-desc": "Campo de entrada en la parte superior de los bloques (el comando \xABA\xF1adir una tarea\xBB sigue disponible).",
  "settings.show-meta": "Metadatos de las tareas",
  "settings.show-meta-desc": "L\xEDnea con fecha, prioridad, proyecto, etiquetas e insignias bajo el t\xEDtulo.",
  "settings.ribbon-icon": "Icono de la barra lateral",
  "settings.ribbon-icon-desc": "Muestra un icono en la barra lateral que abre el constructor de bloques (Crear un bloque). Desactivado, el comando sigue disponible en la paleta de comandos.",
  "settings.poll-interval": "Intervalo de actualizaci\xF3n (segundos)",
  "settings.poll-interval-desc": "Frecuencia de consulta al servidor. 30 por defecto, 10 m\xEDnimo.",
  "settings.display-heading": "Visualizaci\xF3n",
  "settings.queue-heading": "Cambios en cola",
  "settings.queue-pending-desc": "Creadas o editadas mientras el servidor no era accesible. Se enviar\xE1n en la pr\xF3xima sincronizaci\xF3n correcta.",
  "settings.send-now": "Enviar ahora",
  "offline-create": "Sin conexi\xF3n - no se pudo guardar el cambio. Reconecta e int\xE9ntalo de nuevo.",
  "change-queued": "Sin conexi\xF3n - el cambio se enviar\xE1 en la pr\xF3xima sincronizaci\xF3n.",
  "offline-cache": "Sin conexi\xF3n - tareas en cach\xE9, los cambios se enviar\xE1n al reconectar.",
  "load-error-offline": "Sin conexi\xF3n - no se pudieron cargar las tareas.",
  "cancel": "Cancelar",
  "create": "Crear",
  "subtask-of": 'Subtarea de "{title}"',
  "subtask-placeholder": "T\xEDtulo\u2026 (@etiqueta p1 ma\xF1ana aceptados)",
  "subtask-project-ignored": "Una subtarea se queda en el proyecto de su tarea principal: {name} ignorado",
  "command.refresh": "Actualizar",
  "command.insert-block": "Crear un bloque",
  "command.quick-add": "A\xF1adir una tarea",
  "command.create-project": "Crear un proyecto",
  "command.create-label": "Crear una etiqueta",
  "create-project.placeholder": "Nombre del proyecto",
  "create-label.placeholder": "Nombre de la etiqueta",
  "name-modal.hint": "Enter para crear \xB7 Esc para cerrar",
  "name-modal.quote": "Un nombre no puede contener comillas",
  "quickadd.title": "A\xF1adir una tarea",
  "quickadd.placeholder": "T\xEDtulo\u2026 (#proyecto @etiqueta p1 ma\xF1ana aceptados)",
  "quickadd.hint": "Enter para crear \xB7 Esc para cerrar. Sin #proyecto ni fecha, la tarea va a la bandeja de entrada.",
  "quickadd.inbox": "\u2192 bandeja de entrada",
  "editor.title": "T\xEDtulo",
  "editor.due": "Fecha l\xEDmite",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "Fecha no reconocida \u2014 la fecha l\xEDmite no se modificar\xE1",
  "editor.pick-date": "Elegir una fecha",
  "editor.project": "Proyecto",
  "editor.no-project": "Sin proyecto",
  "editor.labels": "Etiquetas",
  "editor.new-project": "+ Nuevo proyecto\u2026",
  "editor.new-label": "+ Nueva etiqueta\u2026",
  "editor.description": "Descripci\xF3n",
  "editor.save": "Guardar",
  "task-saved": "Tarea actualizada",
  "editor.description-too-long": "La descripci\xF3n es demasiado larga: OpenTodo guarda como m\xE1ximo 64 KB.",
  "connect-read-token": "Este token API es de solo lectura: la sincronizaci\xF3n necesita un token de acceso completo (Ajustes \u2192 Integraciones \u2192 Tokens API).",
  "command.not-configured": "OpenTodo: sin conexi\xF3n \u2014 ajustes del plugin",
  "builder.title": "Crear un bloque",
  "builder.filter": "Filtro",
  "builder.add-condition": "+ A\xF1adir una condici\xF3n",
  "builder.options": "Opciones del bloque",
  "builder.code-preview": "Vista previa del c\xF3digo",
  "builder.task-preview": "Tareas coincidentes",
  "builder.copy": "Copiar el c\xF3digo",
  "builder.copied": "C\xF3digo copiado al portapapeles",
  "builder.no-match": "Ninguna tarea coincide",
  "builder.cancel": "Cancelar",
  "builder.insert": "Insertar",
  "builder.and": "Y",
  "builder.or": "O",
  "builder.type.due": "Vencimiento",
  "builder.type.deadline": "Fecha l\xEDmite",
  "builder.type.created": "Creada el",
  "builder.type.project": "Proyecto",
  "builder.type.noproject": "Sin proyecto",
  "builder.type.nolabels": "Sin etiquetas",
  "builder.type.label": "Etiqueta",
  "builder.type.priority": "Prioridad",
  "builder.type.keyword": "Palabra clave",
  "builder.type.search": "B\xFAsqueda",
  "builder.type.energy": "Energ\xEDa",
  "builder.type.section": "Secci\xF3n",
  "builder.search-placeholder": "texto a buscar\u2026",
  "builder.section-placeholder": "nombre de secci\xF3n\u2026",
  "builder.opt.subtasks": "Subtareas",
  "builder.opt.sections": "Secciones",
  "builder.opt.show-completed": "Completadas",
  "builder.opt.noinput": "Sin entrada",
  "builder.opt.nometa": "Sin metadatos",
  "builder.opt.sort": "Orden",
  "builder.opt.sort-default": "predeterminado",
  "builder.opt.sort-priority": "prioridad",
  "builder.opt.sort-due": "vencimiento",
  "builder.opt.sort-created": "creaci\xF3n",
  "builder.opt.sort-title": "t\xEDtulo",
  "builder.opt.limit": "L\xEDmite",
  "builder.opt.more": "Ver m\xE1s"
};
var templates4 = {
  "show-more": (n) => `Ver m\xE1s (${n})`,
  "builder.match-count": (n) => `${n} tarea${n !== 1 ? "s" : ""} coincide${n !== 1 ? "n" : ""}`,
  "task-checkbox": (done) => done ? "Reabrir la tarea" : "Marcar la tarea como hecha",
  "parse-error": {
    "expected-name": "Se esperaba un nombre",
    "unterminated-quote": "Nombre entre comillas sin cerrar",
    "unexpected-text": (pos) => `Texto inesperado en la posici\xF3n ${pos}`,
    "expected-closing-paren": "Se esperaba un par\xE9ntesis de cierre",
    "invalid-energy": (val) => `Nivel de energ\xEDa inv\xE1lido: ${val} (deep, medium o low)`,
    "invalid-request-status": (val) => `Estado de solicitud inv\xE1lido: ${val} (new, open, waiting, resolved o closed)`,
    "invalid-sector": (val) => `Sector inv\xE1lido: ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `T\xE9rmino desconocido en la posici\xF3n ${pos}`,
    "expected-date": (pos) => `Se esperaba una fecha en la posici\xF3n ${pos}`,
    "invalid-comparison": (field) => `Comparaci\xF3n no v\xE1lida en ${field}: solo se acepta =`
  },
  "task-count": (open, done) => {
    let s = `${open} tarea${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} completada${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Error de renderizado: ${msg}`,
  "filter-error": (msg) => `Error de filtro: ${msg}`,
  "task-created": (title) => `Tarea creada: ${title}`,
  "name-modal.existing": (names) => `Existentes: ${names}`,
  "name-modal.exists": (name) => `"${name}" ya existe`,
  "autocomplete.create": (name) => `+ Crear "${name}"`,
  "project-created": (name) => `Proyecto creado: ${name}`,
  "label-created": (name) => `Etiqueta creada: ${name}`,
  "task-queued": (title) => `Sin conexi\xF3n: "${title}" est\xE1 en cola, se crear\xE1 cuando vuelva la conexi\xF3n`,
  "outbox-flushed": (n) => `${n} cambio${n !== 1 ? "s" : ""} en cola enviado${n !== 1 ? "s" : ""}`,
  "outbox-dropped": (title, msg) => `Cambio en cola descartado: ${title} (${msg})`,
  "queue.removed": (title) => `Quitada de la cola: ${title}`,
  "settings.queue-pending": (n) => `${n} cambio${n !== 1 ? "s" : ""} en cola esperando env\xEDo`,
  "create-failed": (msg) => `Error al crear: ${msg}`,
  "update-failed": (msg) => `Error al actualizar: ${msg}`,
  "delete-confirm": (title) => `\xBFEliminar "${title}"?`,
  "connect-failed": (msg) => `Error de conexi\xF3n: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: error de conexi\xF3n \u2014 ${msg}`,
  "load-error": (msg) => `No se pudieron cargar las tareas: ${msg}`,
  "connected": (version) => `Conectado a OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `Conectado a ${url} como ${user} \xB7 OpenTodo ${version}` : `Conectado a ${url} como ${user}`,
  "credits.made-by": () => " por ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Informar de un error",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "solicitar una nueva funci\xF3n",
    after: ""
  })
};

// src/i18n/it.ts
var strings5 = {
  "loading": "Caricamento\u2026",
  "empty": "Nessuna attivit\xE0 corrisponde a questo filtro.",
  "not-connected": "Non connesso: inserisci l'indirizzo del server e il token API nelle impostazioni del plugin.",
  "retry": "Riprova",
  "open-settings": "Connetti",
  "refresh": "Aggiorna",
  "edit-task": "Modifica attivit\xE0\u2026",
  "view-on-server": "Vedi sul server",
  "delete-task": "Elimina attivit\xE0",
  "add-subtask": "Aggiungi sottoattivit\xE0\u2026",
  "due-today": "Per oggi",
  "due-tomorrow": "Per domani",
  "due-next-week": "Tra una settimana",
  "clear-due": "Rimuovi data",
  "badge.recurring": "Ricorrente",
  "badge.habit": "Abitudine",
  "badge.pending": "In coda",
  "queue.remove": "Rimuovi dalla coda",
  "priority": "Priorit\xE0",
  "task-deleted": "Attivit\xE0 eliminata",
  "title-saved": "Titolo aggiornato",
  "add-task": "Aggiungi un'attivit\xE0\u2026",
  "settings.connected": "Connesso",
  "settings.disconnect-btn": "Disconnetti",
  "settings.server-url": "Indirizzo del server",
  "settings.server-url-desc": "Il tuo server OpenTodo (es. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token di accesso completo da Impostazioni \u2192 Integrazioni \u2192 Token API",
  "settings.connect": "Connessione",
  "settings.connect-desc": "Testare la connessione e avviare la sincronizzazione",
  "settings.connect-btn": "Connetti",
  "settings.allow-edit": "Modifica attivit\xE0",
  "settings.allow-edit-desc": "Modifica del titolo, casella, menu contestuale e pulsante sottoattivit\xE0 nei blocchi. Disattivato: un clic sull'attivit\xE0 la apre in OpenTodo.",
  "settings.inline-edit": "Modifica in linea",
  "settings.inline-edit-desc": "Un clic sul titolo o sui metadati modifica il titolo sul posto. Disattivato: il clic apre la finestra di modifica dell'attivit\xE0 (o la pagina dell'attivit\xE0 sul server se anche \xABModifica attivit\xE0\xBB \xE8 disattivato). Ctrl/Cmd+clic apre sempre l'attivit\xE0 in OpenTodo.",
  "settings.allow-create": "Aggiungi attivit\xE0",
  "settings.allow-create-desc": "Campo di inserimento in cima ai blocchi (il comando \xABAggiungi un'attivit\xE0\xBB resta disponibile).",
  "settings.show-meta": "Metadati delle attivit\xE0",
  "settings.show-meta-desc": "Riga con data, priorit\xE0, progetto, etichette e badge sotto il titolo.",
  "settings.ribbon-icon": "Icona della barra laterale",
  "settings.ribbon-icon-desc": "Mostra un'icona nella barra laterale che apre il costruttore di blocchi (Crea un blocco). Disattivata, il comando resta disponibile nella palette dei comandi.",
  "settings.poll-interval": "Intervallo di aggiornamento (secondi)",
  "settings.poll-interval-desc": "Ogni quanto viene interrogato il server. 30 di default, 10 minimo.",
  "settings.display-heading": "Visualizzazione",
  "settings.queue-heading": "Modifiche in coda",
  "settings.queue-pending-desc": "Create o modificate mentre il server non era raggiungibile. Verranno inviate alla prossima sincronizzazione riuscita.",
  "settings.send-now": "Invia ora",
  "offline-create": "Offline - non \xE8 stato possibile salvare la modifica. Riconnettiti e riprova.",
  "change-queued": "Offline - la modifica verr\xE0 inviata alla prossima sincronizzazione.",
  "offline-cache": "Offline - attivit\xE0 dalla cache, le modifiche verranno inviate alla riconnessione.",
  "load-error-offline": "Offline - non \xE8 stato possibile caricare le attivit\xE0.",
  "cancel": "Annulla",
  "create": "Crea",
  "subtask-of": 'Sottocomito di "{title}"',
  "subtask-placeholder": "Titolo\u2026 (@etichetta p1 domani accettati)",
  "subtask-project-ignored": "Una sottoattivit\xE0 resta nel progetto dell'attivit\xE0 principale: {name} ignorato",
  "command.refresh": "Aggiorna",
  "command.insert-block": "Crea un blocco",
  "command.quick-add": "Aggiungi un'attivit\xE0",
  "command.create-project": "Crea un progetto",
  "command.create-label": "Crea un'etichetta",
  "create-project.placeholder": "Nome del progetto",
  "create-label.placeholder": "Nome dell'etichetta",
  "name-modal.hint": "Invio per creare \xB7 Esc per chiudere",
  "name-modal.quote": "Un nome non pu\xF2 contenere virgolette",
  "quickadd.title": "Aggiungi un'attivit\xE0",
  "quickadd.placeholder": "Titolo\u2026 (#progetto @etichetta p1 domani accettati)",
  "quickadd.hint": "Invio per creare \xB7 Esc per chiudere. Senza #progetto o data, l'attivit\xE0 va in arrivo.",
  "quickadd.inbox": "\u2192 arrivo",
  "editor.title": "Titolo",
  "editor.due": "Scadenza",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "Data non riconosciuta \u2014 la scadenza rester\xE0 invariata",
  "editor.pick-date": "Scegli una data",
  "editor.project": "Progetto",
  "editor.no-project": "Senza progetto",
  "editor.labels": "Etichette",
  "editor.new-project": "+ Nuovo progetto\u2026",
  "editor.new-label": "+ Nuova etichetta\u2026",
  "editor.description": "Descrizione",
  "editor.save": "Salva",
  "task-saved": "Attivit\xE0 aggiornata",
  "editor.description-too-long": "La descrizione \xE8 troppo lunga: OpenTodo ne conserva al massimo 64 KB.",
  "connect-read-token": "Questo token API \xE8 in sola lettura: la sincronizzazione richiede un token di accesso completo (Impostazioni \u2192 Integrazioni \u2192 Token API).",
  "command.not-configured": "OpenTodo: non connesso \u2014 impostazioni del plugin",
  "builder.title": "Crea un blocco",
  "builder.filter": "Filtro",
  "builder.add-condition": "+ Aggiungi una condizione",
  "builder.options": "Opzioni del blocco",
  "builder.code-preview": "Anteprima del codice",
  "builder.task-preview": "Attivit\xE0 corrispondenti",
  "builder.copy": "Copia il codice",
  "builder.copied": "Codice copiato negli appunti",
  "builder.no-match": "Nessuna attivit\xE0 corrisponde",
  "builder.cancel": "Annulla",
  "builder.insert": "Inserisci",
  "builder.and": "E",
  "builder.or": "O",
  "builder.type.due": "Scadenza",
  "builder.type.deadline": "Termine",
  "builder.type.created": "Creata il",
  "builder.type.project": "Progetto",
  "builder.type.noproject": "Senza progetto",
  "builder.type.nolabels": "Senza etichette",
  "builder.type.label": "Etichetta",
  "builder.type.priority": "Priorit\xE0",
  "builder.type.keyword": "Parola chiave",
  "builder.type.search": "Ricerca",
  "builder.type.energy": "Energia",
  "builder.type.section": "Sezione",
  "builder.search-placeholder": "testo da cercare\u2026",
  "builder.section-placeholder": "nome sezione\u2026",
  "builder.opt.subtasks": "Sottoattivit\xE0",
  "builder.opt.sections": "Sezioni",
  "builder.opt.show-completed": "Completate",
  "builder.opt.noinput": "Senza input",
  "builder.opt.nometa": "Senza metadati",
  "builder.opt.sort": "Ordina",
  "builder.opt.sort-default": "predefinito",
  "builder.opt.sort-priority": "priorit\xE0",
  "builder.opt.sort-due": "scadenza",
  "builder.opt.sort-created": "creazione",
  "builder.opt.sort-title": "titolo",
  "builder.opt.limit": "Limite",
  "builder.opt.more": "Mostra di pi\xF9"
};
var templates5 = {
  "show-more": (n) => `Mostra di pi\xF9 (${n})`,
  "builder.match-count": (n) => `${n} attivit\xE0 corrispond${n !== 1 ? "ono" : "e"}`,
  "task-checkbox": (done) => done ? "Riapri l'attivit\xE0" : "Segna l'attivit\xE0 come fatta",
  "parse-error": {
    "expected-name": "Nome previsto",
    "unterminated-quote": "Virgolette non chiuse",
    "unexpected-text": (pos) => `Testo imprevisto alla posizione ${pos}`,
    "expected-closing-paren": "Parentesi di chiusura prevista",
    "invalid-energy": (val) => `Livello di energia non valido: ${val} (deep, medium o low)`,
    "invalid-request-status": (val) => `Stato della richiesta non valido: ${val} (new, open, waiting, resolved o closed)`,
    "invalid-sector": (val) => `Settore non valido: ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `Termine sconosciuto alla posizione ${pos}`,
    "expected-date": (pos) => `Valore di data previsto alla posizione ${pos}`,
    "invalid-comparison": (field) => `Confronto non valido su ${field}: \xE8 accettato solo =`
  },
  "task-count": (open, done) => {
    let s = `${open} attivit\xE0`;
    if (done > 0) s += ` \xB7 ${done} completat${done !== 1 ? "e" : "a"}`;
    return s;
  },
  "render-error": (msg) => `Errore di rendering: ${msg}`,
  "filter-error": (msg) => `Errore di filtro: ${msg}`,
  "task-created": (title) => `Attivit\xE0 creata: ${title}`,
  "name-modal.existing": (names) => `Esistenti: ${names}`,
  "name-modal.exists": (name) => `"${name}" esiste gi\xE0`,
  "autocomplete.create": (name) => `+ Crea "${name}"`,
  "project-created": (name) => `Progetto creato: ${name}`,
  "label-created": (name) => `Etichetta creata: ${name}`,
  "task-queued": (title) => `Offline: "${title}" \xE8 in coda, verr\xE0 creata quando torna la connessione`,
  "outbox-flushed": (n) => `${n} modific${n !== 1 ? "he" : "a"} in coda inviat${n !== 1 ? "e" : "a"}`,
  "outbox-dropped": (title, msg) => `Modifica in coda scartata: ${title} (${msg})`,
  "queue.removed": (title) => `Rimossa dalla coda: ${title}`,
  "settings.queue-pending": (n) => `${n} modific${n !== 1 ? "he" : "a"} in coda in attesa di invio`,
  "create-failed": (msg) => `Creazione fallita: ${msg}`,
  "update-failed": (msg) => `Aggiornamento non riuscito: ${msg}`,
  "delete-confirm": (title) => `Eliminare "${title}"?`,
  "connect-failed": (msg) => `Connessione fallita: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: connessione fallita \u2014 ${msg}`,
  "load-error": (msg) => `Impossibile caricare le attivit\xE0: ${msg}`,
  "connected": (version) => `Connesso a OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `Connesso a ${url} come ${user} \xB7 OpenTodo ${version}` : `Connesso a ${url} come ${user}`,
  "credits.made-by": () => " di ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Segnala un bug",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "richiedi una nuova funzione",
    after: ""
  })
};

// src/i18n/nl.ts
var strings6 = {
  "loading": "Laden\u2026",
  "empty": "Geen taken komen overeen met dit filter.",
  "not-connected": "Niet verbonden: vul het serveradres en het API-token in bij de instellingen van de plugin.",
  "retry": "Opnieuw proberen",
  "open-settings": "Verbinden",
  "refresh": "Vernieuwen",
  "edit-task": "Taak bewerken\u2026",
  "view-on-server": "Bekijken op de server",
  "delete-task": "Taak verwijderen",
  "add-subtask": "Subtaak toevoegen\u2026",
  "due-today": "Vandaag",
  "due-tomorrow": "Morgen",
  "due-next-week": "Over een week",
  "clear-due": "Datum wissen",
  "badge.recurring": "Herhalend",
  "badge.habit": "Gewoonte",
  "badge.pending": "In wachtrij",
  "queue.remove": "Uit de wachtrij verwijderen",
  "priority": "Prioriteit",
  "task-deleted": "Taak verwijderd",
  "title-saved": "Titel bijgewerkt",
  "add-task": "Taak toevoegen\u2026",
  "settings.connected": "Verbonden",
  "settings.disconnect-btn": "Verbreken",
  "settings.server-url": "Serveradres",
  "settings.server-url-desc": "Uw OpenTodo-server (bijv. todo.example.com)",
  "settings.api-token": "API-token",
  "settings.api-token-desc": "Volledige-toegangstoken uit Instellingen \u2192 Integraties \u2192 API-tokens",
  "settings.connect": "Verbinding",
  "settings.connect-desc": "Verbinding testen en synchronisatie starten",
  "settings.connect-btn": "Verbinden",
  "settings.allow-edit": "Taken bewerken",
  "settings.allow-edit-desc": "Titel bewerken, selectievakje, contextmenu en subtaakknop in blokken. Uit: klikken op de taak opent die in OpenTodo.",
  "settings.inline-edit": "Inline bewerken",
  "settings.inline-edit-desc": "Een klik op de titel of de metadata bewerkt de titel ter plekke. Uit: de klik opent het venster voor het bewerken van de taak (of de taakpagina op de server als 'Taken bewerken' ook uit staat). Ctrl/Cmd+klik opent de taak altijd in OpenTodo.",
  "settings.allow-create": "Taken toevoegen",
  "settings.allow-create-desc": "Invoerveld boven aan de blokken (het commando 'Taak toevoegen' blijft beschikbaar).",
  "settings.show-meta": "Taakmetagegevens",
  "settings.show-meta-desc": "Regel met datum, prioriteit, project, labels en badges onder de titel.",
  "settings.ribbon-icon": "Lintpictogram",
  "settings.ribbon-icon-desc": "Toont een pictogram in de zijbalk dat de blokbouwer opent (Bouw een blok). Uitgeschakeld blijft de opdracht beschikbaar in het opdrachtenpalet.",
  "settings.poll-interval": "Vernieuwingsinterval (seconden)",
  "settings.poll-interval-desc": "Hoe vaak de server wordt bevraagd. 30 standaard, 10 minimum.",
  "settings.display-heading": "Weergave",
  "settings.queue-heading": "Wijzigingen in de wachtrij",
  "settings.queue-pending-desc": "Aangemaakt of gewijzigd terwijl de server onbereikbaar was. Ze worden verzonden bij de volgende geslaagde synchronisatie.",
  "settings.send-now": "Nu verzenden",
  "offline-create": "Offline - de wijziging kon niet worden opgeslagen. Maak opnieuw verbinding en probeer het opnieuw.",
  "change-queued": "Offline - de wijziging wordt bij de volgende synchronisatie verzonden.",
  "offline-cache": "Offline - taken uit de cache, wijzigingen worden verzonden zodra de verbinding terug is.",
  "load-error-offline": "Offline - de taken konden niet worden geladen.",
  "cancel": "Annuleren",
  "create": "Aanmaken",
  "subtask-of": 'Subtaak van "{title}"',
  "subtask-placeholder": "Titel\u2026 (@label p1 morgen toegestaan)",
  "subtask-project-ignored": "Een subtaak blijft in het project van de bovenliggende taak: {name} genegeerd",
  "command.refresh": "Vernieuwen",
  "command.insert-block": "Bouw een blok",
  "command.quick-add": "Taak toevoegen",
  "command.create-project": "Project aanmaken",
  "command.create-label": "Label aanmaken",
  "create-project.placeholder": "Projectnaam",
  "create-label.placeholder": "Labelnaam",
  "name-modal.hint": "Enter om aan te maken \xB7 Esc om te sluiten",
  "name-modal.quote": "Een naam mag geen aanhalingsteken bevatten",
  "quickadd.title": "Taak toevoegen",
  "quickadd.placeholder": "Titel\u2026 (#project @label p1 morgen toegestaan)",
  "quickadd.hint": "Enter om aan te maken \xB7 Esc om te sluiten. Zonder #project of datum gaat de taak naar de inbox.",
  "quickadd.inbox": "\u2192 inbox",
  "editor.title": "Titel",
  "editor.due": "Vervaldatum",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "Datum niet herkend \u2014 de vervaldatum blijft ongewijzigd",
  "editor.pick-date": "Kies een datum",
  "editor.project": "Project",
  "editor.no-project": "Zonder project",
  "editor.labels": "Labels",
  "editor.new-project": "+ Nieuw project\u2026",
  "editor.new-label": "+ Nieuw label\u2026",
  "editor.description": "Beschrijving",
  "editor.save": "Opslaan",
  "task-saved": "Taak bijgewerkt",
  "editor.description-too-long": "Beschrijving te lang: OpenTodo bewaart hooguit 64 KB.",
  "connect-read-token": "Dit API-token is alleen-lezen: synchroniseren vereist een token met volledige toegang (Instellingen \u2192 Integraties \u2192 API-tokens).",
  "command.not-configured": "OpenTodo: niet verbonden \u2014 plug-in instellingen",
  "builder.title": "Bouw een blok",
  "builder.filter": "Filter",
  "builder.add-condition": "+ Voorwaarde toevoegen",
  "builder.options": "Blokopties",
  "builder.code-preview": "Codevoorbeeld",
  "builder.task-preview": "Overeenkomende taken",
  "builder.copy": "Code kopi\xEBren",
  "builder.copied": "Code gekopieerd naar klembord",
  "builder.no-match": "Geen overeenkomende taken",
  "builder.cancel": "Annuleren",
  "builder.insert": "Invoegen",
  "builder.and": "EN",
  "builder.or": "OF",
  "builder.type.due": "Vervaldatum",
  "builder.type.deadline": "Deadline",
  "builder.type.created": "Gemaakt op",
  "builder.type.project": "Project",
  "builder.type.noproject": "Zonder project",
  "builder.type.nolabels": "Zonder labels",
  "builder.type.label": "Label",
  "builder.type.priority": "Prioriteit",
  "builder.type.keyword": "Trefwoord",
  "builder.type.search": "Zoeken",
  "builder.type.energy": "Energie",
  "builder.type.section": "Sectie",
  "builder.search-placeholder": "tekst om te zoeken\u2026",
  "builder.section-placeholder": "sectienaam\u2026",
  "builder.opt.subtasks": "Subtaken",
  "builder.opt.sections": "Secties",
  "builder.opt.show-completed": "Voltooid",
  "builder.opt.noinput": "Zonder invoer",
  "builder.opt.nometa": "Zonder metagegevens",
  "builder.opt.sort": "Sorteren",
  "builder.opt.sort-default": "standaard",
  "builder.opt.sort-priority": "prioriteit",
  "builder.opt.sort-due": "vervaldatum",
  "builder.opt.sort-created": "gemaakt",
  "builder.opt.sort-title": "titel",
  "builder.opt.limit": "Limiet",
  "builder.opt.more": "Meer tonen"
};
var templates6 = {
  "show-more": (n) => `Meer tonen (${n})`,
  "builder.match-count": (n) => `${n} overeenkomende ta${n !== 1 ? "ken" : "k"}`,
  "task-checkbox": (done) => done ? "Taak heropenen" : "Taak als afgerond markeren",
  "parse-error": {
    "expected-name": "Naam verwacht",
    "unterminated-quote": "Aangehaalden naam niet afgesloten",
    "unexpected-text": (pos) => `Onverwachte tekst op positie ${pos}`,
    "expected-closing-paren": "Sluitend haakje verwacht",
    "invalid-energy": (val) => `Ongeldig energieniveau: ${val} (deep, medium of low)`,
    "invalid-request-status": (val) => `Ongeldige aanvraagstatus: ${val} (new, open, waiting, resolved of closed)`,
    "invalid-sector": (val) => `Ongeldige sector: ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `Onbekende term op positie ${pos}`,
    "expected-date": (pos) => `Datumwaarde verwacht op positie ${pos}`,
    "invalid-comparison": (field) => `Ongeldige vergelijking op ${field}: alleen = is toegestaan`
  },
  "task-count": (open, done) => {
    let s = `${open} ta${open !== 1 ? "ken" : "ak"}`;
    if (done > 0) s += ` \xB7 ${done} voltooid`;
    return s;
  },
  "render-error": (msg) => `Weergavefout: ${msg}`,
  "filter-error": (msg) => `Filterfout: ${msg}`,
  "task-created": (title) => `Taak aangemaakt: ${title}`,
  "name-modal.existing": (names) => `Bestaand: ${names}`,
  "name-modal.exists": (name) => `"${name}" bestaat al`,
  "autocomplete.create": (name) => `+ "${name}" aanmaken`,
  "project-created": (name) => `Project aangemaakt: ${name}`,
  "label-created": (name) => `Label aangemaakt: ${name}`,
  "task-queued": (title) => `Offline: "${title}" staat in de wachtrij en wordt aangemaakt zodra de verbinding terug is`,
  "outbox-flushed": (n) => `${n} wijziging${n !== 1 ? "en" : ""} uit de wachtrij verzonden`,
  "outbox-dropped": (title, msg) => `Wijziging uit de wachtrij verwijderd: ${title} (${msg})`,
  "queue.removed": (title) => `Uit de wachtrij verwijderd: ${title}`,
  "settings.queue-pending": (n) => `${n} wijziging${n !== 1 ? "en" : ""} in de wachtrij om te verzenden`,
  "create-failed": (msg) => `Aanmaken mislukt: ${msg}`,
  "update-failed": (msg) => `Bijwerken mislukt: ${msg}`,
  "delete-confirm": (title) => `"${title}" verwijderen?`,
  "connect-failed": (msg) => `Verbinding mislukt: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: verbinding mislukt \u2014 ${msg}`,
  "load-error": (msg) => `Kon taken niet laden: ${msg}`,
  "connected": (version) => `Verbonden met OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `Verbonden met ${url} als ${user} \xB7 OpenTodo ${version}` : `Verbonden met ${url} als ${user}`,
  "credits.made-by": () => " door ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Meld een bug",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "vraag een nieuwe functie aan",
    after: ""
  })
};

// src/i18n/pl.ts
var strings7 = {
  "loading": "\u0141adowanie\u2026",
  "empty": "\u017Badne zadanie nie pasuje do tego filtra.",
  "not-connected": "Brak po\u0142\u0105czenia: podaj adres serwera i token API w ustawieniach wtyczki.",
  "retry": "Spr\xF3buj ponownie",
  "open-settings": "Po\u0142\u0105cz",
  "refresh": "Od\u015Bwie\u017C",
  "edit-task": "Edytuj zadanie\u2026",
  "view-on-server": "Zobacz na serwerze",
  "delete-task": "Usu\u0144 zadanie",
  "add-subtask": "Dodaj podzadanie\u2026",
  "due-today": "Na dzi\u015B",
  "due-tomorrow": "Na jutro",
  "due-next-week": "Za tydzie\u0144",
  "clear-due": "Usu\u0144 dat\u0119",
  "badge.recurring": "Cykliczne",
  "badge.habit": "Nawyk",
  "badge.pending": "W kolejce",
  "queue.remove": "Usu\u0144 z kolejki",
  "priority": "Priorytet",
  "task-deleted": "Zadanie usuni\u0119te",
  "title-saved": "Tytu\u0142 zaktualizowany",
  "add-task": "Dodaj zadanie\u2026",
  "settings.connected": "Po\u0142\u0105czono",
  "settings.disconnect-btn": "Roz\u0142\u0105cz",
  "settings.server-url": "Adres serwera",
  "settings.server-url-desc": "Tw\xF3j serwer OpenTodo (np. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token pe\u0142nego dost\u0119pu z Ustawienia \u2192 Integracje \u2192 Tokeny API",
  "settings.connect": "Po\u0142\u0105czenie",
  "settings.connect-desc": "Przetestuj po\u0142\u0105czenie i rozpocznij synchronizacj\u0119",
  "settings.connect-btn": "Po\u0142\u0105cz",
  "settings.allow-edit": "Edytuj zadania",
  "settings.allow-edit-desc": "Edycja tytu\u0142u, pole wyboru, menu kontekstowe i przycisk podzadania w blokach. Wy\u0142\u0105czone: klikni\u0119cie zadania otwiera je w OpenTodo.",
  "settings.inline-edit": "Edycja w miejscu",
  "settings.inline-edit-desc": "Klikni\u0119cie tytu\u0142u lub metadanych edytuje tytu\u0142 na miejscu. Wy\u0142\u0105czone: klikni\u0119cie otwiera okno edycji zadania (lub stron\u0119 zadania na serwerze, je\u015Bli \u201EEdytuj zadania\u201D te\u017C jest wy\u0142\u0105czone). Ctrl/Cmd+klik zawsze otwiera zadanie w OpenTodo.",
  "settings.allow-create": "Dodawaj zadania",
  "settings.allow-create-desc": "Pole wpisywania na g\xF3rze blok\xF3w (polecenie \u201EDodaj zadanie\u201D pozostaje dost\u0119pne).",
  "settings.show-meta": "Metadane zada\u0144",
  "settings.show-meta-desc": "Wiersz z dat\u0105, priorytetem, projektem, etykietami i plakietkami pod tytu\u0142em.",
  "settings.ribbon-icon": "Ikona na wst\u0105\u017Cce",
  "settings.ribbon-icon-desc": "Pokazuje ikon\u0119 na wst\u0105\u017Cce, kt\xF3ra otwiera kreator bloku (Utw\xF3rz blok). Wy\u0142\u0105czona: polecenie nadal jest dost\u0119pne w palecie polece\u0144.",
  "settings.poll-interval": "Interwa\u0142 od\u015Bwie\u017Cania (sekundy)",
  "settings.poll-interval-desc": "Jak cz\u0119sto odpytywany jest serwer. Domy\u015Blnie 30, minimum 10.",
  "settings.display-heading": "Wy\u015Bwietlanie",
  "settings.queue-heading": "Zmiany w kolejce",
  "settings.queue-pending-desc": "Utworzone lub zmienione, gdy serwer by\u0142 nieosi\u0105galny. Zostan\u0105 wys\u0142ane przy nast\u0119pnej udanej synchronizacji.",
  "settings.send-now": "Wy\u015Blij teraz",
  "offline-create": "Offline - nie uda\u0142o si\u0119 zapisa\u0107 zmiany. Po\u0142\u0105cz si\u0119 ponownie i spr\xF3buj jeszcze raz.",
  "change-queued": "Offline - zmiana zostanie wys\u0142ana przy nast\u0119pnej synchronizacji.",
  "offline-cache": "Offline - zadania z pami\u0119ci podr\u0119cznej, zmiany zostan\u0105 wys\u0142ane po ponownym po\u0142\u0105czeniu.",
  "load-error-offline": "Offline - nie uda\u0142o si\u0119 wczyta\u0107 zada\u0144.",
  "cancel": "Anuluj",
  "create": "Utw\xF3rz",
  "subtask-of": 'Podzadanie dla "{title}"',
  "subtask-placeholder": "Tytu\u0142\u2026 (@etykieta p1 jutro dozwolone)",
  "subtask-project-ignored": "Podzadanie zostaje w projekcie zadania nadrz\u0119dnego: {name} zignorowano",
  "command.refresh": "Od\u015Bwie\u017C",
  "command.insert-block": "Utw\xF3rz blok",
  "command.quick-add": "Dodaj zadanie",
  "command.create-project": "Utw\xF3rz projekt",
  "command.create-label": "Utw\xF3rz etykiet\u0119",
  "create-project.placeholder": "Nazwa projektu",
  "create-label.placeholder": "Nazwa etykiety",
  "name-modal.hint": "Enter, aby utworzy\u0107 \xB7 Esc, aby zamkn\u0105\u0107",
  "name-modal.quote": "Nazwa nie mo\u017Ce zawiera\u0107 cudzys\u0142owu",
  "quickadd.title": "Dodaj zadanie",
  "quickadd.placeholder": "Tytu\u0142\u2026 (#projekt @etykieta p1 jutro dopuszczalne)",
  "quickadd.hint": "Enter, aby utworzy\u0107 \xB7 Esc, aby zamkn\u0105\u0107. Bez #projektu i daty zadanie trafi do skrzynki odbiorczej.",
  "quickadd.inbox": "\u2192 skrzynka odbiorcza",
  "editor.title": "Tytu\u0142",
  "editor.due": "Termin",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "Nie rozpoznano daty \u2014 termin pozostanie bez zmian",
  "editor.pick-date": "Wybierz dat\u0119",
  "editor.project": "Projekt",
  "editor.no-project": "Bez projektu",
  "editor.labels": "Etykiety",
  "editor.new-project": "+ Nowy projekt\u2026",
  "editor.new-label": "+ Nowa etykieta\u2026",
  "editor.description": "Opis",
  "editor.save": "Zapisz",
  "task-saved": "Zadanie zaktualizowane",
  "editor.description-too-long": "Opis za d\u0142ugi: OpenTodo przechowuje najwy\u017Cej 64 KB.",
  "connect-read-token": "Ten token API jest tylko do odczytu: synchronizacja wymaga tokena pe\u0142nego dost\u0119pu (Ustawienia \u2192 Integracje \u2192 Tokeny API).",
  "command.not-configured": "OpenTodo: nie po\u0142\u0105czono \u2014 ustawienia wtyczki",
  "builder.title": "Utw\xF3rz blok",
  "builder.filter": "Filtr",
  "builder.add-condition": "+ Dodaj warunek",
  "builder.options": "Opcje bloku",
  "builder.code-preview": "Podgl\u0105d kodu",
  "builder.task-preview": "Pasuj\u0105ce zadania",
  "builder.copy": "Kopiuj kod",
  "builder.copied": "Kod skopiowany do schowka",
  "builder.no-match": "Brak pasuj\u0105cych zada\u0144",
  "builder.cancel": "Anuluj",
  "builder.insert": "Wstaw",
  "builder.and": "I",
  "builder.or": "LUB",
  "builder.type.due": "Termin",
  "builder.type.deadline": "Ostateczny termin",
  "builder.type.created": "Utworzone",
  "builder.type.project": "Projekt",
  "builder.type.noproject": "Bez projektu",
  "builder.type.nolabels": "Bez etykiet",
  "builder.type.label": "Etykieta",
  "builder.type.priority": "Priorytet",
  "builder.type.keyword": "S\u0142owo kluczowe",
  "builder.type.search": "Szukaj",
  "builder.type.energy": "Energia",
  "builder.type.section": "Sekcja",
  "builder.search-placeholder": "szukany tekst\u2026",
  "builder.section-placeholder": "nazwa sekcji\u2026",
  "builder.opt.subtasks": "Podzadania",
  "builder.opt.sections": "Sekcje",
  "builder.opt.show-completed": "Uko\u0144czone",
  "builder.opt.noinput": "Bez pola wpisywania",
  "builder.opt.nometa": "Bez metadanych",
  "builder.opt.sort": "Sortuj",
  "builder.opt.sort-default": "domy\u015Blnie",
  "builder.opt.sort-priority": "priorytet",
  "builder.opt.sort-due": "termin",
  "builder.opt.sort-created": "utworzenie",
  "builder.opt.sort-title": "tytu\u0142",
  "builder.opt.limit": "Limit",
  "builder.opt.more": "Poka\u017C wi\u0119cej"
};
var templates7 = {
  "show-more": (n) => `Poka\u017C wi\u0119cej (${n})`,
  "builder.match-count": (n) => `${n} pasuj\u0105${n !== 1 ? "cych zada\u0144" : "ce zadanie"}`,
  "task-checkbox": (done) => done ? "Otw\xF3rz ponownie zadanie" : "Oznacz zadanie jako wykonane",
  "parse-error": {
    "expected-name": "Oczekiwano nazwy",
    "unterminated-quote": "Niedomkni\u0119ty cudzys\u0142\xF3w",
    "unexpected-text": (pos) => `Nieoczekiwany tekst na pozycji ${pos}`,
    "expected-closing-paren": "Oczekiwano zamykaj\u0105cego nawiasu",
    "invalid-energy": (val) => `Nieprawid\u0142owy poziom energii: ${val} (deep, medium lub low)`,
    "invalid-request-status": (val) => `Nieprawid\u0142owy status zg\u0142oszenia: ${val} (new, open, waiting, resolved lub closed)`,
    "invalid-sector": (val) => `Nieprawid\u0142owy sektor: ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `Nieznany termin na pozycji ${pos}`,
    "expected-date": (pos) => `Oczekiwano warto\u015Bci daty na pozycji ${pos}`,
    "invalid-comparison": (field) => `Nieprawid\u0142owe por\xF3wnanie pola ${field}: dozwolone jest tylko =`
  },
  "task-count": (open, done) => {
    let s = `${open} zadani${open === 1 ? "e" : "a"}`;
    if (done > 0) s += ` \xB7 ${done} uko\u0144czon${done === 1 ? "e" : "ych"}`;
    return s;
  },
  "render-error": (msg) => `B\u0142\u0105d renderowania: ${msg}`,
  "filter-error": (msg) => `B\u0142\u0105d filtra: ${msg}`,
  "task-created": (title) => `Zadanie utworzone: ${title}`,
  "name-modal.existing": (names) => `Istniej\u0105ce: ${names}`,
  "name-modal.exists": (name) => `\u201E${name}\u201D ju\u017C istnieje`,
  "autocomplete.create": (name) => `+ Utw\xF3rz \u201E${name}\u201D`,
  "project-created": (name) => `Projekt utworzony: ${name}`,
  "label-created": (name) => `Etykieta utworzona: ${name}`,
  "task-queued": (title) => `Offline: \u201E${title}\u201D czeka w kolejce i zostanie utworzone po powrocie po\u0142\u0105czenia`,
  "outbox-flushed": (n) => `Wys\u0142ano z kolejki: ${n}`,
  "outbox-dropped": (title, msg) => `Odrzucono zmian\u0119 z kolejki: ${title} (${msg})`,
  "queue.removed": (title) => `Usuni\u0119to z kolejki: ${title}`,
  "settings.queue-pending": (n) => `Oczekuje na wys\u0142anie: ${n}`,
  "create-failed": (msg) => `Tworzenie nie powiod\u0142o si\u0119: ${msg}`,
  "update-failed": (msg) => `Aktualizacja nie powiod\u0142a si\u0119: ${msg}`,
  "delete-confirm": (title) => `Usun\u0105\u0107 "${title}"?`,
  "connect-failed": (msg) => `Po\u0142\u0105czenie nie powiod\u0142o si\u0119: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: po\u0142\u0105czenie nie powiod\u0142o si\u0119 \u2014 ${msg}`,
  "load-error": (msg) => `Nie uda\u0142o si\u0119 za\u0142adowa\u0107 zada\u0144: ${msg}`,
  "connected": (version) => `Po\u0142\u0105czono z OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `Po\u0142\u0105czono z ${url} jako ${user} \xB7 OpenTodo ${version}` : `Po\u0142\u0105czono z ${url} jako ${user}`,
  "credits.made-by": () => " autorstwa ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Zg\u0142o\u015B b\u0142\u0105d",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "zasugeruj now\u0105 funkcj\u0119",
    after: ""
  })
};

// src/i18n/pt.ts
var strings8 = {
  "loading": "Carregando\u2026",
  "empty": "Nenhuma tarefa corresponde a este filtro.",
  "not-connected": "Sem liga\xE7\xE3o: indique o endere\xE7o do servidor e o token de API nas defini\xE7\xF5es do plugin.",
  "retry": "Tentar novamente",
  "open-settings": "Conectar",
  "refresh": "Atualizar",
  "edit-task": "Editar tarefa\u2026",
  "view-on-server": "Ver no servidor",
  "delete-task": "Excluir tarefa",
  "add-subtask": "Adicionar subtarefa\u2026",
  "due-today": "Para hoje",
  "due-tomorrow": "Para amanh\xE3",
  "due-next-week": "Em uma semana",
  "clear-due": "Remover data",
  "badge.recurring": "Recorrente",
  "badge.habit": "H\xE1bito",
  "badge.pending": "Na fila",
  "queue.remove": "Remover da fila",
  "priority": "Prioridade",
  "task-deleted": "Tarefa exclu\xEDda",
  "title-saved": "T\xEDtulo atualizado",
  "add-task": "Adicionar tarefa\u2026",
  "settings.connected": "Conectado",
  "settings.disconnect-btn": "Desconectar",
  "settings.server-url": "Endere\xE7o do servidor",
  "settings.server-url-desc": "Seu servidor OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acesso completo em Configura\xE7\xF5es \u2192 Integra\xE7\xF5es \u2192 Tokens API",
  "settings.connect": "Conex\xE3o",
  "settings.connect-desc": "Testar a conex\xE3o e iniciar a sincroniza\xE7\xE3o",
  "settings.connect-btn": "Conectar",
  "settings.allow-edit": "Editar tarefas",
  "settings.allow-edit-desc": "Edi\xE7\xE3o do t\xEDtulo, caixa de sele\xE7\xE3o, menu de contexto e bot\xE3o de subtarefa nos blocos. Desativado: clicar na tarefa abre-a no OpenTodo.",
  "settings.inline-edit": "Edi\xE7\xE3o em linha",
  "settings.inline-edit-desc": "Clicar no t\xEDtulo ou nos metadados edita o t\xEDtulo no local. Desativado: o clique abre a janela de edi\xE7\xE3o da tarefa (ou a p\xE1gina da tarefa no servidor se \xABEditar tarefas\xBB tamb\xE9m estiver desativado). Ctrl/Cmd+clique abre sempre a tarefa no OpenTodo.",
  "settings.allow-create": "Adicionar tarefas",
  "settings.allow-create-desc": "Campo de entrada no topo dos blocos (o comando \xABAdicionar uma tarefa\xBB continua dispon\xEDvel).",
  "settings.show-meta": "Metadados das tarefas",
  "settings.show-meta-desc": "Linha com data, prioridade, projeto, etiquetas e emblemas abaixo do t\xEDtulo.",
  "settings.ribbon-icon": "\xCDcone da barra lateral",
  "settings.ribbon-icon-desc": "Mostra um \xEDcone na barra lateral que abre o construtor de blocos (Criar um bloco). Desativado, o comando continua dispon\xEDvel na paleta de comandos.",
  "settings.poll-interval": "Intervalo de atualiza\xE7\xE3o (segundos)",
  "settings.poll-interval-desc": "Frequ\xEAncia de consulta ao servidor. 30 por padr\xE3o, 10 m\xEDnimo.",
  "settings.display-heading": "Exibi\xE7\xE3o",
  "settings.queue-heading": "Altera\xE7\xF5es na fila",
  "settings.queue-pending-desc": "Criadas ou editadas enquanto o servidor estava inacess\xEDvel. Ser\xE3o enviadas na pr\xF3xima sincroniza\xE7\xE3o bem-sucedida.",
  "settings.send-now": "Enviar agora",
  "offline-create": "Sem conex\xE3o - n\xE3o foi poss\xEDvel guardar a altera\xE7\xE3o. Reconecte e tente novamente.",
  "change-queued": "Sem conex\xE3o - a altera\xE7\xE3o ser\xE1 enviada na pr\xF3xima sincroniza\xE7\xE3o.",
  "offline-cache": "Sem conex\xE3o - tarefas em cache, as altera\xE7\xF5es ser\xE3o enviadas ao reconectar.",
  "load-error-offline": "Sem conex\xE3o - n\xE3o foi poss\xEDvel carregar as tarefas.",
  "cancel": "Cancelar",
  "create": "Criar",
  "subtask-of": 'Subtarefa de "{title}"',
  "subtask-placeholder": "T\xEDtulo\u2026 (@etiqueta p1 amanh\xE3 aceites)",
  "subtask-project-ignored": "Uma subtarefa fica no projeto da tarefa principal: {name} ignorado",
  "command.refresh": "Atualizar",
  "command.insert-block": "Criar um bloco",
  "command.quick-add": "Adicionar uma tarefa",
  "command.create-project": "Criar um projeto",
  "command.create-label": "Criar uma etiqueta",
  "create-project.placeholder": "Nome do projeto",
  "create-label.placeholder": "Nome da etiqueta",
  "name-modal.hint": "Enter para criar \xB7 Esc para fechar",
  "name-modal.quote": "Um nome n\xE3o pode conter aspas",
  "quickadd.title": "Adicionar uma tarefa",
  "quickadd.placeholder": "T\xEDtulo\u2026 (#projeto @etiqueta p1 amanh\xE3 aceites)",
  "quickadd.hint": "Enter para criar \xB7 Esc para fechar. Sem #projeto nem data, a tarefa vai para a caixa de entrada.",
  "quickadd.inbox": "\u2192 caixa de entrada",
  "editor.title": "T\xEDtulo",
  "editor.due": "Data de vencimento",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "Data n\xE3o reconhecida \u2014 a data de vencimento n\xE3o ser\xE1 alterada",
  "editor.pick-date": "Escolher uma data",
  "editor.project": "Projeto",
  "editor.no-project": "Sem projeto",
  "editor.labels": "Etiquetas",
  "editor.new-project": "+ Novo projeto\u2026",
  "editor.new-label": "+ Nova etiqueta\u2026",
  "editor.description": "Descri\xE7\xE3o",
  "editor.save": "Salvar",
  "task-saved": "Tarefa atualizada",
  "editor.description-too-long": "A descri\xE7\xE3o \xE9 longa demais: o OpenTodo guarda no m\xE1ximo 64 KB.",
  "connect-read-token": "Este token API \xE9 somente leitura: a sincroniza\xE7\xE3o precisa de um token de acesso completo (Configura\xE7\xF5es \u2192 Integra\xE7\xF5es \u2192 Tokens API).",
  "command.not-configured": "OpenTodo: n\xE3o conectado \u2014 configura\xE7\xF5es do plugin",
  "builder.title": "Criar um bloco",
  "builder.filter": "Filtro",
  "builder.add-condition": "+ Adicionar uma condi\xE7\xE3o",
  "builder.options": "Op\xE7\xF5es do bloco",
  "builder.code-preview": "Pr\xE9-visualiza\xE7\xE3o do c\xF3digo",
  "builder.task-preview": "Tarefas correspondentes",
  "builder.copy": "Copiar o c\xF3digo",
  "builder.copied": "C\xF3digo copiado para a \xE1rea de transfer\xEAncia",
  "builder.no-match": "Nenhuma tarefa corresponde",
  "builder.cancel": "Cancelar",
  "builder.insert": "Inserir",
  "builder.and": "E",
  "builder.or": "OU",
  "builder.type.due": "Prazo",
  "builder.type.deadline": "Data limite",
  "builder.type.created": "Criada em",
  "builder.type.project": "Projeto",
  "builder.type.noproject": "Sem projeto",
  "builder.type.nolabels": "Sem etiquetas",
  "builder.type.label": "Etiqueta",
  "builder.type.priority": "Prioridade",
  "builder.type.keyword": "Palavra-chave",
  "builder.type.search": "Pesquisa",
  "builder.type.energy": "Energia",
  "builder.type.section": "Sec\xE7\xE3o",
  "builder.search-placeholder": "texto a pesquisar\u2026",
  "builder.section-placeholder": "nome da sec\xE7\xE3o\u2026",
  "builder.opt.subtasks": "Subtarefas",
  "builder.opt.sections": "Sec\xE7\xF5es",
  "builder.opt.show-completed": "Conclu\xEDdas",
  "builder.opt.noinput": "Sem campo",
  "builder.opt.nometa": "Sem metadados",
  "builder.opt.sort": "Ordenar",
  "builder.opt.sort-default": "padr\xE3o",
  "builder.opt.sort-priority": "prioridade",
  "builder.opt.sort-due": "prazo",
  "builder.opt.sort-created": "cria\xE7\xE3o",
  "builder.opt.sort-title": "t\xEDtulo",
  "builder.opt.limit": "Limite",
  "builder.opt.more": "Ver mais"
};
var templates8 = {
  "show-more": (n) => `Ver mais (${n})`,
  "builder.match-count": (n) => `${n} tarefa${n !== 1 ? "s" : ""} correspondente${n !== 1 ? "s" : ""}`,
  "task-checkbox": (done) => done ? "Reabrir a tarefa" : "Marcar a tarefa como conclu\xEDda",
  "parse-error": {
    "expected-name": "Nome esperado",
    "unterminated-quote": "Aspas n\xE3o fechadas",
    "unexpected-text": (pos) => `Texto inesperado na posi\xE7\xE3o ${pos}`,
    "expected-closing-paren": "Par\xEAntese de fecho esperado",
    "invalid-energy": (val) => `N\xEDvel de energia inv\xE1lido: ${val} (deep, medium ou low)`,
    "invalid-request-status": (val) => `Status do pedido inv\xE1lido: ${val} (new, open, waiting, resolved ou closed)`,
    "invalid-sector": (val) => `Setor inv\xE1lido: ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `Termo desconhecido na posi\xE7\xE3o ${pos}`,
    "expected-date": (pos) => `Valor de data esperado na posi\xE7\xE3o ${pos}`,
    "invalid-comparison": (field) => `Compara\xE7\xE3o inv\xE1lida em ${field}: apenas = \xE9 aceite`
  },
  "task-count": (open, done) => {
    let s = `${open} tarefa${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} conclu\xEDda${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Erro de renderiza\xE7\xE3o: ${msg}`,
  "filter-error": (msg) => `Erro de filtro: ${msg}`,
  "task-created": (title) => `Tarefa criada: ${title}`,
  "name-modal.existing": (names) => `Existentes: ${names}`,
  "name-modal.exists": (name) => `"${name}" j\xE1 existe`,
  "autocomplete.create": (name) => `+ Criar "${name}"`,
  "project-created": (name) => `Projeto criado: ${name}`,
  "label-created": (name) => `Etiqueta criada: ${name}`,
  "task-queued": (title) => `Offline: "${title}" est\xE1 na fila, ser\xE1 criada quando a conex\xE3o voltar`,
  "outbox-flushed": (n) => `${n} altera\xE7${n !== 1 ? "\xF5es" : "\xE3o"} da fila enviada${n !== 1 ? "s" : ""}`,
  "outbox-dropped": (title, msg) => `Altera\xE7\xE3o da fila descartada: ${title} (${msg})`,
  "queue.removed": (title) => `Removida da fila: ${title}`,
  "settings.queue-pending": (n) => `${n} altera\xE7${n !== 1 ? "\xF5es" : "\xE3o"} na fila para enviar`,
  "create-failed": (msg) => `Falha ao criar: ${msg}`,
  "update-failed": (msg) => `Falha ao atualizar: ${msg}`,
  "delete-confirm": (title) => `Excluir "${title}"?`,
  "connect-failed": (msg) => `Falha na conex\xE3o: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: falha na conex\xE3o \u2014 ${msg}`,
  "load-error": (msg) => `N\xE3o foi poss\xEDvel carregar as tarefas: ${msg}`,
  "connected": (version) => `Conectado ao OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `Conectado a ${url} como ${user} \xB7 OpenTodo ${version}` : `Conectado a ${url} como ${user}`,
  "credits.made-by": () => " por ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Relatar um erro",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "solicitar uma nova fun\xE7\xE3o",
    after: ""
  })
};

// src/i18n/tr.ts
var strings9 = {
  "loading": "Y\xFCkleniyor\u2026",
  "empty": "Bu filtreyle e\u015Fle\u015Fen g\xF6rev yok.",
  "not-connected": "Ba\u011Fl\u0131 de\u011Fil: sunucu adresini ve API jetonunu eklenti ayarlar\u0131na girin.",
  "retry": "Tekrar dene",
  "open-settings": "Ba\u011Flan",
  "refresh": "Yenile",
  "edit-task": "G\xF6revi d\xFCzenle\u2026",
  "view-on-server": "Sunucuda g\xF6r\xFCnt\xFCle",
  "delete-task": "G\xF6revi sil",
  "add-subtask": "Alt g\xF6rev ekle\u2026",
  "due-today": "Bug\xFCne",
  "due-tomorrow": "Yar\u0131na",
  "due-next-week": "Bir hafta sonra",
  "clear-due": "Tarihi kald\u0131r",
  "badge.recurring": "Yinelenen",
  "badge.habit": "Al\u0131\u015Fkanl\u0131k",
  "badge.pending": "Kuyrukta",
  "queue.remove": "Kuyruktan kald\u0131r",
  "priority": "\xD6ncelik",
  "task-deleted": "G\xF6rev silindi",
  "title-saved": "Ba\u015Fl\u0131k g\xFCncellendi",
  "add-task": "G\xF6rev ekle\u2026",
  "settings.connected": "Ba\u011Fland\u0131",
  "settings.disconnect-btn": "Ba\u011Flant\u0131y\u0131 kes",
  "settings.server-url": "Sunucu adresi",
  "settings.server-url-desc": "OpenTodo sunucunuz (\xF6r. todo.example.com)",
  "settings.api-token": "API anahtar\u0131",
  "settings.api-token-desc": "Ayarlar \u2192 Entegrasyonlar \u2192 API anahtarlar\u0131'ndan tam eri\u015Fim anahtar\u0131",
  "settings.connect": "Ba\u011Flant\u0131",
  "settings.connect-desc": "Ba\u011Flant\u0131y\u0131 test et ve senkronizasyonu ba\u015Flat",
  "settings.connect-btn": "Ba\u011Flan",
  "settings.allow-edit": "G\xF6revleri d\xFCzenle",
  "settings.allow-edit-desc": "Bloklarda ba\u015Fl\u0131k d\xFCzenleme, onay kutusu, ba\u011Flam men\xFCs\xFC ve alt g\xF6rev d\xFC\u011Fmesi. Kapal\u0131yken g\xF6reve t\u0131klamak onu OpenTodo'da a\xE7ar.",
  "settings.inline-edit": "Sat\u0131r i\xE7i d\xFCzenleme",
  "settings.inline-edit-desc": "Ba\u015Fl\u0131\u011Fa veya \xFCst verilere t\u0131klamak ba\u015Fl\u0131\u011F\u0131 yerinde d\xFCzenler. Kapal\u0131yken: t\u0131klama g\xF6rev d\xFCzenleme penceresini a\xE7ar (\u201EG\xF6revleri d\xFCzenle\u201D de kapal\u0131ysa sunucudaki g\xF6rev sayfas\u0131n\u0131). Ctrl/Cmd+t\u0131klama g\xF6revi her zaman OpenTodo'da a\xE7ar.",
  "settings.allow-create": "G\xF6rev ekle",
  "settings.allow-create-desc": "Bloklar\u0131n \xFCst\xFCndeki giri\u015F alan\u0131 (\xABG\xF6rev ekle\xBB komutu kullan\u0131labilir kal\u0131r).",
  "settings.show-meta": "G\xF6rev \xFCst verileri",
  "settings.show-meta-desc": "Ba\u015Fl\u0131\u011F\u0131n alt\u0131nda tarih, \xF6ncelik, proje, etiketler ve rozetler sat\u0131r\u0131.",
  "settings.ribbon-icon": "Kenar \xE7ubu\u011Fu simgesi",
  "settings.ribbon-icon-desc": "Blok olu\u015Fturucuyu a\xE7an bir simgeyi kenar \xE7ubu\u011Funda g\xF6sterir (Blok olu\u015Ftur). Kapal\u0131yken komut, komut paletinde kullan\u0131labilir kal\u0131r.",
  "settings.poll-interval": "Yenileme aral\u0131\u011F\u0131 (saniye)",
  "settings.poll-interval-desc": "Sunucunun ne s\u0131kl\u0131kla sorgulanaca\u011F\u0131. Varsay\u0131lan 30, en az 10.",
  "settings.display-heading": "G\xF6r\xFCn\xFCm",
  "settings.queue-heading": "Kuyruktaki de\u011Fi\u015Fiklikler",
  "settings.queue-pending-desc": "Sunucuya ula\u015F\u0131lamad\u0131\u011F\u0131 s\u0131rada olu\u015Fturuldu veya d\xFCzenlendi. Bir sonraki ba\u015Far\u0131l\u0131 e\u015Fitlemede g\xF6nderilir.",
  "settings.send-now": "\u015Eimdi g\xF6nder",
  "offline-create": "\xC7evrimd\u0131\u015F\u0131 - de\u011Fi\u015Fiklik kaydedilemedi. Yeniden ba\u011Flan\u0131n ve tekrar deneyin.",
  "change-queued": "\xC7evrimd\u0131\u015F\u0131 - de\u011Fi\u015Fiklik bir sonraki e\u015Fitlemede g\xF6nderilecek.",
  "offline-cache": "\xC7evrimd\u0131\u015F\u0131 - \xF6nbellekteki g\xF6revler, de\u011Fi\u015Fiklikler yeniden ba\u011Flan\u0131nca g\xF6nderilecek.",
  "load-error-offline": "\xC7evrimd\u0131\u015F\u0131 - g\xF6revler y\xFCklenemedi.",
  "cancel": "\u0130ptal",
  "create": "Olu\u015Ftur",
  "subtask-of": '"{title}" alt g\xF6revi',
  "subtask-placeholder": "Ba\u015Fl\u0131k\u2026 (@etiket p1 yar\u0131n kabul edilir)",
  "subtask-project-ignored": "Alt g\xF6rev, \xFCst g\xF6revinin projesinde kal\u0131r: {name} yok say\u0131ld\u0131",
  "command.refresh": "Yenile",
  "command.insert-block": "Blok olu\u015Ftur",
  "command.quick-add": "G\xF6rev ekle",
  "command.create-project": "Proje olu\u015Ftur",
  "command.create-label": "Etiket olu\u015Ftur",
  "create-project.placeholder": "Proje ad\u0131",
  "create-label.placeholder": "Etiket ad\u0131",
  "name-modal.hint": "Olu\u015Fturmak i\xE7in Enter \xB7 kapatmak i\xE7in Esc",
  "name-modal.quote": "Bir ad \xE7ift t\u0131rnak i\xE7eremez",
  "quickadd.title": "G\xF6rev ekle",
  "quickadd.placeholder": "Ba\u015Fl\u0131k\u2026 (#proje @etiket p1 yar\u0131n kabul edilir)",
  "quickadd.hint": "Olu\u015Fturmak i\xE7in Enter \xB7 kapatmak i\xE7in Esc. #Proje veya tarih yoksa g\xF6rev gelen kutusuna gider.",
  "quickadd.inbox": "\u2192 gelen kutusu",
  "editor.title": "Ba\u015Fl\u0131k",
  "editor.due": "Biti\u015F tarihi",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "Tarih tan\u0131nmad\u0131 \u2014 biti\u015F tarihi de\u011Fi\u015Fmeyecek",
  "editor.pick-date": "Tarih se\xE7",
  "editor.project": "Proje",
  "editor.no-project": "Projesiz",
  "editor.labels": "Etiketler",
  "editor.new-project": "+ Yeni proje\u2026",
  "editor.new-label": "+ Yeni etiket\u2026",
  "editor.description": "A\xE7\u0131klama",
  "editor.save": "Kaydet",
  "task-saved": "G\xF6rev g\xFCncellendi",
  "editor.description-too-long": "A\xE7\u0131klama \xE7ok uzun: OpenTodo en fazla 64 KB saklar.",
  "connect-read-token": "Bu API anahtar\u0131 salt okunur: e\u015Fitleme i\xE7in tam eri\u015Fimli bir anahtar gerekir (Ayarlar \u2192 Entegrasyonlar \u2192 API anahtarlar\u0131).",
  "command.not-configured": "OpenTodo: ba\u011Fl\u0131 de\u011Fil \u2014 eklenti ayarlar\u0131",
  "builder.title": "Blok olu\u015Ftur",
  "builder.filter": "Filtre",
  "builder.add-condition": "+ Ko\u015Ful ekle",
  "builder.options": "Blok se\xE7enekleri",
  "builder.code-preview": "Kod \xF6nizleme",
  "builder.task-preview": "E\u015Fle\u015Fen g\xF6revler",
  "builder.copy": "Kodu kopyala",
  "builder.copied": "Kod panoya kopyaland\u0131",
  "builder.no-match": "E\u015Fle\u015Fen g\xF6rev yok",
  "builder.cancel": "\u0130ptal",
  "builder.insert": "Ekle",
  "builder.and": "VE",
  "builder.or": "VEYA",
  "builder.type.due": "Biti\u015F tarihi",
  "builder.type.deadline": "Son tarih",
  "builder.type.created": "Olu\u015Fturulma",
  "builder.type.project": "Proje",
  "builder.type.noproject": "Projesiz",
  "builder.type.nolabels": "Etiketsiz",
  "builder.type.label": "Etiket",
  "builder.type.priority": "\xD6ncelik",
  "builder.type.keyword": "Anahtar kelime",
  "builder.type.search": "Arama",
  "builder.type.energy": "Enerji",
  "builder.type.section": "B\xF6l\xFCm",
  "builder.search-placeholder": "aranacak metin\u2026",
  "builder.section-placeholder": "b\xF6l\xFCm ad\u0131\u2026",
  "builder.opt.subtasks": "Alt g\xF6revler",
  "builder.opt.sections": "B\xF6l\xFCmler",
  "builder.opt.show-completed": "Tamamlananlar",
  "builder.opt.noinput": "Giri\u015F yok",
  "builder.opt.nometa": "\xDCst veri yok",
  "builder.opt.sort": "S\u0131rala",
  "builder.opt.sort-default": "varsay\u0131lan",
  "builder.opt.sort-priority": "\xF6ncelik",
  "builder.opt.sort-due": "biti\u015F",
  "builder.opt.sort-created": "olu\u015Fturulma",
  "builder.opt.sort-title": "ba\u015Fl\u0131k",
  "builder.opt.limit": "S\u0131n\u0131r",
  "builder.opt.more": "Daha fazla g\xF6ster"
};
var templates9 = {
  "show-more": (n) => `Daha fazla g\xF6ster (${n})`,
  "builder.match-count": (n) => `${n} e\u015Fle\u015Fen g\xF6rev`,
  "task-checkbox": (done) => done ? "G\xF6revi yeniden a\xE7" : "G\xF6revi tamamland\u0131 olarak i\u015Faretle",
  "parse-error": {
    "expected-name": "\u0130sim bekleniyor",
    "unterminated-quote": "Kapat\u0131lmam\u0131\u015F t\u0131rnak i\u015Fareti",
    "unexpected-text": (pos) => `${pos} konumunda beklenmeyen metin`,
    "expected-closing-paren": "Kapanan parantez bekleniyor",
    "invalid-energy": (val) => `Ge\xE7ersiz enerji d\xFCzeyi: ${val} (deep, medium veya low)`,
    "invalid-request-status": (val) => `Ge\xE7ersiz talep durumu: ${val} (new, open, waiting, resolved veya closed)`,
    "invalid-sector": (val) => `Ge\xE7ersiz d\xF6nem: ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `${pos} konumunda bilinmeyen terim`,
    "expected-date": (pos) => `${pos} konumunda tarih de\u011Feri bekleniyor`,
    "invalid-comparison": (field) => `${field} i\xE7in ge\xE7ersiz kar\u015F\u0131la\u015Ft\u0131rma: yaln\u0131zca = kabul edilir`
  },
  "task-count": (open, done) => {
    let s = `${open} g\xF6rev`;
    if (done > 0) s += ` \xB7 ${done} tamamland\u0131`;
    return s;
  },
  "render-error": (msg) => `G\xF6r\xFCnt\xFCleme hatas\u0131: ${msg}`,
  "filter-error": (msg) => `Filtre hatas\u0131: ${msg}`,
  "task-created": (title) => `G\xF6rev olu\u015Fturuldu: ${title}`,
  "name-modal.existing": (names) => `Mevcut: ${names}`,
  "name-modal.exists": (name) => `"${name}" zaten var`,
  "autocomplete.create": (name) => `+ "${name}" olu\u015Ftur`,
  "project-created": (name) => `Proje olu\u015Fturuldu: ${name}`,
  "label-created": (name) => `Etiket olu\u015Fturuldu: ${name}`,
  "task-queued": (title) => `\xC7evrimd\u0131\u015F\u0131: "${title}" kuyrukta, ba\u011Flant\u0131 geri geldi\u011Finde olu\u015Fturulacak`,
  "outbox-flushed": (n) => `Kuyruktan ${n} de\u011Fi\u015Fiklik g\xF6nderildi`,
  "outbox-dropped": (title, msg) => `Kuyruktaki de\u011Fi\u015Fiklik at\u0131ld\u0131: ${title} (${msg})`,
  "queue.removed": (title) => `Kuyruktan kald\u0131r\u0131ld\u0131: ${title}`,
  "settings.queue-pending": (n) => `G\xF6nderilmeyi bekleyen ${n} de\u011Fi\u015Fiklik`,
  "create-failed": (msg) => `Olu\u015Fturma ba\u015Far\u0131s\u0131z: ${msg}`,
  "update-failed": (msg) => `G\xFCncelleme ba\u015Far\u0131s\u0131z: ${msg}`,
  "delete-confirm": (title) => `"${title}" silinsin mi?`,
  "connect-failed": (msg) => `Ba\u011Flant\u0131 ba\u015Far\u0131s\u0131z: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: ba\u011Flant\u0131 ba\u015Far\u0131s\u0131z \u2014 ${msg}`,
  "load-error": (msg) => `G\xF6revler y\xFCklenemedi: ${msg}`,
  "connected": (version) => `OpenTodo ${version} ile ba\u011Fland\u0131`,
  "settings.connected-desc": (url, user, version) => version ? `${url} adresine ${user} olarak ba\u011Fland\u0131 \xB7 OpenTodo ${version}` : `${url} adresine ${user} olarak ba\u011Fland\u0131`,
  "credits.made-by": () => " \u2014 ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Hata bildir",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "yeni \xF6zellik iste",
    after: ""
  })
};

// src/i18n/ru.ts
var strings10 = {
  "loading": "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430\u2026",
  "empty": "\u041D\u0435\u0442 \u0437\u0430\u0434\u0430\u0447, \u0441\u043E\u043E\u0442\u0432\u0435\u0442\u0441\u0442\u0432\u0443\u044E\u0449\u0438\u0445 \u044D\u0442\u043E\u043C\u0443 \u0444\u0438\u043B\u044C\u0442\u0440\u0443.",
  "not-connected": "\u041D\u0435\u0442 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F: \u0443\u043A\u0430\u0436\u0438\u0442\u0435 \u0430\u0434\u0440\u0435\u0441 \u0441\u0435\u0440\u0432\u0435\u0440\u0430 \u0438 \u0442\u043E\u043A\u0435\u043D API \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 \u043F\u043B\u0430\u0433\u0438\u043D\u0430.",
  "retry": "\u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C",
  "open-settings": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C",
  "refresh": "\u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C",
  "edit-task": "\u0418\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443\u2026",
  "view-on-server": "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u043D\u0430 \u0441\u0435\u0440\u0432\u0435\u0440\u0435",
  "delete-task": "\u0423\u0434\u0430\u043B\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443",
  "add-subtask": "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u043F\u043E\u0434\u0437\u0430\u0434\u0430\u0447\u0443\u2026",
  "due-today": "\u041D\u0430 \u0441\u0435\u0433\u043E\u0434\u043D\u044F",
  "due-tomorrow": "\u041D\u0430 \u0437\u0430\u0432\u0442\u0440\u0430",
  "due-next-week": "\u0427\u0435\u0440\u0435\u0437 \u043D\u0435\u0434\u0435\u043B\u044E",
  "clear-due": "\u0423\u0431\u0440\u0430\u0442\u044C \u0434\u0430\u0442\u0443",
  "badge.recurring": "\u041F\u043E\u0432\u0442\u043E\u0440\u044F\u044E\u0449\u0430\u044F\u0441\u044F",
  "badge.habit": "\u041F\u0440\u0438\u0432\u044B\u0447\u043A\u0430",
  "badge.pending": "\u0412 \u043E\u0447\u0435\u0440\u0435\u0434\u0438",
  "queue.remove": "\u0423\u0431\u0440\u0430\u0442\u044C \u0438\u0437 \u043E\u0447\u0435\u0440\u0435\u0434\u0438",
  "priority": "\u041F\u0440\u0438\u043E\u0440\u0438\u0442\u0435\u0442",
  "task-deleted": "\u0417\u0430\u0434\u0430\u0447\u0430 \u0443\u0434\u0430\u043B\u0435\u043D\u0430",
  "title-saved": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u043E",
  "add-task": "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443\u2026",
  "settings.connected": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E",
  "settings.disconnect-btn": "\u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C",
  "settings.server-url": "\u0410\u0434\u0440\u0435\u0441 \u0441\u0435\u0440\u0432\u0435\u0440\u0430",
  "settings.server-url-desc": "\u0412\u0430\u0448 \u0441\u0435\u0440\u0432\u0435\u0440 OpenTodo (\u043D\u0430\u043F\u0440. todo.example.com)",
  "settings.api-token": "API-\u0442\u043E\u043A\u0435\u043D",
  "settings.api-token-desc": "\u0422\u043E\u043A\u0435\u043D \u043F\u043E\u043B\u043D\u043E\u0433\u043E \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u0438\u0437 \u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u2192 \u0418\u043D\u0442\u0435\u0433\u0440\u0430\u0446\u0438\u0438 \u2192 API-\u0442\u043E\u043A\u0435\u043D\u044B",
  "settings.connect": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435",
  "settings.connect-desc": "\u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u0438 \u0437\u0430\u043F\u0443\u0441\u0442\u0438\u0442\u044C \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0430\u0446\u0438\u044E",
  "settings.connect-btn": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C",
  "settings.allow-edit": "\u0420\u0435\u0434\u0430\u043A\u0442\u0438\u0440\u043E\u0432\u0430\u043D\u0438\u0435 \u0437\u0430\u0434\u0430\u0447",
  "settings.allow-edit-desc": "\u0420\u0435\u0434\u0430\u043A\u0442\u0438\u0440\u043E\u0432\u0430\u043D\u0438\u0435 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u044F, \u0444\u043B\u0430\u0436\u043E\u043A, \u043A\u043E\u043D\u0442\u0435\u043A\u0441\u0442\u043D\u043E\u0435 \u043C\u0435\u043D\u044E \u0438 \u043A\u043D\u043E\u043F\u043A\u0430 \u043F\u043E\u0434\u0437\u0430\u0434\u0430\u0447\u0438 \u0432 \u0431\u043B\u043E\u043A\u0430\u0445. \u0412\u044B\u043A\u043B\u044E\u0447\u0435\u043D\u043E: \u043A\u043B\u0438\u043A \u043F\u043E \u0437\u0430\u0434\u0430\u0447\u0435 \u043E\u0442\u043A\u0440\u044B\u0432\u0430\u0435\u0442 \u0435\u0451 \u0432 OpenTodo.",
  "settings.inline-edit": "\u0412\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u0435 \u0440\u0435\u0434\u0430\u043A\u0442\u0438\u0440\u043E\u0432\u0430\u043D\u0438\u0435",
  "settings.inline-edit-desc": "\u041A\u043B\u0438\u043A \u043F\u043E \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u044E \u0438\u043B\u0438 \u043C\u0435\u0442\u0430\u0434\u0430\u043D\u043D\u044B\u043C \u0440\u0435\u0434\u0430\u043A\u0442\u0438\u0440\u0443\u0435\u0442 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u043D\u0430 \u043C\u0435\u0441\u0442\u0435. \u0412\u044B\u043A\u043B\u044E\u0447\u0435\u043D\u043E: \u043A\u043B\u0438\u043A \u043E\u0442\u043A\u0440\u044B\u0432\u0430\u0435\u0442 \u043E\u043A\u043D\u043E \u0440\u0435\u0434\u0430\u043A\u0442\u0438\u0440\u043E\u0432\u0430\u043D\u0438\u044F \u0437\u0430\u0434\u0430\u0447\u0438 (\u0438\u043B\u0438 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0437\u0430\u0434\u0430\u0447\u0438 \u043D\u0430 \u0441\u0435\u0440\u0432\u0435\u0440\u0435, \u0435\u0441\u043B\u0438 \xAB\u0420\u0435\u0434\u0430\u043A\u0442\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0438\xBB \u0442\u043E\u0436\u0435 \u0432\u044B\u043A\u043B\u044E\u0447\u0435\u043D\u043E). Ctrl/Cmd+\u043A\u043B\u0438\u043A \u0432\u0441\u0435\u0433\u0434\u0430 \u043E\u0442\u043A\u0440\u044B\u0432\u0430\u0435\u0442 \u0437\u0430\u0434\u0430\u0447\u0443 \u0432 OpenTodo.",
  "settings.allow-create": "\u0414\u043E\u0431\u0430\u0432\u043B\u0435\u043D\u0438\u0435 \u0437\u0430\u0434\u0430\u0447",
  "settings.allow-create-desc": "\u041F\u043E\u043B\u0435 \u0432\u0432\u043E\u0434\u0430 \u0432\u0432\u0435\u0440\u0445\u0443 \u0431\u043B\u043E\u043A\u043E\u0432 (\u043A\u043E\u043C\u0430\u043D\u0434\u0430 \xAB\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443\xBB \u043E\u0441\u0442\u0430\u0451\u0442\u0441\u044F \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E\u0439).",
  "settings.show-meta": "\u041C\u0435\u0442\u0430\u0434\u0430\u043D\u043D\u044B\u0435 \u0437\u0430\u0434\u0430\u0447",
  "settings.show-meta-desc": "\u0421\u0442\u0440\u043E\u043A\u0430 \u0441 \u0434\u0430\u0442\u043E\u0439, \u043F\u0440\u0438\u043E\u0440\u0438\u0442\u0435\u0442\u043E\u043C, \u043F\u0440\u043E\u0435\u043A\u0442\u043E\u043C, \u043C\u0435\u0442\u043A\u0430\u043C\u0438 \u0438 \u0437\u043D\u0430\u0447\u043A\u0430\u043C\u0438 \u043F\u043E\u0434 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u0435\u043C.",
  "settings.ribbon-icon": "\u0417\u043D\u0430\u0447\u043E\u043A \u043D\u0430 \u0431\u043E\u043A\u043E\u0432\u043E\u0439 \u043F\u0430\u043D\u0435\u043B\u0438",
  "settings.ribbon-icon-desc": "\u041F\u043E\u043A\u0430\u0437\u044B\u0432\u0430\u0435\u0442 \u0437\u043D\u0430\u0447\u043E\u043A \u043D\u0430 \u0431\u043E\u043A\u043E\u0432\u043E\u0439 \u043F\u0430\u043D\u0435\u043B\u0438, \u043E\u0442\u043A\u0440\u044B\u0432\u0430\u044E\u0449\u0438\u0439 \u043A\u043E\u043D\u0441\u0442\u0440\u0443\u043A\u0442\u043E\u0440 \u0431\u043B\u043E\u043A\u0430 (\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u0431\u043B\u043E\u043A). \u0415\u0441\u043B\u0438 \u0432\u044B\u043A\u043B\u044E\u0447\u0438\u0442\u044C, \u043A\u043E\u043C\u0430\u043D\u0434\u0430 \u043E\u0441\u0442\u0430\u0451\u0442\u0441\u044F \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u0430 \u0432 \u043F\u0430\u043B\u0438\u0442\u0440\u0435 \u043A\u043E\u043C\u0430\u043D\u0434.",
  "settings.poll-interval": "\u0418\u043D\u0442\u0435\u0440\u0432\u0430\u043B \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u044F (\u0441\u0435\u043A\u0443\u043D\u0434\u044B)",
  "settings.poll-interval-desc": "\u041A\u0430\u043A \u0447\u0430\u0441\u0442\u043E \u043E\u043F\u0440\u0430\u0448\u0438\u0432\u0430\u0435\u0442\u0441\u044F \u0441\u0435\u0440\u0432\u0435\u0440. \u041F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E 30, \u043C\u0438\u043D\u0438\u043C\u0443\u043C 10.",
  "settings.display-heading": "\u041E\u0442\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u0435",
  "settings.queue-heading": "\u0418\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u044F \u0432 \u043E\u0447\u0435\u0440\u0435\u0434\u0438",
  "settings.queue-pending-desc": "\u0421\u043E\u0437\u0434\u0430\u043D\u044B \u0438\u043B\u0438 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u044B, \u043F\u043E\u043A\u0430 \u0441\u0435\u0440\u0432\u0435\u0440 \u0431\u044B\u043B \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D. \u0411\u0443\u0434\u0443\u0442 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u044B \u043F\u0440\u0438 \u0441\u043B\u0435\u0434\u0443\u044E\u0449\u0435\u0439 \u0443\u0441\u043F\u0435\u0448\u043D\u043E\u0439 \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0430\u0446\u0438\u0438.",
  "settings.send-now": "\u041E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C \u0441\u0435\u0439\u0447\u0430\u0441",
  "offline-create": "\u041D\u0435\u0442 \u0441\u0435\u0442\u0438 - \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435 \u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C. \u0412\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u0438\u0442\u0435 \u0441\u043E\u0435\u0434\u0438\u043D\u0435\u043D\u0438\u0435 \u0438 \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435 \u043F\u043E\u043F\u044B\u0442\u043A\u0443.",
  "change-queued": "\u041D\u0435\u0442 \u0441\u0435\u0442\u0438 - \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435 \u0431\u0443\u0434\u0435\u0442 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u043E \u043F\u0440\u0438 \u0441\u043B\u0435\u0434\u0443\u044E\u0449\u0435\u0439 \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0430\u0446\u0438\u0438.",
  "offline-cache": "\u041D\u0435\u0442 \u0441\u0435\u0442\u0438 - \u0437\u0430\u0434\u0430\u0447\u0438 \u0438\u0437 \u043A\u044D\u0448\u0430, \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u044F \u0431\u0443\u0434\u0443\u0442 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u044B \u043F\u043E\u0441\u043B\u0435 \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u044F \u0441\u043E\u0435\u0434\u0438\u043D\u0435\u043D\u0438\u044F.",
  "load-error-offline": "\u041D\u0435\u0442 \u0441\u0435\u0442\u0438 - \u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0438.",
  "cancel": "\u041E\u0442\u043C\u0435\u043D\u0430",
  "create": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C",
  "subtask-of": "\u041F\u043E\u0434\u0437\u0430\u0434\u0430\u0447\u0430 \u0434\u043B\u044F \xAB{title}\xBB",
  "subtask-placeholder": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435\u2026 (@\u043C\u0435\u0442\u043A\u0430 p1 \u0437\u0430\u0432\u0442\u0440\u0430 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u044E\u0442\u0441\u044F)",
  "subtask-project-ignored": "\u041F\u043E\u0434\u0437\u0430\u0434\u0430\u0447\u0430 \u043E\u0441\u0442\u0430\u0451\u0442\u0441\u044F \u0432 \u043F\u0440\u043E\u0435\u043A\u0442\u0435 \u0440\u043E\u0434\u0438\u0442\u0435\u043B\u044C\u0441\u043A\u043E\u0439 \u0437\u0430\u0434\u0430\u0447\u0438: {name} \u043F\u0440\u043E\u0438\u0433\u043D\u043E\u0440\u0438\u0440\u043E\u0432\u0430\u043D",
  "command.refresh": "\u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C",
  "command.insert-block": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u0431\u043B\u043E\u043A",
  "command.quick-add": "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443",
  "command.create-project": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u043F\u0440\u043E\u0435\u043A\u0442",
  "command.create-label": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u043C\u0435\u0442\u043A\u0443",
  "create-project.placeholder": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u043F\u0440\u043E\u0435\u043A\u0442\u0430",
  "create-label.placeholder": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u043C\u0435\u0442\u043A\u0438",
  "name-modal.hint": "Enter - \u0441\u043E\u0437\u0434\u0430\u0442\u044C \xB7 Esc - \u0437\u0430\u043A\u0440\u044B\u0442\u044C",
  "name-modal.quote": "\u0418\u043C\u044F \u043D\u0435 \u043C\u043E\u0436\u0435\u0442 \u0441\u043E\u0434\u0435\u0440\u0436\u0430\u0442\u044C \u043A\u0430\u0432\u044B\u0447\u043A\u0438",
  "quickadd.title": "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443",
  "quickadd.placeholder": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435\u2026 (#\u043F\u0440\u043E\u0435\u043A\u0442 @\u043C\u0435\u0442\u043A\u0430 p1 \u0437\u0430\u0432\u0442\u0440\u0430 \u0434\u043E\u043F\u0443\u0441\u043A\u0430\u044E\u0442\u0441\u044F)",
  "quickadd.hint": "Enter \u2014 \u0441\u043E\u0437\u0434\u0430\u0442\u044C \xB7 Esc \u2014 \u0437\u0430\u043A\u0440\u044B\u0442\u044C. \u0411\u0435\u0437 #\u043F\u0440\u043E\u0435\u043A\u0442\u0430 \u0438 \u0434\u0430\u0442\u044B \u0437\u0430\u0434\u0430\u0447\u0430 \u043F\u043E\u043F\u0430\u0434\u0451\u0442 \u0432\u043E \u0432\u0445\u043E\u0434\u044F\u0449\u0438\u0435.",
  "quickadd.inbox": "\u2192 \u0432\u0445\u043E\u0434\u044F\u0449\u0438\u0435",
  "editor.title": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435",
  "editor.due": "\u0421\u0440\u043E\u043A",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "\u0414\u0430\u0442\u0430 \u043D\u0435 \u0440\u0430\u0441\u043F\u043E\u0437\u043D\u0430\u043D\u0430 \u2014 \u0441\u0440\u043E\u043A \u043E\u0441\u0442\u0430\u043D\u0435\u0442\u0441\u044F \u043F\u0440\u0435\u0436\u043D\u0438\u043C",
  "editor.pick-date": "\u0412\u044B\u0431\u0440\u0430\u0442\u044C \u0434\u0430\u0442\u0443",
  "editor.project": "\u041F\u0440\u043E\u0435\u043A\u0442",
  "editor.no-project": "\u0411\u0435\u0437 \u043F\u0440\u043E\u0435\u043A\u0442\u0430",
  "editor.labels": "\u041C\u0435\u0442\u043A\u0438",
  "editor.new-project": "+ \u041D\u043E\u0432\u044B\u0439 \u043F\u0440\u043E\u0435\u043A\u0442\u2026",
  "editor.new-label": "+ \u041D\u043E\u0432\u0430\u044F \u043C\u0435\u0442\u043A\u0430\u2026",
  "editor.description": "\u041E\u043F\u0438\u0441\u0430\u043D\u0438\u0435",
  "editor.save": "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C",
  "task-saved": "\u0417\u0430\u0434\u0430\u0447\u0430 \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0430",
  "editor.description-too-long": "\u041E\u043F\u0438\u0441\u0430\u043D\u0438\u0435 \u0441\u043B\u0438\u0448\u043A\u043E\u043C \u0434\u043B\u0438\u043D\u043D\u043E\u0435: OpenTodo \u0445\u0440\u0430\u043D\u0438\u0442 \u043D\u0435 \u0431\u043E\u043B\u0435\u0435 64 \u041A\u0411.",
  "connect-read-token": "\u042D\u0442\u043E\u0442 API-\u0442\u043E\u043A\u0435\u043D \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0447\u0442\u0435\u043D\u0438\u044F: \u0434\u043B\u044F \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0430\u0446\u0438\u0438 \u043D\u0443\u0436\u0435\u043D \u0442\u043E\u043A\u0435\u043D \u043F\u043E\u043B\u043D\u043E\u0433\u043E \u0434\u043E\u0441\u0442\u0443\u043F\u0430 (\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u2192 \u0418\u043D\u0442\u0435\u0433\u0440\u0430\u0446\u0438\u0438 \u2192 API-\u0442\u043E\u043A\u0435\u043D\u044B).",
  "command.not-configured": "OpenTodo: \u043D\u0435 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E \u2014 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043F\u043B\u0430\u0433\u0438\u043D\u0430",
  "builder.title": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u0431\u043B\u043E\u043A",
  "builder.filter": "\u0424\u0438\u043B\u044C\u0442\u0440",
  "builder.add-condition": "+ \u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0443\u0441\u043B\u043E\u0432\u0438\u0435",
  "builder.options": "\u041F\u0430\u0440\u0430\u043C\u0435\u0442\u0440\u044B \u0431\u043B\u043E\u043A\u0430",
  "builder.code-preview": "\u041F\u0440\u0435\u0434\u043F\u0440\u043E\u0441\u043C\u043E\u0442\u0440 \u043A\u043E\u0434\u0430",
  "builder.task-preview": "\u041F\u043E\u0434\u0445\u043E\u0434\u044F\u0449\u0438\u0435 \u0437\u0430\u0434\u0430\u0447\u0438",
  "builder.copy": "\u041A\u043E\u043F\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u043A\u043E\u0434",
  "builder.copied": "\u041A\u043E\u0434 \u0441\u043A\u043E\u043F\u0438\u0440\u043E\u0432\u0430\u043D \u0432 \u0431\u0443\u0444\u0435\u0440 \u043E\u0431\u043C\u0435\u043D\u0430",
  "builder.no-match": "\u041D\u0435\u0442 \u043F\u043E\u0434\u0445\u043E\u0434\u044F\u0449\u0438\u0445 \u0437\u0430\u0434\u0430\u0447",
  "builder.cancel": "\u041E\u0442\u043C\u0435\u043D\u0430",
  "builder.insert": "\u0412\u0441\u0442\u0430\u0432\u0438\u0442\u044C",
  "builder.and": "\u0418",
  "builder.or": "\u0418\u041B\u0418",
  "builder.type.due": "\u0421\u0440\u043E\u043A",
  "builder.type.deadline": "\u0414\u0435\u0434\u043B\u0430\u0439\u043D",
  "builder.type.created": "\u0421\u043E\u0437\u0434\u0430\u043D\u0430",
  "builder.type.project": "\u041F\u0440\u043E\u0435\u043A\u0442",
  "builder.type.noproject": "\u0411\u0435\u0437 \u043F\u0440\u043E\u0435\u043A\u0442\u0430",
  "builder.type.nolabels": "\u0411\u0435\u0437 \u043C\u0435\u0442\u043E\u043A",
  "builder.type.label": "\u041C\u0435\u0442\u043A\u0430",
  "builder.type.priority": "\u041F\u0440\u0438\u043E\u0440\u0438\u0442\u0435\u0442",
  "builder.type.keyword": "\u041A\u043B\u044E\u0447\u0435\u0432\u043E\u0435 \u0441\u043B\u043E\u0432\u043E",
  "builder.type.search": "\u041F\u043E\u0438\u0441\u043A",
  "builder.type.energy": "\u042D\u043D\u0435\u0440\u0433\u0438\u044F",
  "builder.type.section": "\u0421\u0435\u043A\u0446\u0438\u044F",
  "builder.search-placeholder": "\u0442\u0435\u043A\u0441\u0442 \u043F\u043E\u0438\u0441\u043A\u0430\u2026",
  "builder.section-placeholder": "\u043D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u0441\u0435\u043A\u0446\u0438\u0438\u2026",
  "builder.opt.subtasks": "\u041F\u043E\u0434\u0437\u0430\u0434\u0430\u0447\u0438",
  "builder.opt.sections": "\u0421\u0435\u043A\u0446\u0438\u0438",
  "builder.opt.show-completed": "\u0417\u0430\u0432\u0435\u0440\u0448\u0451\u043D\u043D\u044B\u0435",
  "builder.opt.noinput": "\u0411\u0435\u0437 \u043F\u043E\u043B\u044F \u0432\u0432\u043E\u0434\u0430",
  "builder.opt.nometa": "\u0411\u0435\u0437 \u043C\u0435\u0442\u0430\u0434\u0430\u043D\u043D\u044B\u0445",
  "builder.opt.sort": "\u0421\u043E\u0440\u0442\u0438\u0440\u043E\u0432\u043A\u0430",
  "builder.opt.sort-default": "\u043F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E",
  "builder.opt.sort-priority": "\u043F\u0440\u0438\u043E\u0440\u0438\u0442\u0435\u0442",
  "builder.opt.sort-due": "\u0441\u0440\u043E\u043A",
  "builder.opt.sort-created": "\u0441\u043E\u0437\u0434\u0430\u043D\u0438\u0435",
  "builder.opt.sort-title": "\u043D\u0430\u0437\u0432\u0430\u043D\u0438\u0435",
  "builder.opt.limit": "\u041B\u0438\u043C\u0438\u0442",
  "builder.opt.more": "\u041F\u043E\u043A\u0430\u0437\u0430\u0442\u044C \u0435\u0449\u0451"
};
var templates10 = {
  "show-more": (n) => `\u041F\u043E\u043A\u0430\u0437\u0430\u0442\u044C \u0435\u0449\u0451 (${n})`,
  "builder.match-count": (n) => `${n} \u043F\u043E\u0434\u0445\u043E\u0434${n !== 1 ? "\u0430\u044E\u0449\u0438\u0445 \u0437\u0430\u0434\u0430\u0447" : "\u0430\u044F \u0437\u0430\u0434\u0430\u0447\u0430"}`,
  "task-checkbox": (done) => done ? "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443 \u0441\u043D\u043E\u0432\u0430" : "\u041E\u0442\u043C\u0435\u0442\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443 \u0432\u044B\u043F\u043E\u043B\u043D\u0435\u043D\u043D\u043E\u0439",
  "parse-error": {
    "expected-name": "\u041E\u0436\u0438\u0434\u0430\u043B\u043E\u0441\u044C \u0438\u043C\u044F",
    "unterminated-quote": "\u041D\u0435\u0437\u0430\u043A\u0440\u044B\u0442\u044B\u0435 \u043A\u0430\u0432\u044B\u0447\u043A\u0438",
    "unexpected-text": (pos) => `\u041D\u0435\u043E\u0436\u0438\u0434\u0430\u043D\u043D\u044B\u0439 \u0442\u0435\u043A\u0441\u0442 \u043D\u0430 \u043F\u043E\u0437\u0438\u0446\u0438\u0438 ${pos}`,
    "expected-closing-paren": "\u041E\u0436\u0438\u0434\u0430\u043B\u0430\u0441\u044C \u0437\u0430\u043A\u0440\u044B\u0432\u0430\u044E\u0449\u0430\u044F \u0441\u043A\u043E\u0431\u043A\u0430",
    "invalid-energy": (val) => `\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u044B\u0439 \u0443\u0440\u043E\u0432\u0435\u043D\u044C \u044D\u043D\u0435\u0440\u0433\u0438\u0438: ${val} (deep, medium \u0438\u043B\u0438 low)`,
    "invalid-request-status": (val) => `\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u044B\u0439 \u0441\u0442\u0430\u0442\u0443\u0441 \u043E\u0431\u0440\u0430\u0449\u0435\u043D\u0438\u044F: ${val} (new, open, waiting, resolved \u0438\u043B\u0438 closed)`,
    "invalid-sector": (val) => `\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u044B\u0439 \u0441\u0435\u043A\u0442\u043E\u0440: ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `\u041D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0439 \u0442\u0435\u0440\u043C\u0438\u043D \u043D\u0430 \u043F\u043E\u0437\u0438\u0446\u0438\u0438 ${pos}`,
    "expected-date": (pos) => `\u041E\u0436\u0438\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u0435 \u0434\u0430\u0442\u044B \u043D\u0430 \u043F\u043E\u0437\u0438\u0446\u0438\u0438 ${pos}`,
    "invalid-comparison": (field) => `\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u043E\u0435 \u0441\u0440\u0430\u0432\u043D\u0435\u043D\u0438\u0435 \u043F\u043E\u043B\u044F ${field}: \u0434\u043E\u043F\u0443\u0441\u043A\u0430\u0435\u0442\u0441\u044F \u0442\u043E\u043B\u044C\u043A\u043E =`
  },
  "task-count": (open, done) => {
    let s;
    const o10 = open % 10, o100 = open % 100;
    if (o10 === 1 && o100 !== 11) s = `${open} \u0437\u0430\u0434\u0430\u0447\u0430`;
    else if (o10 >= 2 && o10 <= 4 && (o100 < 12 || o100 > 14)) s = `${open} \u0437\u0430\u0434\u0430\u0447\u0438`;
    else s = `${open} \u0437\u0430\u0434\u0430\u0447`;
    if (done > 0) {
      const d10 = done % 10, d100 = done % 100;
      if (d10 === 1 && d100 !== 11) s += ` \xB7 ${done} \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u0430`;
      else if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) s += ` \xB7 ${done} \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u044B`;
      else s += ` \xB7 ${done} \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u043E`;
    }
    return s;
  },
  "render-error": (msg) => `\u041E\u0448\u0438\u0431\u043A\u0430 \u043E\u0442\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u044F: ${msg}`,
  "filter-error": (msg) => `\u041E\u0448\u0438\u0431\u043A\u0430 \u0444\u0438\u043B\u044C\u0442\u0440\u0430: ${msg}`,
  "task-created": (title) => `\u0417\u0430\u0434\u0430\u0447\u0430 \u0441\u043E\u0437\u0434\u0430\u043D\u0430: ${title}`,
  "name-modal.existing": (names) => `\u0421\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044E\u0449\u0438\u0435: ${names}`,
  "name-modal.exists": (name) => `\xAB${name}\xBB \u0443\u0436\u0435 \u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u0435\u0442`,
  "autocomplete.create": (name) => `+ \u0421\u043E\u0437\u0434\u0430\u0442\u044C \xAB${name}\xBB`,
  "project-created": (name) => `\u041F\u0440\u043E\u0435\u043A\u0442 \u0441\u043E\u0437\u0434\u0430\u043D: ${name}`,
  "label-created": (name) => `\u041C\u0435\u0442\u043A\u0430 \u0441\u043E\u0437\u0434\u0430\u043D\u0430: ${name}`,
  "task-queued": (title) => `\u041D\u0435\u0442 \u0441\u0435\u0442\u0438: \xAB${title}\xBB \u0432 \u043E\u0447\u0435\u0440\u0435\u0434\u0438, \u0437\u0430\u0434\u0430\u0447\u0430 \u0431\u0443\u0434\u0435\u0442 \u0441\u043E\u0437\u0434\u0430\u043D\u0430, \u043A\u043E\u0433\u0434\u0430 \u0441\u0432\u044F\u0437\u044C \u0432\u0435\u0440\u043D\u0451\u0442\u0441\u044F`,
  "outbox-flushed": (n) => `\u041E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u043E \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0439 \u0438\u0437 \u043E\u0447\u0435\u0440\u0435\u0434\u0438: ${n}`,
  "outbox-dropped": (title, msg) => `\u0418\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435 \u0438\u0437 \u043E\u0447\u0435\u0440\u0435\u0434\u0438 \u043E\u0442\u0431\u0440\u043E\u0448\u0435\u043D\u043E: ${title} (${msg})`,
  "queue.removed": (title) => `\u0423\u0431\u0440\u0430\u043D\u043E \u0438\u0437 \u043E\u0447\u0435\u0440\u0435\u0434\u0438: ${title}`,
  "settings.queue-pending": (n) => `\u0412 \u043E\u0447\u0435\u0440\u0435\u0434\u0438 \u043D\u0430 \u043E\u0442\u043F\u0440\u0430\u0432\u043A\u0443: ${n}`,
  "create-failed": (msg) => `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0441\u043E\u0437\u0434\u0430\u0442\u044C: ${msg}`,
  "update-failed": (msg) => `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0431\u043D\u043E\u0432\u0438\u0442\u044C: ${msg}`,
  "delete-confirm": (title) => `\u0423\u0434\u0430\u043B\u0438\u0442\u044C \xAB${title}\xBB?`,
  "connect-failed": (msg) => `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: \u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F \u2014 ${msg}`,
  "load-error": (msg) => `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0438: ${msg}`,
  "connected": (version) => `\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E \u043A OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E \u043A ${url} \u043A\u0430\u043A ${user} \xB7 OpenTodo ${version}` : `\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E \u043A ${url} \u043A\u0430\u043A ${user}`,
  "credits.made-by": () => " \u2014 \u0430\u0432\u0442\u043E\u0440 ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "\u0421\u043E\u043E\u0431\u0449\u0438\u0442\u044C \u043E\u0431 \u043E\u0448\u0438\u0431\u043A\u0435",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "\u043F\u0440\u0435\u0434\u043B\u043E\u0436\u0438\u0442\u044C \u043D\u043E\u0432\u0443\u044E \u0444\u0443\u043D\u043A\u0446\u0438\u044E",
    after: ""
  })
};

// src/i18n/ro.ts
var strings11 = {
  "loading": "Se \xEEncarc\u0103\u2026",
  "empty": "Nicio sarcin\u0103 nu corespunde acestui filtru.",
  "not-connected": "Neconectat: completa\u021Bi adresa serverului \u0219i tokenul API \xEEn set\u0103rile pluginului.",
  "retry": "Re\xEEncearc\u0103",
  "open-settings": "Conecteaz\u0103",
  "refresh": "Re\xEEmprosp\u0103tare",
  "edit-task": "Editeaz\u0103 sarcina\u2026",
  "view-on-server": "Vezi pe server",
  "delete-task": "\u0218terge sarcina",
  "add-subtask": "Adaug\u0103 o subsarcin\u0103\u2026",
  "due-today": "Pentru azi",
  "due-tomorrow": "Pentru m\xE2ine",
  "due-next-week": "\xCEntr-o s\u0103pt\u0103m\xE2n\u0103",
  "clear-due": "Elimin\u0103 data",
  "badge.recurring": "Recurent",
  "badge.habit": "Obicei",
  "badge.pending": "\xCEn coad\u0103",
  "queue.remove": "Scoate din coad\u0103",
  "priority": "Prioritate",
  "task-deleted": "Sarcin\u0103 \u0219tears\u0103",
  "title-saved": "Titlu actualizat",
  "add-task": "Adaug\u0103 o sarcin\u0103\u2026",
  "settings.connected": "Conectat",
  "settings.disconnect-btn": "Deconecteaz\u0103",
  "settings.server-url": "Adresa serverului",
  "settings.server-url-desc": "Serverul dumneavoastr\u0103 OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acces complet din Set\u0103ri \u2192 Integr\u0103ri \u2192 Tokenuri API",
  "settings.connect": "Conectare",
  "settings.connect-desc": "Testeaz\u0103 conexiunea \u0219i porne\u0219te sincronizarea",
  "settings.connect-btn": "Conecteaz\u0103",
  "settings.allow-edit": "Modific\u0103 sarcinile",
  "settings.allow-edit-desc": "Editarea titlului, caseta de bifare, meniul contextual \u0219i butonul de subsarcin\u0103 \xEEn blocuri. Dezactivat: clicul pe sarcin\u0103 o deschide \xEEn OpenTodo.",
  "settings.inline-edit": "Editare inline",
  "settings.inline-edit-desc": "Un clic pe titlu sau pe metadate editeaz\u0103 titlul pe loc. Dezactivat: clicul deschide fereastra de editare a sarcinii (sau pagina sarcinii pe server dac\u0103 \u0219i \u201EModific\u0103 sarcinile\u201D este dezactivat). Ctrl/Cmd+clic deschide \xEEntotdeauna sarcina \xEEn OpenTodo.",
  "settings.allow-create": "Adaug\u0103 sarcini",
  "settings.allow-create-desc": "C\xE2mp de introducere \xEEn partea de sus a blocurilor (comanda \u201EAdaug\u0103 o sarcin\u0103\u201D r\u0103m\xE2ne disponibil\u0103).",
  "settings.show-meta": "Metadatele sarcinilor",
  "settings.show-meta-desc": "R\xE2ndul cu data, prioritatea, proiectul, etichetele \u0219i insignele sub titlu.",
  "settings.ribbon-icon": "Pictogram\u0103 \xEEn band\u0103",
  "settings.ribbon-icon-desc": "Afi\u0219eaz\u0103 o pictogram\u0103 \xEEn banda lateral\u0103 care deschide constructorul de blocuri (Creeaz\u0103 un bloc). Dezactivat\u0103, comanda r\u0103m\xE2ne disponibil\u0103 \xEEn paleta de comenzi.",
  "settings.poll-interval": "Interval de actualizare (secunde)",
  "settings.poll-interval-desc": "C\xE2t de des este interogat serverul. 30 implicit, minimum 10.",
  "settings.display-heading": "Afi\u0219are",
  "settings.queue-heading": "Modific\u0103ri \xEEn coad\u0103",
  "settings.queue-pending-desc": "Create sau modificate c\xE2t serverul nu era accesibil. Vor fi trimise la urm\u0103toarea sincronizare reu\u0219it\u0103.",
  "settings.send-now": "Trimite acum",
  "offline-create": "F\u0103r\u0103 conexiune - modificarea nu a putut fi salvat\u0103. Reconecta\u021Bi-v\u0103 \u0219i \xEEncerca\u021Bi din nou.",
  "change-queued": "F\u0103r\u0103 conexiune - modificarea va fi trimis\u0103 la urm\u0103toarea sincronizare.",
  "offline-cache": "F\u0103r\u0103 conexiune - sarcini din cache, modific\u0103rile vor fi trimise la reconectare.",
  "load-error-offline": "F\u0103r\u0103 conexiune - sarcinile nu au putut fi \xEEnc\u0103rcate.",
  "cancel": "Anulare",
  "create": "Creare",
  "subtask-of": "Subsarcin\u0103 a \u201E{title}\u201D",
  "subtask-placeholder": "Titlu\u2026 (@etichet\u0103 p1 m\xE2ine acceptate)",
  "subtask-project-ignored": "O subtaref\u0103 r\u0103m\xE2ne \xEEn proiectul sarcinii p\u0103rinte: {name} ignorat",
  "command.refresh": "Re\xEEmprosp\u0103teaz\u0103",
  "command.insert-block": "Creeaz\u0103 un bloc",
  "command.quick-add": "Adaug\u0103 o sarcin\u0103",
  "command.create-project": "Creeaz\u0103 un proiect",
  "command.create-label": "Creeaz\u0103 o etichet\u0103",
  "create-project.placeholder": "Numele proiectului",
  "create-label.placeholder": "Numele etichetei",
  "name-modal.hint": "Enter pentru a crea \xB7 Esc pentru a \xEEnchide",
  "name-modal.quote": "Un nume nu poate con\u021Bine ghilimele",
  "quickadd.title": "Adaug\u0103 o sarcin\u0103",
  "quickadd.placeholder": "Titlu\u2026 (#proiect @etichet\u0103 p1 m\xE2ine acceptate)",
  "quickadd.hint": "Enter pentru a crea \xB7 Esc pentru a \xEEnchide. F\u0103r\u0103 #proiect sau dat\u0103, sarcina merge \xEEn inbox.",
  "quickadd.inbox": "\u2192 inbox",
  "editor.title": "Titlu",
  "editor.due": "Scaden\u021B\u0103",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "Dat\u0103 nerecunoscut\u0103 \u2014 scaden\u021Ba r\u0103m\xE2ne neschimbat\u0103",
  "editor.pick-date": "Alege o dat\u0103",
  "editor.project": "Proiect",
  "editor.no-project": "F\u0103r\u0103 proiect",
  "editor.labels": "Etichete",
  "editor.new-project": "+ Proiect nou\u2026",
  "editor.new-label": "+ Etichet\u0103 nou\u0103\u2026",
  "editor.description": "Descriere",
  "editor.save": "Salveaz\u0103",
  "task-saved": "Sarcin\u0103 actualizat\u0103",
  "editor.description-too-long": "Descrierea este prea lung\u0103: OpenTodo p\u0103streaz\u0103 cel mult 64 KB.",
  "connect-read-token": "Acest token API este doar pentru citire: sincronizarea are nevoie de un token cu acces complet (Set\u0103ri \u2192 Integr\u0103ri \u2192 Tokenuri API).",
  "command.not-configured": "OpenTodo: neconectat \u2014 set\u0103rile pluginului",
  "builder.title": "Creeaz\u0103 un bloc",
  "builder.filter": "Filtru",
  "builder.add-condition": "+ Adaug\u0103 o condi\u021Bie",
  "builder.options": "Op\u021Biuni bloc",
  "builder.code-preview": "Previzualizare cod",
  "builder.task-preview": "Sarcini corespunz\u0103toare",
  "builder.copy": "Copiaz\u0103 codul",
  "builder.copied": "Cod copiat \xEEn clipboard",
  "builder.no-match": "Nicio sarcin\u0103 nu corespunde",
  "builder.cancel": "Anuleaz\u0103",
  "builder.insert": "Insereaz\u0103",
  "builder.and": "\u0218I",
  "builder.or": "SAU",
  "builder.type.due": "Scaden\u021B\u0103",
  "builder.type.deadline": "Termen limit\u0103",
  "builder.type.created": "Creat\u0103 la",
  "builder.type.project": "Proiect",
  "builder.type.noproject": "F\u0103r\u0103 proiect",
  "builder.type.nolabels": "F\u0103r\u0103 etichete",
  "builder.type.label": "Etichet\u0103",
  "builder.type.priority": "Prioritate",
  "builder.type.keyword": "Cuv\xE2nt cheie",
  "builder.type.search": "C\u0103utare",
  "builder.type.energy": "Energie",
  "builder.type.section": "Sec\u021Biune",
  "builder.search-placeholder": "text de c\u0103utat\u2026",
  "builder.section-placeholder": "nume sec\u021Biune\u2026",
  "builder.opt.subtasks": "Subsarcini",
  "builder.opt.sections": "Sec\u021Biuni",
  "builder.opt.show-completed": "Finalizate",
  "builder.opt.noinput": "F\u0103r\u0103 c\xE2mp",
  "builder.opt.nometa": "F\u0103r\u0103 metadate",
  "builder.opt.sort": "Sortare",
  "builder.opt.sort-default": "implicit",
  "builder.opt.sort-priority": "prioritate",
  "builder.opt.sort-due": "scaden\u021B\u0103",
  "builder.opt.sort-created": "creare",
  "builder.opt.sort-title": "titlu",
  "builder.opt.limit": "Limit\u0103",
  "builder.opt.more": "Arat\u0103 mai multe"
};
var templates11 = {
  "show-more": (n) => `Arat\u0103 mai multe (${n})`,
  "builder.match-count": (n) => `${n} sarcini corespunz\u0103toare`,
  "task-checkbox": (done) => done ? "Redeschide sarcina" : "Marcheaz\u0103 sarcina ca finalizat\u0103",
  "parse-error": {
    "expected-name": "Nume a\u0219teptat",
    "unterminated-quote": "Ghilimele \xEEnchise gre\u0219it",
    "unexpected-text": (pos) => `Text nea\u0219teptat la pozi\u021Bia ${pos}`,
    "expected-closing-paren": "Parantez\u0103 de \xEEnchidere a\u0219teptat\u0103",
    "invalid-energy": (val) => `Nivel de energie invalid: ${val} (deep, medium sau low)`,
    "invalid-request-status": (val) => `Stare de cerere invalid\u0103: ${val} (new, open, waiting, resolved sau closed)`,
    "invalid-sector": (val) => `Sector invalid: ${val} (this week, next month, 2026-W44, 2026-11, 2026-Q4)`,
    "unknown-term": (pos) => `Termen necunoscut la pozi\u021Bia ${pos}`,
    "expected-date": (pos) => `Valoare de dat\u0103 a\u0219teptat\u0103 la pozi\u021Bia ${pos}`,
    "invalid-comparison": (field) => `Compara\u021Bie invalid\u0103 pe ${field}: se accept\u0103 doar =`
  },
  "task-count": (open, done) => {
    let s;
    if (open === 1) s = `${open} sarcin\u0103`;
    else if (open === 0 || open % 100 > 1 && open % 100 < 20) s = `${open} sarcini`;
    else s = `${open} de sarcini`;
    if (done > 0) {
      if (done === 1) s += ` \xB7 ${done} finalizat\u0103`;
      else s += ` \xB7 ${done} finalizate`;
    }
    return s;
  },
  "render-error": (msg) => `Eroare de afi\u0219are: ${msg}`,
  "filter-error": (msg) => `Eroare de filtru: ${msg}`,
  "task-created": (title) => `Sarcin\u0103 creat\u0103: ${title}`,
  "name-modal.existing": (names) => `Existente: ${names}`,
  "name-modal.exists": (name) => `\u201E${name}\u201D exist\u0103 deja`,
  "autocomplete.create": (name) => `+ Creeaz\u0103 \u201E${name}\u201D`,
  "project-created": (name) => `Proiect creat: ${name}`,
  "label-created": (name) => `Etichet\u0103 creat\u0103: ${name}`,
  "task-queued": (title) => `Offline: \u201E${title}\u201D este \xEEn coad\u0103 \u0219i va fi creat\u0103 c\xE2nd revine conexiunea`,
  "outbox-flushed": (n) => `${n} modific${n !== 1 ? "\u0103ri" : "are"} din coad\u0103 trimis${n !== 1 ? "e" : "\u0103"}`,
  "outbox-dropped": (title, msg) => `Modificare din coad\u0103 abandonat\u0103: ${title} (${msg})`,
  "queue.removed": (title) => `Scoas\u0103 din coad\u0103: ${title}`,
  "settings.queue-pending": (n) => `${n} modific${n !== 1 ? "\u0103ri" : "are"} \xEEn coad\u0103, de trimis`,
  "create-failed": (msg) => `Creare e\u0219uat\u0103: ${msg}`,
  "update-failed": (msg) => `Actualizare e\u0219uat\u0103: ${msg}`,
  "delete-confirm": (title) => `\u0218tergi "${title}"?`,
  "connect-failed": (msg) => `Conexiune e\u0219uat\u0103: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: conexiune e\u0219uat\u0103 \u2014 ${msg}`,
  "load-error": (msg) => `Nu s-au putut \xEEnc\u0103rca sarcinile: ${msg}`,
  "connected": (version) => `Conectat la OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `Conectat la ${url} ca ${user} \xB7 OpenTodo ${version}` : `Conectat la ${url} ca ${user}`,
  "credits.made-by": () => " de ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Raporteaz\u0103 o eroare",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "solicit\u0103 o nou\u0103 func\u021Bie",
    after: ""
  })
};

// src/i18n/ja.ts
var strings12 = {
  "loading": "\u8AAD\u307F\u8FBC\u307F\u4E2D\u2026",
  "empty": "\u3053\u306E\u30D5\u30A3\u30EB\u30BF\u30FC\u306B\u4E00\u81F4\u3059\u308B\u30BF\u30B9\u30AF\u306F\u3042\u308A\u307E\u305B\u3093\u3002",
  "not-connected": "\u672A\u63A5\u7D9A\u3067\u3059\u3002\u30D7\u30E9\u30B0\u30A4\u30F3\u306E\u8A2D\u5B9A\u3067\u30B5\u30FC\u30D0\u30FC\u30A2\u30C9\u30EC\u30B9\u3068 API \u30C8\u30FC\u30AF\u30F3\u3092\u5165\u529B\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
  "retry": "\u518D\u8A66\u884C",
  "open-settings": "\u63A5\u7D9A\u3059\u308B",
  "refresh": "\u66F4\u65B0",
  "edit-task": "\u30BF\u30B9\u30AF\u3092\u7DE8\u96C6\u2026",
  "view-on-server": "\u30B5\u30FC\u30D0\u30FC\u3067\u8868\u793A",
  "delete-task": "\u30BF\u30B9\u30AF\u3092\u524A\u9664",
  "add-subtask": "\u30B5\u30D6\u30BF\u30B9\u30AF\u3092\u8FFD\u52A0\u2026",
  "due-today": "\u4ECA\u65E5\u306B",
  "due-tomorrow": "\u660E\u65E5\u306B",
  "due-next-week": "1\u9031\u9593\u5F8C",
  "clear-due": "\u65E5\u4ED8\u3092\u524A\u9664",
  "badge.recurring": "\u7E70\u308A\u8FD4\u3057",
  "badge.habit": "\u7FD2\u6163",
  "badge.pending": "\u30AD\u30E5\u30FC\u5F85\u3061",
  "queue.remove": "\u30AD\u30E5\u30FC\u304B\u3089\u524A\u9664",
  "priority": "\u512A\u5148\u5EA6",
  "task-deleted": "\u30BF\u30B9\u30AF\u3092\u524A\u9664\u3057\u307E\u3057\u305F",
  "title-saved": "\u30BF\u30A4\u30C8\u30EB\u3092\u66F4\u65B0\u3057\u307E\u3057\u305F",
  "add-task": "\u30BF\u30B9\u30AF\u3092\u8FFD\u52A0\u2026",
  "settings.connected": "\u63A5\u7D9A\u6E08\u307F",
  "settings.disconnect-btn": "\u5207\u65AD\u3059\u308B",
  "settings.server-url": "\u30B5\u30FC\u30D0\u30FC\u30A2\u30C9\u30EC\u30B9",
  "settings.server-url-desc": "OpenTodo\u30B5\u30FC\u30D0\u30FC\uFF08\u4F8B\uFF1Atodo.example.com\uFF09",
  "settings.api-token": "API\u30C8\u30FC\u30AF\u30F3",
  "settings.api-token-desc": "\u8A2D\u5B9A \u2192 \u9023\u643A \u2192 API\u30C8\u30FC\u30AF\u30F3\u304B\u3089\u30D5\u30EB\u30A2\u30AF\u30BB\u30B9\u30C8\u30FC\u30AF\u30F3\u3092\u53D6\u5F97",
  "settings.connect": "\u63A5\u7D9A",
  "settings.connect-desc": "\u63A5\u7D9A\u3092\u30C6\u30B9\u30C8\u3057\u3066\u540C\u671F\u3092\u958B\u59CB\u3059\u308B",
  "settings.connect-btn": "\u63A5\u7D9A\u3059\u308B",
  "settings.allow-edit": "\u30BF\u30B9\u30AF\u3092\u7DE8\u96C6",
  "settings.allow-edit-desc": "\u30D6\u30ED\u30C3\u30AF\u5185\u306E\u30BF\u30A4\u30C8\u30EB\u7DE8\u96C6\u3001\u30C1\u30A7\u30C3\u30AF\u30DC\u30C3\u30AF\u30B9\u3001\u30B3\u30F3\u30C6\u30AD\u30B9\u30C8\u30E1\u30CB\u30E5\u30FC\u3001\u30B5\u30D6\u30BF\u30B9\u30AF\u30DC\u30BF\u30F3\u3002\u30AA\u30D5\u306E\u5834\u5408\u3001\u30BF\u30B9\u30AF\u3092\u30AF\u30EA\u30C3\u30AF\u3059\u308B\u3068 OpenTodo \u3067\u958B\u304D\u307E\u3059\u3002",
  "settings.inline-edit": "\u30A4\u30F3\u30E9\u30A4\u30F3\u7DE8\u96C6",
  "settings.inline-edit-desc": "\u30BF\u30A4\u30C8\u30EB\u307E\u305F\u306F\u30E1\u30BF\u30C7\u30FC\u30BF\u3092\u30AF\u30EA\u30C3\u30AF\u3059\u308B\u3068\u3001\u305D\u306E\u5834\u3067\u30BF\u30A4\u30C8\u30EB\u3092\u7DE8\u96C6\u3057\u307E\u3059\u3002\u30AA\u30D5\u306E\u5834\u5408\uFF1A\u30AF\u30EA\u30C3\u30AF\u3067\u30BF\u30B9\u30AF\u7DE8\u96C6\u30A6\u30A3\u30F3\u30C9\u30A6\u304C\u958B\u304D\u307E\u3059\uFF08\u300C\u30BF\u30B9\u30AF\u3092\u7DE8\u96C6\u300D\u3082\u30AA\u30D5\u306A\u3089\u30B5\u30FC\u30D0\u30FC\u4E0A\u306E\u30BF\u30B9\u30AF\u30DA\u30FC\u30B8\uFF09\u3002Ctrl/Cmd+\u30AF\u30EA\u30C3\u30AF\u306F\u5E38\u306B OpenTodo \u3067\u958B\u304D\u307E\u3059\u3002",
  "settings.allow-create": "\u30BF\u30B9\u30AF\u3092\u8FFD\u52A0",
  "settings.allow-create-desc": "\u30D6\u30ED\u30C3\u30AF\u4E0A\u90E8\u306E\u5165\u529B\u6B04\uFF08\u300C\u30BF\u30B9\u30AF\u3092\u8FFD\u52A0\u300D\u30B3\u30DE\u30F3\u30C9\u306F\u5F15\u304D\u7D9A\u304D\u5229\u7528\u3067\u304D\u307E\u3059\uFF09\u3002",
  "settings.show-meta": "\u30BF\u30B9\u30AF\u306E\u30E1\u30BF\u30C7\u30FC\u30BF",
  "settings.show-meta-desc": "\u30BF\u30A4\u30C8\u30EB\u306E\u4E0B\u306E\u65E5\u4ED8\u30FB\u512A\u5148\u5EA6\u30FB\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u30FB\u30E9\u30D9\u30EB\u30FB\u30D0\u30C3\u30B8\u306E\u884C\u3002",
  "settings.ribbon-icon": "\u30EA\u30DC\u30F3\u306E\u30A2\u30A4\u30B3\u30F3",
  "settings.ribbon-icon-desc": "\u30D6\u30ED\u30C3\u30AF\u30D3\u30EB\u30C0\u30FC\u3092\u958B\u304F\u30A2\u30A4\u30B3\u30F3\u3092\u30EA\u30DC\u30F3\u306B\u8868\u793A\u3057\u307E\u3059\uFF08\u30D6\u30ED\u30C3\u30AF\u3092\u4F5C\u6210\uFF09\u3002\u30AA\u30D5\u306B\u3057\u3066\u3082\u30B3\u30DE\u30F3\u30C9\u30D1\u30EC\u30C3\u30C8\u304B\u3089\u30B3\u30DE\u30F3\u30C9\u306F\u4F7F\u3048\u307E\u3059\u3002",
  "settings.poll-interval": "\u66F4\u65B0\u9593\u9694\uFF08\u79D2\uFF09",
  "settings.poll-interval-desc": "\u30B5\u30FC\u30D0\u30FC\u3092\u554F\u3044\u5408\u308F\u305B\u308B\u983B\u5EA6\u3002\u65E2\u5B9A\u306F 30\u3001\u6700\u5C0F 10\u3002",
  "settings.display-heading": "\u8868\u793A",
  "settings.queue-heading": "\u30AD\u30E5\u30FC\u5F85\u3061\u306E\u5909\u66F4",
  "settings.queue-pending-desc": "\u30B5\u30FC\u30D0\u30FC\u306B\u63A5\u7D9A\u3067\u304D\u306A\u3044\u9593\u306B\u4F5C\u6210\u307E\u305F\u306F\u7DE8\u96C6\u3055\u308C\u307E\u3057\u305F\u3002\u6B21\u306E\u540C\u671F\u304C\u6210\u529F\u3057\u305F\u3068\u304D\u306B\u9001\u4FE1\u3055\u308C\u307E\u3059\u3002",
  "settings.send-now": "\u4ECA\u3059\u3050\u9001\u4FE1",
  "offline-create": "\u30AA\u30D5\u30E9\u30A4\u30F3 - \u5909\u66F4\u3092\u4FDD\u5B58\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002\u63A5\u7D9A\u3092\u56DE\u5FA9\u3057\u3066\u518D\u8A66\u884C\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
  "change-queued": "\u30AA\u30D5\u30E9\u30A4\u30F3 - \u5909\u66F4\u306F\u6B21\u306E\u540C\u671F\u3067\u9001\u4FE1\u3055\u308C\u307E\u3059\u3002",
  "offline-cache": "\u30AA\u30D5\u30E9\u30A4\u30F3 - \u30AD\u30E3\u30C3\u30B7\u30E5\u306E\u30BF\u30B9\u30AF\u3092\u8868\u793A\u4E2D\u3002\u5909\u66F4\u306F\u518D\u63A5\u7D9A\u6642\u306B\u9001\u4FE1\u3055\u308C\u307E\u3059\u3002",
  "load-error-offline": "\u30AA\u30D5\u30E9\u30A4\u30F3 - \u30BF\u30B9\u30AF\u3092\u8AAD\u307F\u8FBC\u3081\u307E\u305B\u3093\u3067\u3057\u305F\u3002",
  "cancel": "\u30AD\u30E3\u30F3\u30BB\u30EB",
  "create": "\u4F5C\u6210",
  "subtask-of": "\u300C{title}\u300D\u306E\u30B5\u30D6\u30BF\u30B9\u30AF",
  "subtask-placeholder": "\u30BF\u30A4\u30C8\u30EB\u2026\uFF08@\u30E9\u30D9\u30EB p1 \u660E\u65E5 \u304C\u4F7F\u3048\u307E\u3059\uFF09",
  "subtask-project-ignored": "\u30B5\u30D6\u30BF\u30B9\u30AF\u306F\u89AA\u30BF\u30B9\u30AF\u306E\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306B\u6B8B\u308A\u307E\u3059: {name} \u306F\u7121\u8996\u3055\u308C\u307E\u3057\u305F",
  "command.refresh": "\u66F4\u65B0",
  "command.insert-block": "\u30D6\u30ED\u30C3\u30AF\u3092\u4F5C\u6210",
  "command.quick-add": "\u30BF\u30B9\u30AF\u3092\u8FFD\u52A0",
  "command.create-project": "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3092\u4F5C\u6210",
  "command.create-label": "\u30E9\u30D9\u30EB\u3092\u4F5C\u6210",
  "create-project.placeholder": "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u540D",
  "create-label.placeholder": "\u30E9\u30D9\u30EB\u540D",
  "name-modal.hint": "Enter \u3067\u4F5C\u6210 \xB7 Esc \u3067\u9589\u3058\u308B",
  "name-modal.quote": "\u540D\u524D\u306B\u5F15\u7528\u7B26\u306F\u4F7F\u3048\u307E\u305B\u3093",
  "quickadd.title": "\u30BF\u30B9\u30AF\u3092\u8FFD\u52A0",
  "quickadd.placeholder": "\u30BF\u30A4\u30C8\u30EB\u2026\uFF08#\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8 @\u30E9\u30D9\u30EB p1 \u660E\u65E5 \u5165\u529B\u53EF\uFF09",
  "quickadd.hint": "Enter \u3067\u4F5C\u6210 \xB7 Esc \u3067\u9589\u3058\u308B\u3002#\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3082\u65E5\u4ED8\u3082\u306A\u3044\u5834\u5408\u3001\u30BF\u30B9\u30AF\u306F\u53D7\u4FE1\u7BB1\u306B\u5165\u308A\u307E\u3059\u3002",
  "quickadd.inbox": "\u2192 \u53D7\u4FE1\u7BB1",
  "editor.title": "\u30BF\u30A4\u30C8\u30EB",
  "editor.due": "\u671F\u9650",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "\u65E5\u4ED8\u3092\u8A8D\u8B58\u3067\u304D\u307E\u305B\u3093 \u2014 \u671F\u9650\u306F\u5909\u66F4\u3055\u308C\u307E\u305B\u3093",
  "editor.pick-date": "\u65E5\u4ED8\u3092\u9078\u629E",
  "editor.project": "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8",
  "editor.no-project": "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306A\u3057",
  "editor.labels": "\u30E9\u30D9\u30EB",
  "editor.new-project": "+ \u65B0\u3057\u3044\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u2026",
  "editor.new-label": "+ \u65B0\u3057\u3044\u30E9\u30D9\u30EB\u2026",
  "editor.description": "\u8AAC\u660E",
  "editor.save": "\u4FDD\u5B58",
  "task-saved": "\u30BF\u30B9\u30AF\u3092\u66F4\u65B0\u3057\u307E\u3057\u305F",
  "editor.description-too-long": "\u8AAC\u660E\u304C\u9577\u3059\u304E\u307E\u3059\uFF1AOpenTodo \u306F\u6700\u5927 64 KB \u307E\u3067\u4FDD\u5B58\u3057\u307E\u3059\u3002",
  "connect-read-token": "\u3053\u306E API\u30C8\u30FC\u30AF\u30F3\u306F\u8AAD\u307F\u53D6\u308A\u5C02\u7528\u3067\u3059\uFF1A\u540C\u671F\u306B\u306F\u30D5\u30EB\u30A2\u30AF\u30BB\u30B9\u30C8\u30FC\u30AF\u30F3\u304C\u5FC5\u8981\u3067\u3059\uFF08\u8A2D\u5B9A \u2192 \u9023\u643A \u2192 API\u30C8\u30FC\u30AF\u30F3\uFF09\u3002",
  "command.not-configured": "OpenTodo: \u672A\u63A5\u7D9A \u2014 \u30D7\u30E9\u30B0\u30A4\u30F3\u306E\u8A2D\u5B9A",
  "builder.title": "\u30D6\u30ED\u30C3\u30AF\u3092\u4F5C\u6210",
  "builder.filter": "\u30D5\u30A3\u30EB\u30BF\u30FC",
  "builder.add-condition": "+ \u6761\u4EF6\u3092\u8FFD\u52A0",
  "builder.options": "\u30D6\u30ED\u30C3\u30AF\u306E\u30AA\u30D7\u30B7\u30E7\u30F3",
  "builder.code-preview": "\u30B3\u30FC\u30C9\u30D7\u30EC\u30D3\u30E5\u30FC",
  "builder.task-preview": "\u4E00\u81F4\u3059\u308B\u30BF\u30B9\u30AF",
  "builder.copy": "\u30B3\u30FC\u30C9\u3092\u30B3\u30D4\u30FC",
  "builder.copied": "\u30B3\u30FC\u30C9\u3092\u30AF\u30EA\u30C3\u30D7\u30DC\u30FC\u30C9\u306B\u30B3\u30D4\u30FC\u3057\u307E\u3057\u305F",
  "builder.no-match": "\u4E00\u81F4\u3059\u308B\u30BF\u30B9\u30AF\u306F\u3042\u308A\u307E\u305B\u3093",
  "builder.cancel": "\u30AD\u30E3\u30F3\u30BB\u30EB",
  "builder.insert": "\u633F\u5165",
  "builder.and": "\u304B\u3064",
  "builder.or": "\u307E\u305F\u306F",
  "builder.type.due": "\u671F\u65E5",
  "builder.type.deadline": "\u7DE0\u3081\u5207\u308A",
  "builder.type.created": "\u4F5C\u6210\u65E5",
  "builder.type.project": "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8",
  "builder.type.noproject": "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306A\u3057",
  "builder.type.nolabels": "\u30E9\u30D9\u30EB\u306A\u3057",
  "builder.type.label": "\u30E9\u30D9\u30EB",
  "builder.type.priority": "\u512A\u5148\u5EA6",
  "builder.type.keyword": "\u30AD\u30FC\u30EF\u30FC\u30C9",
  "builder.type.search": "\u691C\u7D22",
  "builder.type.energy": "\u30A8\u30CD\u30EB\u30AE\u30FC",
  "builder.type.section": "\u30BB\u30AF\u30B7\u30E7\u30F3",
  "builder.search-placeholder": "\u691C\u7D22\u30C6\u30AD\u30B9\u30C8\u2026",
  "builder.section-placeholder": "\u30BB\u30AF\u30B7\u30E7\u30F3\u540D\u2026",
  "builder.opt.subtasks": "\u30B5\u30D6\u30BF\u30B9\u30AF",
  "builder.opt.sections": "\u30BB\u30AF\u30B7\u30E7\u30F3",
  "builder.opt.show-completed": "\u5B8C\u4E86",
  "builder.opt.noinput": "\u5165\u529B\u6B04\u306A\u3057",
  "builder.opt.nometa": "\u30E1\u30BF\u30C7\u30FC\u30BF\u306A\u3057",
  "builder.opt.sort": "\u4E26\u3073\u66FF\u3048",
  "builder.opt.sort-default": "\u30C7\u30D5\u30A9\u30EB\u30C8",
  "builder.opt.sort-priority": "\u512A\u5148\u5EA6",
  "builder.opt.sort-due": "\u671F\u65E5",
  "builder.opt.sort-created": "\u4F5C\u6210\u65E5",
  "builder.opt.sort-title": "\u30BF\u30A4\u30C8\u30EB",
  "builder.opt.limit": "\u4E0A\u9650",
  "builder.opt.more": "\u3055\u3089\u306B\u8868\u793A"
};
var templates12 = {
  "show-more": (n) => `\u3055\u3089\u306B\u8868\u793A\uFF08${n}\uFF09`,
  "builder.match-count": (n) => `\u4E00\u81F4\u3059\u308B\u30BF\u30B9\u30AF ${n} \u4EF6`,
  "task-checkbox": (done) => done ? "\u30BF\u30B9\u30AF\u3092\u518D\u958B" : "\u30BF\u30B9\u30AF\u3092\u5B8C\u4E86\u306B\u3059\u308B",
  "parse-error": {
    "expected-name": "\u540D\u524D\u304C\u5FC5\u8981\u3067\u3059",
    "unterminated-quote": "\u5F15\u7528\u7B26\u304C\u9589\u3058\u3089\u308C\u3066\u3044\u307E\u305B\u3093",
    "unexpected-text": (pos) => `${pos} \u6587\u5B57\u76EE\u306B\u4E88\u671F\u3057\u306A\u3044\u30C6\u30AD\u30B9\u30C8`,
    "expected-closing-paren": "\u9589\u3058\u62EC\u5F27\u304C\u5FC5\u8981\u3067\u3059",
    "invalid-energy": (val) => `\u7121\u52B9\u306A\u30A8\u30CD\u30EB\u30AE\u30FC\u30EC\u30D9\u30EB: ${val}\uFF08deep\u3001medium\u3001low\uFF09`,
    "invalid-request-status": (val) => `\u7121\u52B9\u306A\u30EA\u30AF\u30A8\u30B9\u30C8\u306E\u72B6\u614B: ${val}\uFF08new\u3001open\u3001waiting\u3001resolved\u3001closed\uFF09`,
    "invalid-sector": (val) => `\u7121\u52B9\u306A\u30BB\u30AF\u30BF\u30FC: ${val}\uFF08this week\u3001next month\u30012026-W44\u30012026-11\u30012026-Q4\uFF09`,
    "unknown-term": (pos) => `${pos} \u6587\u5B57\u76EE\u306B\u4E0D\u660E\u306A\u7528\u8A9E`,
    "expected-date": (pos) => `${pos} \u6587\u5B57\u76EE\u306B\u65E5\u4ED8\u304C\u5FC5\u8981\u3067\u3059`,
    "invalid-comparison": (field) => `${field} \u306E\u6BD4\u8F03\u306F\u7121\u52B9\u3067\u3059: = \u306E\u307F\u4F7F\u7528\u3067\u304D\u307E\u3059`
  },
  "task-count": (open, done) => {
    let s = `${open}\u4EF6\u306E\u30BF\u30B9\u30AF`;
    if (done > 0) s += ` \xB7 ${done}\u4EF6\u5B8C\u4E86`;
    return s;
  },
  "render-error": (msg) => `\u8868\u793A\u30A8\u30E9\u30FC\uFF1A${msg}`,
  "filter-error": (msg) => `\u30D5\u30A3\u30EB\u30BF\u30FC\u30A8\u30E9\u30FC\uFF1A${msg}`,
  "task-created": (title) => `\u30BF\u30B9\u30AF\u3092\u4F5C\u6210\u3057\u307E\u3057\u305F\uFF1A${title}`,
  "name-modal.existing": (names) => `\u65E2\u5B58: ${names}`,
  "name-modal.exists": (name) => `\u300C${name}\u300D\u306F\u65E2\u306B\u3042\u308A\u307E\u3059`,
  "autocomplete.create": (name) => `+ \u300C${name}\u300D\u3092\u4F5C\u6210`,
  "project-created": (name) => `\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3092\u4F5C\u6210\u3057\u307E\u3057\u305F\uFF1A${name}`,
  "label-created": (name) => `\u30E9\u30D9\u30EB\u3092\u4F5C\u6210\u3057\u307E\u3057\u305F\uFF1A${name}`,
  "task-queued": (title) => `\u30AA\u30D5\u30E9\u30A4\u30F3\uFF1A${title} \u306F\u30AD\u30E5\u30FC\u306B\u5165\u308A\u307E\u3057\u305F\u3002\u63A5\u7D9A\u304C\u623B\u308B\u3068\u4F5C\u6210\u3055\u308C\u307E\u3059`,
  "outbox-flushed": (n) => `\u30AD\u30E5\u30FC\u306E\u5909\u66F4 ${n} \u4EF6\u3092\u9001\u4FE1\u3057\u307E\u3057\u305F`,
  "outbox-dropped": (title, msg) => `\u30AD\u30E5\u30FC\u306E\u5909\u66F4\u3092\u7834\u68C4\u3057\u307E\u3057\u305F\uFF1A${title} (${msg})`,
  "queue.removed": (title) => `\u30AD\u30E5\u30FC\u304B\u3089\u524A\u9664\u3057\u307E\u3057\u305F\uFF1A${title}`,
  "settings.queue-pending": (n) => `\u9001\u4FE1\u5F85\u3061\u306E\u5909\u66F4 ${n} \u4EF6`,
  "create-failed": (msg) => `\u4F5C\u6210\u306B\u5931\u6557\u3057\u307E\u3057\u305F\uFF1A${msg}`,
  "update-failed": (msg) => `\u66F4\u65B0\u306B\u5931\u6557\u3057\u307E\u3057\u305F\uFF1A${msg}`,
  "delete-confirm": (title) => `\u300C${title}\u300D\u3092\u524A\u9664\u3057\u307E\u3059\u304B\uFF1F`,
  "connect-failed": (msg) => `\u63A5\u7D9A\u306B\u5931\u6557\u3057\u307E\u3057\u305F\uFF1A${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes\uFF1A\u63A5\u7D9A\u306B\u5931\u6557\u3057\u307E\u3057\u305F \u2014 ${msg}`,
  "load-error": (msg) => `\u30BF\u30B9\u30AF\u3092\u8AAD\u307F\u8FBC\u3081\u307E\u305B\u3093\u3067\u3057\u305F\uFF1A${msg}`,
  "connected": (version) => `OpenTodo ${version} \u306B\u63A5\u7D9A\u3057\u307E\u3057\u305F`,
  "settings.connected-desc": (url, user, version) => version ? `${url} \u306B ${user} \u3068\u3057\u3066\u63A5\u7D9A\u6E08\u307F \xB7 OpenTodo ${version}` : `${url} \u306B ${user} \u3068\u3057\u3066\u63A5\u7D9A\u6E08\u307F`,
  "credits.made-by": () => " \u4F5C\u8005\uFF1A",
  "credits.report-bug": () => ({
    before: "",
    linkText: "\u30D0\u30B0\u3092\u5831\u544A",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "\u65B0\u6A5F\u80FD\u3092\u30EA\u30AF\u30A8\u30B9\u30C8",
    after: ""
  })
};

// src/i18n/zh-TW.ts
var strings13 = {
  "loading": "\u8F09\u5165\u4E2D\u2026",
  "empty": "\u6C92\u6709\u7B26\u5408\u6B64\u7BE9\u9078\u689D\u4EF6\u7684\u4EFB\u52D9\u3002",
  "not-connected": "\u5C1A\u672A\u9023\u7DDA\uFF1A\u8ACB\u5728\u6B64\u5916\u639B\u7A0B\u5F0F\u7684\u8A2D\u5B9A\u4E2D\u586B\u5BEB\u4F3A\u670D\u5668\u4F4D\u5740\u8207 API \u6B0A\u6756\u3002",
  "retry": "\u91CD\u8A66",
  "open-settings": "\u9023\u7DDA",
  "refresh": "\u91CD\u65B0\u6574\u7406",
  "edit-task": "\u7DE8\u8F2F\u4EFB\u52D9\u2026",
  "view-on-server": "\u5728\u4F3A\u670D\u5668\u4E0A\u6AA2\u8996",
  "delete-task": "\u522A\u9664\u4EFB\u52D9",
  "add-subtask": "\u65B0\u589E\u5B50\u4EFB\u52D9\u2026",
  "due-today": "\u8A2D\u70BA\u4ECA\u5929",
  "due-tomorrow": "\u8A2D\u70BA\u660E\u5929",
  "due-next-week": "\u4E00\u9031\u5F8C",
  "clear-due": "\u79FB\u9664\u65E5\u671F",
  "badge.recurring": "\u91CD\u8907",
  "badge.habit": "\u7FD2\u6163",
  "badge.pending": "\u4F47\u5217\u4E2D",
  "queue.remove": "\u5F9E\u4F47\u5217\u79FB\u9664",
  "priority": "\u512A\u5148\u9806\u5E8F",
  "task-deleted": "\u5DF2\u522A\u9664\u4EFB\u52D9",
  "title-saved": "\u5DF2\u66F4\u65B0\u6A19\u984C",
  "add-task": "\u65B0\u589E\u4EFB\u52D9\u2026",
  "settings.connected": "\u5DF2\u9023\u7DDA",
  "settings.disconnect-btn": "\u4E2D\u65B7\u9023\u7DDA",
  "settings.server-url": "\u4F3A\u670D\u5668\u4F4D\u5740",
  "settings.server-url-desc": "\u60A8\u7684 OpenTodo \u4F3A\u670D\u5668\uFF08\u4F8B\u5982 todo.example.com\uFF09",
  "settings.api-token": "API \u6B0A\u6756",
  "settings.api-token-desc": "\u5F9E\u8A2D\u5B9A \u2192 \u6574\u5408 \u2192 API \u6B0A\u6756\u53D6\u5F97\u5B8C\u6574\u5B58\u53D6\u6B0A\u6756",
  "settings.connect": "\u9023\u7DDA",
  "settings.connect-desc": "\u6E2C\u8A66\u9023\u7DDA\u4E26\u958B\u59CB\u540C\u6B65",
  "settings.connect-btn": "\u9023\u7DDA",
  "settings.allow-edit": "\u7DE8\u8F2F\u4EFB\u52D9",
  "settings.allow-edit-desc": "\u5728\u5340\u584A\u4E2D\u7DE8\u8F2F\u6A19\u984C\u3001\u6838\u53D6\u65B9\u584A\u3001\u53F3\u9375\u9078\u55AE\u8207\u5B50\u4EFB\u52D9\u6309\u9215\u3002\u95DC\u9589\u6642\uFF0C\u9EDE\u64CA\u4EFB\u52D9\u6703\u5728 OpenTodo \u4E2D\u958B\u555F\u8A72\u4EFB\u52D9\u3002",
  "settings.inline-edit": "\u5C31\u5730\u7DE8\u8F2F",
  "settings.inline-edit-desc": "\u9EDE\u64CA\u6A19\u984C\u6216\u4E2D\u7E7C\u8CC7\u6599\u6703\u5C31\u5730\u7DE8\u8F2F\u6A19\u984C\u3002\u95DC\u9589\u6642\uFF0C\u9EDE\u64CA\u6703\u958B\u555F\u4EFB\u52D9\u7DE8\u8F2F\u8996\u7A97\uFF08\u82E5\u300C\u7DE8\u8F2F\u4EFB\u52D9\u300D\u4E5F\u95DC\u9589\uFF0C\u5247\u958B\u555F\u4F3A\u670D\u5668\u4E0A\u7684\u4EFB\u52D9\u9801\u9762\uFF09\u3002Ctrl/Cmd+\u9EDE\u64CA\u4E00\u5F8B\u5728 OpenTodo \u4E2D\u958B\u555F\u4EFB\u52D9\u3002",
  "settings.allow-create": "\u65B0\u589E\u4EFB\u52D9",
  "settings.allow-create-desc": "\u5340\u584A\u4E0A\u65B9\u7684\u8F38\u5165\u6B04\u4F4D\uFF08\u300C\u65B0\u589E\u4EFB\u52D9\u300D\u6307\u4EE4\u4ECD\u53EF\u4F7F\u7528\uFF09\u3002",
  "settings.show-meta": "\u4EFB\u52D9\u4E2D\u7E7C\u8CC7\u6599",
  "settings.show-meta-desc": "\u6A19\u984C\u4E0B\u65B9\u7684\u65E5\u671F\u3001\u512A\u5148\u9806\u5E8F\u3001\u5C08\u6848\u3001\u6A19\u7C64\u8207\u5FBD\u7AE0\u5217\u3002",
  "settings.ribbon-icon": "\u5074\u908A\u6B04\u5716\u793A",
  "settings.ribbon-icon-desc": "\u5728\u5074\u908A\u6B04\u986F\u793A\u958B\u555F\u5340\u584A\u7522\u751F\u5668\u7684\u5716\u793A\uFF08\u5EFA\u7ACB\u5340\u584A\uFF09\u3002\u95DC\u9589\u5F8C\uFF0C\u6307\u4EE4\u4ECD\u53EF\u5F9E\u6307\u4EE4\u9762\u677F\u4F7F\u7528\u3002",
  "settings.poll-interval": "\u66F4\u65B0\u9593\u9694\uFF08\u79D2\uFF09",
  "settings.poll-interval-desc": "\u67E5\u8A62\u4F3A\u670D\u5668\u7684\u983B\u7387\u3002\u9810\u8A2D 30\uFF0C\u6700\u5C0F 10\u3002",
  "settings.display-heading": "\u986F\u793A",
  "settings.queue-heading": "\u4F47\u5217\u4E2D\u7684\u8B8A\u66F4",
  "settings.queue-pending-desc": "\u5728\u4F3A\u670D\u5668\u7121\u6CD5\u9023\u7DDA\u6642\u5EFA\u7ACB\u6216\u7DE8\u8F2F\u3002\u4E0B\u4E00\u6B21\u540C\u6B65\u6210\u529F\u6642\u6703\u50B3\u9001\u3002",
  "settings.send-now": "\u7ACB\u5373\u50B3\u9001",
  "offline-create": "\u96E2\u7DDA - \u7121\u6CD5\u5132\u5B58\u8B8A\u66F4\u3002\u8ACB\u91CD\u65B0\u9023\u7DDA\u5F8C\u518D\u8A66\u4E00\u6B21\u3002",
  "change-queued": "\u96E2\u7DDA - \u8B8A\u66F4\u6703\u5728\u4E0B\u6B21\u540C\u6B65\u6642\u50B3\u9001\u3002",
  "offline-cache": "\u96E2\u7DDA - \u986F\u793A\u5FEB\u53D6\u7684\u4EFB\u52D9\uFF0C\u8B8A\u66F4\u6703\u5728\u91CD\u65B0\u9023\u7DDA\u5F8C\u50B3\u9001\u3002",
  "load-error-offline": "\u96E2\u7DDA - \u7121\u6CD5\u8F09\u5165\u4EFB\u52D9\u3002",
  "cancel": "\u53D6\u6D88",
  "create": "\u5EFA\u7ACB",
  "subtask-of": "\u300C{title}\u300D\u7684\u5B50\u4EFB\u52D9",
  "subtask-placeholder": "\u6A19\u984C\u2026\uFF08\u53EF\u7528 @\u6A19\u7C64 p1 \u660E\u5929\uFF09",
  "subtask-project-ignored": "\u5B50\u4EFB\u52D9\u6703\u7559\u5728\u4E0A\u5C64\u4EFB\u52D9\u7684\u5C08\u6848\u4E2D\uFF1A{name} \u5DF2\u5FFD\u7565",
  "command.refresh": "\u91CD\u65B0\u6574\u7406",
  "command.insert-block": "\u5EFA\u7ACB\u5340\u584A",
  "command.quick-add": "\u65B0\u589E\u4EFB\u52D9",
  "command.create-project": "\u5EFA\u7ACB\u5C08\u6848",
  "command.create-label": "\u5EFA\u7ACB\u6A19\u7C64",
  "create-project.placeholder": "\u5C08\u6848\u540D\u7A31",
  "create-label.placeholder": "\u6A19\u7C64\u540D\u7A31",
  "name-modal.hint": "Enter \u5EFA\u7ACB \xB7 Esc \u95DC\u9589",
  "name-modal.quote": "\u540D\u7A31\u4E0D\u80FD\u5305\u542B\u5F15\u865F",
  "quickadd.title": "\u65B0\u589E\u4EFB\u52D9",
  "quickadd.placeholder": "\u6A19\u984C\u2026\uFF08\u53EF\u8F38\u5165 #\u5C08\u6848 @\u6A19\u7C64 p1 \u660E\u5929\uFF09",
  "quickadd.hint": "Enter \u5EFA\u7ACB \xB7 Esc \u95DC\u9589\u3002\u6C92\u6709 #\u5C08\u6848\u6216\u65E5\u671F\u6642\uFF0C\u4EFB\u52D9\u6703\u9032\u5230\u6536\u4EF6\u5323\u3002",
  "quickadd.inbox": "\u2192 \u6536\u4EF6\u5323",
  "editor.title": "\u6A19\u984C",
  "editor.due": "\u5230\u671F\u65E5",
  "editor.due-placeholder": "2027-01-15, 15:30\u2026",
  "editor.due-invalid": "\u7121\u6CD5\u8FA8\u8B58\u65E5\u671F \u2014 \u5230\u671F\u65E5\u4E0D\u6703\u8B8A\u66F4",
  "editor.pick-date": "\u9078\u64C7\u65E5\u671F",
  "editor.project": "\u5C08\u6848",
  "editor.no-project": "\u7121\u5C08\u6848",
  "editor.labels": "\u6A19\u7C64",
  "editor.new-project": "+ \u65B0\u5C08\u6848\u2026",
  "editor.new-label": "+ \u65B0\u6A19\u7C64\u2026",
  "editor.description": "\u63CF\u8FF0",
  "editor.save": "\u5132\u5B58",
  "task-saved": "\u5DF2\u66F4\u65B0\u4EFB\u52D9",
  "editor.description-too-long": "\u8AAA\u660E\u592A\u9577\uFF1AOpenTodo \u6700\u591A\u5132\u5B58 64 KB\u3002",
  "connect-read-token": "\u6B64 API \u6B0A\u6756\u70BA\u552F\u8B80\uFF1A\u540C\u6B65\u9700\u8981\u5B8C\u6574\u5B58\u53D6\u6B0A\u6756\uFF08\u8A2D\u5B9A \u2192 \u6574\u5408 \u2192 API \u6B0A\u6756\uFF09\u3002",
  "command.not-configured": "OpenTodo\uFF1A\u672A\u9023\u7DDA \u2014 \u5916\u639B\u8A2D\u5B9A",
  "builder.title": "\u5EFA\u7ACB\u5340\u584A",
  "builder.filter": "\u7BE9\u9078\u5668",
  "builder.add-condition": "+ \u65B0\u589E\u689D\u4EF6",
  "builder.options": "\u5340\u584A\u9078\u9805",
  "builder.code-preview": "\u7A0B\u5F0F\u78BC\u9810\u89BD",
  "builder.task-preview": "\u7B26\u5408\u7684\u4EFB\u52D9",
  "builder.copy": "\u8907\u88FD\u7A0B\u5F0F\u78BC",
  "builder.copied": "\u7A0B\u5F0F\u78BC\u5DF2\u8907\u88FD\u5230\u526A\u8CBC\u7C3F",
  "builder.no-match": "\u6C92\u6709\u7B26\u5408\u7684\u4EFB\u52D9",
  "builder.cancel": "\u53D6\u6D88",
  "builder.insert": "\u63D2\u5165",
  "builder.and": "\u4E14",
  "builder.or": "\u6216",
  "builder.type.due": "\u5230\u671F\u65E5",
  "builder.type.deadline": "\u622A\u6B62\u65E5",
  "builder.type.created": "\u5EFA\u7ACB\u65BC",
  "builder.type.project": "\u5C08\u6848",
  "builder.type.noproject": "\u7121\u5C08\u6848",
  "builder.type.nolabels": "\u7121\u6A19\u7C64",
  "builder.type.label": "\u6A19\u7C64",
  "builder.type.priority": "\u512A\u5148\u9806\u5E8F",
  "builder.type.keyword": "\u95DC\u9375\u5B57",
  "builder.type.search": "\u641C\u5C0B",
  "builder.type.energy": "\u7CBE\u529B",
  "builder.type.section": "\u5340\u6BB5",
  "builder.search-placeholder": "\u641C\u5C0B\u6587\u5B57\u2026",
  "builder.section-placeholder": "\u5340\u6BB5\u540D\u7A31\u2026",
  "builder.opt.subtasks": "\u5B50\u4EFB\u52D9",
  "builder.opt.sections": "\u5340\u6BB5",
  "builder.opt.show-completed": "\u5DF2\u5B8C\u6210",
  "builder.opt.noinput": "\u7121\u8F38\u5165\u6B04",
  "builder.opt.nometa": "\u4E0D\u986F\u793A\u4E2D\u7E7C\u8CC7\u6599",
  "builder.opt.sort": "\u6392\u5E8F",
  "builder.opt.sort-default": "\u9810\u8A2D",
  "builder.opt.sort-priority": "\u512A\u5148\u9806\u5E8F",
  "builder.opt.sort-due": "\u5230\u671F\u65E5",
  "builder.opt.sort-created": "\u5EFA\u7ACB\u65E5",
  "builder.opt.sort-title": "\u6A19\u984C",
  "builder.opt.limit": "\u4E0A\u9650",
  "builder.opt.more": "\u986F\u793A\u66F4\u591A"
};
var templates13 = {
  "show-more": (n) => `\u986F\u793A\u66F4\u591A\uFF08${n}\uFF09`,
  "builder.match-count": (n) => `${n} \u500B\u7B26\u5408\u7684\u4EFB\u52D9`,
  "task-checkbox": (done) => done ? "\u91CD\u65B0\u958B\u555F\u4EFB\u52D9" : "\u5C07\u4EFB\u52D9\u6A19\u8A18\u70BA\u5B8C\u6210",
  "parse-error": {
    "expected-name": "\u9810\u671F\u540D\u7A31",
    "unterminated-quote": "\u5F15\u865F\u672A\u9589\u5408",
    "unexpected-text": (pos) => `\u4F4D\u7F6E ${pos} \u6709\u975E\u9810\u671F\u7684\u6587\u5B57`,
    "expected-closing-paren": "\u9810\u671F\u53F3\u62EC\u865F",
    "invalid-energy": (val) => `\u7121\u6548\u7684\u7CBE\u529B\u7B49\u7D1A\uFF1A${val}\uFF08deep\u3001medium\u3001low\uFF09`,
    "invalid-request-status": (val) => `\u7121\u6548\u7684\u8ACB\u6C42\u72C0\u614B\uFF1A${val}\uFF08new\u3001open\u3001waiting\u3001resolved\u3001closed\uFF09`,
    "invalid-sector": (val) => `\u7121\u6548\u7684\u6642\u6BB5\uFF1A${val}\uFF08this week\u3001next month\u30012026-W44\u30012026-11\u30012026-Q4\uFF09`,
    "unknown-term": (pos) => `\u4F4D\u7F6E ${pos} \u6709\u672A\u77E5\u8A5E\u5F59`,
    "expected-date": (pos) => `\u4F4D\u7F6E ${pos} \u9810\u671F\u65E5\u671F\u503C`,
    "invalid-comparison": (field) => `${field} \u7684\u6BD4\u8F03\u7121\u6548\uFF1A\u53EA\u63A5\u53D7 =`
  },
  "task-count": (open, done) => {
    let s = `${open} \u500B\u4EFB\u52D9`;
    if (done > 0) s += ` \xB7 ${done} \u500B\u5DF2\u5B8C\u6210`;
    return s;
  },
  "render-error": (msg) => `\u986F\u793A\u932F\u8AA4\uFF1A${msg}`,
  "filter-error": (msg) => `\u7BE9\u9078\u932F\u8AA4\uFF1A${msg}`,
  "task-created": (title) => `\u5DF2\u5EFA\u7ACB\u4EFB\u52D9\uFF1A${title}`,
  "name-modal.existing": (names) => `\u73FE\u6709\uFF1A${names}`,
  "name-modal.exists": (name) => `\u300C${name}\u300D\u5DF2\u5B58\u5728`,
  "autocomplete.create": (name) => `+ \u5EFA\u7ACB\u300C${name}\u300D`,
  "project-created": (name) => `\u5DF2\u5EFA\u7ACB\u5C08\u6848\uFF1A${name}`,
  "label-created": (name) => `\u5DF2\u5EFA\u7ACB\u6A19\u7C64\uFF1A${name}`,
  "task-queued": (title) => `\u96E2\u7DDA\uFF1A\u5DF2\u5C07 ${title} \u52A0\u5165\u4F47\u5217\uFF0C\u9023\u7DDA\u6062\u5FA9\u5F8C\u6703\u5EFA\u7ACB`,
  "outbox-flushed": (n) => `\u5DF2\u50B3\u9001\u4F47\u5217\u4E2D\u7684 ${n} \u500B\u8B8A\u66F4`,
  "outbox-dropped": (title, msg) => `\u5DF2\u6368\u68C4\u4F47\u5217\u4E2D\u7684\u8B8A\u66F4\uFF1A${title} (${msg})`,
  "queue.removed": (title) => `\u5DF2\u5F9E\u4F47\u5217\u79FB\u9664\uFF1A${title}`,
  "settings.queue-pending": (n) => `\u6709 ${n} \u500B\u8B8A\u66F4\u5F85\u50B3\u9001`,
  "create-failed": (msg) => `\u5EFA\u7ACB\u5931\u6557\uFF1A${msg}`,
  "update-failed": (msg) => `\u66F4\u65B0\u5931\u6557\uFF1A${msg}`,
  "delete-confirm": (title) => `\u522A\u9664\u300C${title}\u300D\uFF1F`,
  "connect-failed": (msg) => `\u9023\u7DDA\u5931\u6557\uFF1A${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes\uFF1A\u9023\u7DDA\u5931\u6557 \u2014 ${msg}`,
  "load-error": (msg) => `\u7121\u6CD5\u8F09\u5165\u4EFB\u52D9\uFF1A${msg}`,
  "connected": (version) => `\u5DF2\u9023\u7DDA\u81F3 OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => version ? `\u5DF2\u9023\u7DDA\u81F3 ${url}\uFF0C\u4F7F\u7528\u8005 ${user} \xB7 OpenTodo ${version}` : `\u5DF2\u9023\u7DDA\u81F3 ${url}\uFF0C\u4F7F\u7528\u8005 ${user}`,
  "credits.made-by": () => " \u4F5C\u8005\uFF1A",
  "credits.report-bug": () => ({
    before: "",
    linkText: "\u56DE\u5831\u932F\u8AA4",
    after: " \xB7 "
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "\u5EFA\u8B70\u65B0\u529F\u80FD",
    after: ""
  })
};

// src/i18n/index.ts
var locales = {
  fr: { strings, templates },
  en: { strings: strings2, templates: templates2 },
  de: { strings: strings3, templates: templates3 },
  es: { strings: strings4, templates: templates4 },
  it: { strings: strings5, templates: templates5 },
  nl: { strings: strings6, templates: templates6 },
  pl: { strings: strings7, templates: templates7 },
  pt: { strings: strings8, templates: templates8 },
  tr: { strings: strings9, templates: templates9 },
  ru: { strings: strings10, templates: templates10 },
  ro: { strings: strings11, templates: templates11 },
  ja: { strings: strings12, templates: templates12 },
  "zh-TW": { strings: strings13, templates: templates13 }
};
var loc = locales.en;
function localeKey(tag) {
  const full = tag.toLowerCase();
  if (!full.startsWith("zh")) return full.slice(0, 2);
  return /-(hant|tw|hk|mo)/.test(full) ? "zh-TW" : "en";
}
function detectLang() {
  return localeKey(import_obsidian2.moment.locale());
}
function setLocale() {
  const lang = detectLang();
  loc = locales[lang] ?? locales.en;
}
function t(key) {
  return loc.strings[key];
}
function tf(key) {
  return loc.templates[key];
}
function tp(key) {
  return loc.templates["parse-error"][key];
}

// src/filter/parser.ts
var KEYWORD_SPELLINGS = {
  overdue: ["overdue", "en retard"],
  today: ["today", "aujourd'hui"],
  tomorrow: ["tomorrow", "demain"],
  someday: ["someday", "un jour", "un de ces jours"],
  deferred: ["deferred", "report\xE9"],
  evening: ["evening", "soir"],
  morning: ["morning", "matin"],
  afternoon: ["afternoon", "apr\xE8s-midi"],
  blocked: ["blocked", "bloqu\xE9"],
  unblocked: ["unblocked", "d\xE9bloqu\xE9"],
  available: ["available", "disponible"],
  assigned: ["assigned", "assign\xE9"],
  unassigned: ["unassigned", "non assign\xE9"],
  habit: ["habit", "habitude"],
  recurring: ["recurring", "r\xE9current"],
  subtask: ["subtask", "sous-t\xE2che"],
  "has subtasks": ["has subtasks", "avec sous-t\xE2che"],
  completed: ["completed", "termin\xE9"],
  open: ["open", "ouvert"],
  origin: ["origin", "origine"],
  notes: ["notes", "note"],
  energy: ["energy", "\xE9nergie"],
  sector: ["sector", "secteur"],
  // No French word: "reporté" is already `deferred` (a start date after today).
  carried: ["carried"],
  billable: ["billable", "facturable"],
  request: ["request", "demande"],
  area: ["area", "domaine"],
  // `tracked` and `tracked occurrence` are read by their own branch in
  // parseAtom (they take an optional duration): the names live here so
  // KeywordName carries them and evalKeyword stays exhaustive, and the
  // branch reads its spellings from this table too (R21).
  tracked: ["tracked", "suivi"],
  "tracked occurrence": ["tracked occurrence"]
};
var NO_FIELD_SPELLINGS = {
  date: ["no date", "sans date"],
  time: ["no time", "sans heure"],
  deadline: ["no deadline", "sans \xE9ch\xE9ance"],
  start: ["no start"],
  project: ["no project", "sans projet"],
  labels: ["no labels", "sans \xE9tiquette"],
  estimate: ["no estimate", "sans estimation"],
  subtasks: ["no subtasks", "sans sous-t\xE2che"],
  origin: ["no origin", "sans origine"],
  notes: ["no notes", "sans note"],
  energy: ["no energy", "sans \xE9nergie"],
  sector: ["no sector", "sans secteur"],
  section: ["no section", "sans section"]
};
var KEYWORD_ENTRIES = [
  ...Object.keys(KEYWORD_SPELLINGS).flatMap(
    (name) => KEYWORD_SPELLINGS[name].map((spelling) => ({ spelling, node: { type: "keyword", name } }))
  ),
  ...Object.keys(NO_FIELD_SPELLINGS).flatMap(
    (field) => NO_FIELD_SPELLINGS[field].map((spelling) => ({ spelling, node: { type: "noField", field } }))
  )
];
var MULTI_WORD_KEYWORDS = KEYWORD_ENTRIES.filter((e) => e.spelling.includes(" ")).sort(
  (a, b) => b.spelling.length - a.spelling.length
);
var TRACKED_SPELLINGS = [
  ...KEYWORD_SPELLINGS["tracked occurrence"].map((spelling) => ({ spelling, occurrence: true })),
  ...KEYWORD_SPELLINGS.tracked.map((spelling) => ({ spelling, occurrence: false }))
].sort((a, b) => b.spelling.length - a.spelling.length);
var SINGLE_WORD_KEYWORDS = KEYWORD_ENTRIES.filter((e) => !e.spelling.includes(" "));
var COMPARE_FIELDS = /* @__PURE__ */ new Set(["due", "created", "deadline", "start", "completed"]);
function noFieldValuesFor(fields) {
  const values = {};
  for (const field of fields) {
    for (const spelling of NO_FIELD_SPELLINGS[field]) values[spelling] = field;
  }
  return values;
}
var NO_FIELD_VALUES = {
  due: noFieldValuesFor(["date", "time"]),
  deadline: noFieldValuesFor(["deadline"]),
  start: noFieldValuesFor(["start"])
};
var SOMEDAY_VALUES = KEYWORD_SPELLINGS.someday;
var ParseError = class extends Error {
  constructor(message, position) {
    super(message);
    this.position = position;
    this.name = "ParseError";
  }
  position;
};
var TokenStream = class {
  constructor(input) {
    this.input = input;
  }
  input;
  pos = 0;
  skipWhitespace() {
    while (this.pos < this.input.length && /\s/.test(this.input[this.pos])) {
      this.pos++;
    }
  }
  peek() {
    this.skipWhitespace();
    return this.input[this.pos];
  }
  match(s) {
    this.skipWhitespace();
    if (this.input.substring(this.pos, this.pos + s.length).toLowerCase() === s.toLowerCase()) {
      this.pos += s.length;
      return true;
    }
    return false;
  }
  matchWord(word) {
    this.skipWhitespace();
    const remaining = this.input.substring(this.pos).toLowerCase();
    if (remaining.startsWith(word.toLowerCase())) {
      const nextChar = this.input[this.pos + word.length];
      if (!nextChar || /[\s&|!()=<>]/.test(nextChar)) {
        this.pos += word.length;
        return true;
      }
    }
    return false;
  }
  readName() {
    this.skipWhitespace();
    if (this.pos < this.input.length && this.input[this.pos] === '"') {
      return this.readQuotedName();
    }
    const start = this.pos;
    while (this.pos < this.input.length && !/[\s"&|!()=<>]/.test(this.input[this.pos])) {
      this.pos++;
    }
    if (this.pos === start) {
      throw new ParseError(tp("expected-name"), this.pos + 1);
    }
    return this.input.substring(start, this.pos);
  }
  /**
   * Reads a name that may contain spaces (for `section:…`, `search:…`),
   * up to a term boundary (&, |, !, parens, comparison chars) or end of
   * input. Quoted names are still supported.
   */
  readMultiWordName() {
    this.skipWhitespace();
    if (this.pos < this.input.length && this.input[this.pos] === '"') {
      return this.readQuotedName();
    }
    const start = this.pos;
    while (this.pos < this.input.length && !/[&|!()=<>]/.test(this.input[this.pos]) && this.input[this.pos] !== "\n" && this.input[this.pos] !== "\r") {
      this.pos++;
    }
    const result = this.input.substring(start, this.pos).trim();
    if (!result) {
      throw new ParseError(tp("expected-name"), this.pos + 1);
    }
    return result;
  }
  readQuotedName() {
    this.pos++;
    let result = "";
    while (this.pos < this.input.length) {
      const ch = this.input[this.pos];
      if (ch === "\\") {
        this.pos++;
        if (this.pos < this.input.length) {
          result += this.input[this.pos];
          this.pos++;
        }
      } else if (ch === '"') {
        this.pos++;
        return result;
      } else {
        result += ch;
        this.pos++;
      }
    }
    throw new ParseError(tp("unterminated-quote"), this.pos + 1);
  }
  /**
   * Whether what follows the current position continues the conjunction
   * (`and`), and consumes the separator. Two ways: an explicit `&`, or a
   * line break between two terms: the block's filter can be laid out one
   * condition per line, the way the block options already are. A line that
   * starts with `|` (or a closing paren, or nothing) is left to the caller,
   * so `a\n| b` keeps being an OR.
   */
  termBoundaryAnd() {
    let crossedLine = false;
    while (this.pos < this.input.length && /\s/.test(this.input[this.pos])) {
      if (this.input[this.pos] === "\n" || this.input[this.pos] === "\r") crossedLine = true;
      this.pos++;
    }
    if (this.input[this.pos] === "&") {
      this.pos++;
      return true;
    }
    const next = this.input[this.pos];
    return crossedLine && next !== void 0 && next !== "|" && next !== ")";
  }
  atEnd() {
    this.skipWhitespace();
    return this.pos >= this.input.length;
  }
  remaining() {
    return this.input.substring(this.pos);
  }
};
function parseFilter(input) {
  const trimmed = input.trim();
  if (trimmed === "") return { type: "all" };
  const stream = new TokenStream(trimmed);
  const node = parseOr(stream);
  if (!stream.atEnd()) {
    throw new ParseError(tp("unexpected-text")(stream.pos + 1), stream.pos + 1);
  }
  return node;
}
function parseOr(s) {
  let left = parseAnd(s);
  while (s.match("|")) {
    const right = parseAnd(s);
    left = { type: "or", left, right };
  }
  return left;
}
function parseAnd(s) {
  let left = parseUnary(s);
  while (s.termBoundaryAnd()) {
    const right = parseUnary(s);
    left = { type: "and", left, right };
  }
  return left;
}
function parseUnary(s) {
  if (s.match("!")) {
    const child = parseUnary(s);
    return { type: "not", child };
  }
  if (s.match("(")) {
    const node = parseOr(s);
    if (!s.match(")")) {
      throw new ParseError(tp("expected-closing-paren"), s.pos + 1);
    }
    return node;
  }
  return parseAtom(s);
}
function parseAtom(s) {
  s.skipWhitespace();
  {
    const savedPos = s.pos;
    const head = TRACKED_SPELLINGS.find((e) => s.matchWord(e.spelling));
    if (head) {
      const occurrence = head.occurrence || s.matchWord("occurrence");
      const afterKeyword = s.pos;
      s.skipWhitespace();
      const op = tryReadOp(s);
      if (op) {
        const minutes = readDurationMinutes(s);
        if (minutes !== null) return { type: "tracked", occurrence, op, minutes };
      }
      s.pos = afterKeyword;
      return { type: "keyword", name: occurrence ? "tracked occurrence" : "tracked" };
    }
    s.pos = savedPos;
  }
  for (const { spelling, node } of MULTI_WORD_KEYWORDS) {
    if (s.matchWord(spelling)) return { ...node };
  }
  for (const field of COMPARE_FIELDS) {
    const savedPos = s.pos;
    if (s.matchWord(field)) {
      s.skipWhitespace();
      const op = tryReadOp(s);
      if (op) {
        const noField2 = op === "=" ? readNoFieldValue(s, field) : null;
        if (noField2) return { type: "noField", field: noField2 };
        if (op === "=" && field === "start" && matchSomedayValue(s)) {
          return { type: "keyword", name: "someday" };
        }
        const value = readDateValue(s);
        return { type: "comparison", field, op, value };
      }
      s.pos = savedPos;
    }
  }
  {
    const savedPos = s.pos;
    if (s.matchWord("priority")) {
      s.skipWhitespace();
      const op = tryReadOp(s);
      if (op === "=") {
        const value = readPriorityValue(s);
        if (value !== null) return { type: "priority", value };
      } else if (op) {
        throw new ParseError(tp("invalid-comparison")("priority"), savedPos + 1);
      }
      s.pos = savedPos;
    }
  }
  for (const field of ["assignee", "assigned", "assign\xE9"]) {
    const savedPos = s.pos;
    if (s.matchWord(field)) {
      s.skipWhitespace();
      if (tryReadOp(s) === "=") return assignedNode(s.readName().toLowerCase());
      s.pos = savedPos;
    }
  }
  for (const { spelling, node } of SINGLE_WORD_KEYWORDS) {
    if (s.matchWord(spelling)) return { ...node };
  }
  if (s.match("search:")) {
    const text = s.readMultiWordName();
    return { type: "search", field: "both", text };
  }
  if (s.match("notes:")) {
    const text = s.readMultiWordName();
    return { type: "search", field: "notes", text };
  }
  if (s.match("energy:") || s.match("\xE9nergie:")) {
    const val = s.readName().toLowerCase();
    if (val === "deep" || val === "medium" || val === "low") {
      return { type: "energy", value: val };
    }
    throw new ParseError(tp("invalid-energy")(val), s.pos + 1);
  }
  if (s.match("origin:") || s.match("origine:")) {
    return { type: "origin", value: s.readName().toLowerCase() };
  }
  if (s.match("request:") || s.match("demande:")) {
    const val = s.readName().toLowerCase();
    if (!REQUEST_STATUSES.includes(val)) {
      throw new ParseError(tp("invalid-request-status")(val), s.pos + 1);
    }
    return { type: "request", value: val };
  }
  if (s.match("sector:") || s.match("secteur:")) {
    return sectorNode(s);
  }
  if (s.match("workspace:") || s.match("espace:")) {
    return { type: "workspace", name: s.readMultiWordName() };
  }
  if (s.match("section:")) {
    const name = s.readMultiWordName();
    return { type: "section", name };
  }
  if (s.match("assignee:") || s.match("assign\xE9:")) {
    return assignedNode(s.readName().toLowerCase());
  }
  if (s.match("assigned:")) {
    return assignedNode(s.readName().toLowerCase());
  }
  const estimateStart = s.pos;
  if (s.match("estimate:") || s.match("estimation:")) {
    const minutes = readDurationMinutes(s);
    if (minutes !== null) return { type: "estimate", op: "=", minutes };
    s.pos = estimateStart;
  }
  for (const field of ["estimate", "estimation"]) {
    const savedPos = s.pos;
    if (s.matchWord(field)) {
      s.skipWhitespace();
      const op = tryReadOp(s);
      if (op) {
        const minutes = readDurationMinutes(s);
        if (minutes !== null) return { type: "estimate", op, minutes };
      }
      s.pos = savedPos;
    }
  }
  if (s.match("##")) {
    const name = s.readName();
    return { type: "project", name, recursive: true };
  }
  if (s.match("#")) {
    const name = s.readName();
    return { type: "project", name, recursive: false };
  }
  if (s.match("@")) {
    const name = s.readName();
    return { type: "label", name };
  }
  for (let i = 1; i <= 4; i++) {
    if (s.matchWord(`p${i}`)) {
      return { type: "priority", value: i };
    }
  }
  const noField = tryReadNoCustomField(s);
  if (noField) return noField;
  const custom = tryReadCustomField(s);
  if (custom) return custom;
  throw new ParseError(tp("unknown-term")(s.pos + 1), s.pos + 1);
}
var REQUEST_STATUSES = ["new", "open", "waiting", "resolved", "closed"];
function sectorNode(s) {
  s.skipWhitespace();
  const period = matchPeriodWords(s.remaining());
  if (period) {
    if (period.prefix === "last") {
      throw new ParseError(tp("invalid-sector")(s.remaining().slice(0, period.length)), s.pos + 1);
    }
    s.pos += period.length;
    return { type: "sector", value: { kind: "period", prefix: period.prefix, unit: period.unit } };
  }
  const raw = s.remaining().match(/^(\d{4}-(?:W\d{2}|\d{2}|Q[1-4]))(?!\d)/i);
  if (raw) {
    const period2 = raw[1].toUpperCase();
    if (!sectorPeriodExists(period2)) {
      throw new ParseError(tp("invalid-sector")(period2), s.pos + 1);
    }
    s.pos += raw[0].length;
    return { type: "sector", value: { kind: "raw", period: period2 } };
  }
  const word = s.remaining().split(/[\s&|!()=<>]/)[0] ?? "";
  throw new ParseError(tp("invalid-sector")(word), s.pos + 1);
}
function sectorPeriodExists(period) {
  const week = period.match(/^(\d{4})-W(\d{2})$/);
  if (week) return isValidIsoWeek(Number(week[1]), Number(week[2]));
  const month = period.match(/^(\d{4})-(\d{2})$/);
  if (month) {
    const m = Number(month[2]);
    return m >= 1 && m <= 12;
  }
  return true;
}
function tryReadNoCustomField(s) {
  const savedPos = s.pos;
  if (!s.matchWord("no") && !s.matchWord("sans")) return null;
  s.skipWhitespace();
  let field;
  try {
    field = readCustomFieldName(s);
  } catch {
    s.pos = savedPos;
    return null;
  }
  if (!field.quoted && isReservedName(field.name)) {
    s.pos = savedPos;
    return null;
  }
  return { type: "noCustomField", name: field.name };
}
function tryReadCustomField(s) {
  const savedPos = s.pos;
  s.skipWhitespace();
  let field;
  try {
    field = readCustomFieldName(s);
  } catch {
    s.pos = savedPos;
    return null;
  }
  if (!field.quoted && isReservedName(field.name)) {
    s.pos = savedPos;
    return null;
  }
  s.skipWhitespace();
  const op = tryReadOp(s);
  if (!op) {
    s.pos = savedPos;
    return null;
  }
  const value = readCustomValue(s);
  if (!value) {
    s.pos = savedPos;
    return null;
  }
  return { type: "customField", name: field.name, op, value };
}
function readCustomFieldName(s) {
  s.skipWhitespace();
  const quoted = s.peek() === '"';
  return { name: s.readName(), quoted };
}
function isReservedName(name) {
  return RESERVED_WORDS.has(name.toLowerCase());
}
var RESERVED_WORDS = /* @__PURE__ */ new Set([
  "due",
  "created",
  "deadline",
  "start",
  "completed",
  "no",
  "sans",
  "priority",
  "estimate",
  "estimation",
  "assignee",
  "assign\xE9",
  "p1",
  "p2",
  "p3",
  "p4",
  "this",
  "last",
  "next",
  "before",
  "after",
  "true",
  "false",
  ...KEYWORD_ENTRIES.map((e) => e.spelling.toLowerCase()),
  ...Object.keys(NO_FIELD_SPELLINGS).flatMap((k) => NO_FIELD_SPELLINGS[k])
]);
function readCustomValue(s) {
  const savedPos = s.pos;
  s.skipWhitespace();
  if (s.peek() === '"') {
    try {
      const quoted = s.readName();
      return { kind: "text", value: quoted, raw: quoted };
    } catch {
      s.pos = savedPos;
      return null;
    }
  }
  const word = s.remaining().match(/^[^\s"&|!()=<>]+/)?.[0] ?? "";
  const lower = word.toLowerCase();
  if (lower === "true" || lower === "false") {
    s.pos += word.length;
    return { kind: "bool", value: lower === "true", raw: word };
  }
  if (/^-?\d+(\.\d+)?$/.test(word)) {
    s.pos += word.length;
    return { kind: "number", value: Number(word), raw: word };
  }
  const restBefore = s.remaining();
  try {
    const date = readDateValue(s);
    const consumed = restBefore.slice(0, restBefore.length - s.remaining().length).trim();
    return { kind: "date", value: date, raw: consumed };
  } catch {
    s.pos = savedPos;
  }
  const text = s.remaining().match(/^[^\s"&|!()=<>]+/)?.[0] ?? "";
  if (!text) return null;
  s.pos += text.length;
  return { kind: "text", value: text, raw: text };
}
function assigneeNode(value) {
  if (value === "none" || value === "aucun" || value === "personne") {
    return { type: "assignee", value: "none" };
  }
  if (value === "any" || value === "anyone" || value === "quelqu'un") {
    return { type: "assignee", value: "any" };
  }
  return { type: "assignee", value };
}
function assignedNode(value) {
  if (value === "me" || value === "moi") return { type: "assignee", value: "me" };
  return assigneeNode(value);
}
function tryReadOp(s) {
  s.skipWhitespace();
  if (s.match("<=")) return "<=";
  if (s.match(">=")) return ">=";
  if (s.match("<")) return "<";
  if (s.match(">")) return ">";
  if (s.match("=")) {
    s.match("=");
    return "=";
  }
  if (s.matchWord("before")) return "before";
  if (s.matchWord("after")) return "after";
  return null;
}
function readNoFieldValue(s, field) {
  const spellings = NO_FIELD_VALUES[field];
  if (!spellings) return null;
  const longestFirst = Object.keys(spellings).sort((a, b) => b.length - a.length);
  for (const text of longestFirst) {
    const savedPos = s.pos;
    if (s.matchWord(text)) return spellings[text];
    s.pos = savedPos;
  }
  return null;
}
function matchSomedayValue(s) {
  for (const text of SOMEDAY_VALUES) {
    const savedPos = s.pos;
    if (s.matchWord(text)) return true;
    s.pos = savedPos;
  }
  return false;
}
function readPriorityValue(s) {
  const savedPos = s.pos;
  const digits = readNumber(s);
  if (digits !== null) {
    const value = parseInt(digits, 10);
    if (value >= 1 && value <= 4) return value;
    s.pos = savedPos;
    return null;
  }
  for (let i = 1; i <= 4; i++) {
    if (s.matchWord(`p${i}`)) return i;
  }
  return null;
}
function readDateValue(s) {
  s.skipWhitespace();
  for (const spelling of DAY_WORD_SPELLINGS) {
    if (s.matchWord(spelling)) {
      return { kind: "relative", name: DAY_WORDS[spelling].name };
    }
  }
  const savedPos = s.pos;
  const numStr = readNumber(s);
  if (numStr !== null) {
    s.skipWhitespace();
    if (s.matchWord("days") || s.matchWord("jours")) {
      s.skipWhitespace();
      if (s.matchWord("ago")) {
        return { kind: "offset", days: parseInt(numStr), direction: "past" };
      }
      return { kind: "offset", days: parseInt(numStr), direction: "future" };
    }
    s.pos = savedPos;
  }
  const phrase = matchDatePhrase(s.remaining());
  if (phrase) {
    s.pos += phrase.length;
    if (phrase.days === 0) return { kind: "relative", name: "today" };
    return {
      kind: "offset",
      days: Math.abs(phrase.days),
      direction: phrase.days < 0 ? "past" : "future"
    };
  }
  const period = matchPeriodWords(s.remaining());
  if (period) {
    s.pos += period.length;
    return { kind: "period", prefix: period.prefix, unit: period.unit };
  }
  const dmy = s.remaining().match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (dmy) {
    const date = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    if (!isValidDateStr(date)) throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
    s.pos += dmy[0].length;
    return { kind: "absolute", date };
  }
  const dateMatch = s.remaining().match(/^(\d{4}-\d{2}-\d{2})/);
  if (dateMatch) {
    if (!isValidDateStr(dateMatch[1])) {
      throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
    }
    s.pos += dateMatch[1].length;
    return { kind: "absolute", date: dateMatch[1] };
  }
  for (const spelling of Object.keys(WEEKDAY_WORDS)) {
    if (s.matchWord(spelling)) {
      return { kind: "relative", name: weekdayName(WEEKDAY_WORDS[spelling]) };
    }
  }
  const weekMatch = s.remaining().match(/^(\d{4})-W(\d{2})/i);
  if (weekMatch) {
    const year = Number(weekMatch[1]);
    const week = Number(weekMatch[2]);
    if (!isValidIsoWeek(year, week)) {
      throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
    }
    s.pos += weekMatch[0].length;
    return { kind: "week", year, week };
  }
  const monthMatch = s.remaining().match(/^(\d{4})-(\d{2})(?!\d)/);
  if (monthMatch) {
    const month = Number(monthMatch[2]);
    if (month < 1 || month > 12) {
      throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
    }
    s.pos += monthMatch[0].length;
    return { kind: "month", year: Number(monthMatch[1]), month };
  }
  throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
}
function readDurationMinutes(s) {
  s.skipWhitespace();
  const match = s.remaining().match(/^(\d+)\s*(minutes?|mins?|m|heures?|hours?|hrs?|h)?(?=$|[\s&|!()=<>:])/i);
  if (!match) return null;
  s.pos += match[0].length;
  const n = parseInt(match[1], 10);
  const unit = (match[2] ?? "").toLowerCase();
  return unit.startsWith("h") ? n * 60 : n;
}
function readNumber(s) {
  s.skipWhitespace();
  const match = s.remaining().match(/^(\d+)/);
  if (match) {
    s.pos += match[1].length;
    return match[1];
  }
  return null;
}

// src/filter/evaluator.ts
function evaluateFilter(filter, tasks, engine, opts) {
  const includeCompleted = opts?.includeCompleted === true || filterMentionsCompleted(filter);
  const byId = /* @__PURE__ */ new Map();
  for (const task of tasks) if (task.id) byId.set(task.id, task);
  const parentIds = /* @__PURE__ */ new Set();
  for (const task of tasks) {
    if (task.parent_id && !task.deleted_at) parentIds.add(task.parent_id);
  }
  const ctx = {
    engine,
    byId,
    parentIds,
    blocked: computeBlocked(tasks, byId),
    waiting: computeWaiting(tasks, engine, byId)
  };
  return tasks.filter(
    (task) => isVisibleTask(task, engine, includeCompleted) && evalNode(filter, task, ctx)
  );
}
function isVisibleTask(task, engine, includeCompleted) {
  if (task.deleted_at) return false;
  if (task.skipped) return false;
  if (task.habit_graduated_at) return false;
  if (!includeCompleted && task.completed_at) return false;
  if (task.project_id) {
    const proj = engine.projects.get(task.project_id);
    if (!proj || proj.deleted_at || proj.archived) return false;
  }
  if (task.section_id) {
    const sec = engine.sections.get(task.section_id);
    if (sec?.archived_at) return false;
  }
  return true;
}
function filterMentionsCompleted(node) {
  switch (node.type) {
    case "keyword":
      return node.name === "completed" || node.name === "open";
    case "comparison":
      return node.field === "completed";
    case "and":
    case "or":
      return filterMentionsCompleted(node.left) || filterMentionsCompleted(node.right);
    case "not":
      return filterMentionsCompleted(node.child);
    default:
      return false;
  }
}
function isOpenTask(task) {
  return !task.deleted_at && !task.completed_at && !task.skipped;
}
function holdsSequence(task) {
  return !task.recurrence && !task.habit && task.start !== "someday";
}
function computeBlocked(tasks, byId) {
  const blocked = /* @__PURE__ */ new Set();
  for (const task of tasks) {
    if (!task.blocked_by || task.blocked_by.length === 0) continue;
    const waits = task.blocked_by.some((id) => {
      const blocker = byId.get(id);
      return blocker !== void 0 && isOpenTask(blocker);
    });
    if (waits) blocked.add(task.id);
  }
  return blocked;
}
function computeWaiting(tasks, engine, byId) {
  const waiting = /* @__PURE__ */ new Set();
  const ordered = [...tasks].sort(
    (a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER)
  );
  const unsectioned = /* @__PURE__ */ new Map();
  const bySection = /* @__PURE__ */ new Map();
  const push = (map, key, task) => {
    const list = map.get(key) ?? [];
    list.push(task);
    map.set(key, list);
  };
  for (const task of ordered) {
    if (task.parent_id || !isOpenTask(task) || !holdsSequence(task)) continue;
    if (inArchivedSection(task, engine)) continue;
    const projectId = task.project_id ?? "";
    const section = sectionOf(task, engine);
    if (section) push(bySection, section.id, task);
    else push(unsectioned, projectId, task);
  }
  const putStep = (step) => {
    if (step.task) {
      waiting.add(step.task.id);
      return;
    }
    for (const task of bySection.get(step.sectionId ?? "") ?? []) waiting.add(task.id);
  };
  for (const project of engine.projects.values()) {
    if (project.deleted_at || project.archived) continue;
    if (project.flow_mode !== "sequential") continue;
    const steps = [
      ...(unsectioned.get(project.id) ?? []).map((task) => ({ task }))
    ];
    for (const section of sectionsOf(project.id, engine)) {
      if ((bySection.get(section.id) ?? []).length === 0) continue;
      steps.push({ sectionId: section.id });
    }
    for (let i = 1; i < steps.length; i++) putStep(steps[i]);
    const current = steps[0];
    if (current?.sectionId) {
      const section = engine.sections.get(current.sectionId);
      if (section?.flow_mode !== "parallel") {
        const list = bySection.get(current.sectionId) ?? [];
        for (let i = 1; i < list.length; i++) waiting.add(list[i].id);
      }
    }
  }
  for (const section of engine.sections.values()) {
    if (section.deleted_at || section.archived_at || section.flow_mode !== "sequential") continue;
    const project = engine.projects.get(section.project_id);
    if (project?.flow_mode === "sequential") continue;
    const list = bySection.get(section.id) ?? [];
    for (let i = 1; i < list.length; i++) waiting.add(list[i].id);
  }
  const childrenByParent = /* @__PURE__ */ new Map();
  for (const task of ordered) {
    if (!task.parent_id || !isOpenTask(task) || !holdsSequence(task)) continue;
    push(childrenByParent, task.parent_id, task);
  }
  for (const [parentId, children] of childrenByParent) {
    const parent = byId.get(parentId);
    if (parent?.flow_mode !== "sequential") continue;
    for (let i = 1; i < children.length; i++) waiting.add(children[i].id);
  }
  const descendants = /* @__PURE__ */ new Map();
  for (const task of ordered) {
    if (task.parent_id) push(descendants, task.parent_id, task);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const [parentId, children] of descendants) {
      if (!waiting.has(parentId)) continue;
      for (const child of children) {
        if (waiting.has(child.id)) continue;
        waiting.add(child.id);
        grew = true;
      }
    }
  }
  return waiting;
}
function sectionOf(task, engine) {
  if (!task.section_id) return void 0;
  const section = engine.sections.get(task.section_id);
  if (!section || section.deleted_at || section.archived_at) return void 0;
  if (section.project_id !== (task.project_id ?? "")) return void 0;
  return section;
}
function inArchivedSection(task, engine) {
  if (!task.section_id) return false;
  return !!engine.sections.get(task.section_id)?.archived_at;
}
function sectionsOf(projectId, engine) {
  return [...engine.sections.values()].filter((s) => !s.deleted_at && !s.archived_at && s.project_id === projectId).sort(
    (a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER)
  );
}
function isAvailable(task, ctx, today) {
  if (ctx.blocked.has(task.id)) return false;
  if (ctx.waiting.has(task.id)) return false;
  if (task.start === "someday") return false;
  if (typeof task.start === "string" && task.start > today) return false;
  return true;
}
function evalNode(node, task, ctx) {
  const { engine } = ctx;
  switch (node.type) {
    case "all":
      return true;
    case "and":
      return evalNode(node.left, task, ctx) && evalNode(node.right, task, ctx);
    case "or":
      return evalNode(node.left, task, ctx) || evalNode(node.right, task, ctx);
    case "not":
      return !evalNode(node.child, task, ctx);
    case "project": {
      if (!task.project_id) return false;
      if (node.recursive) {
        const ancestors = engine.getProjectAncestors(task.project_id);
        return ancestors.some((id) => {
          const p = engine.projects.get(id);
          return p && matchWildcard(node.name, p.name);
        });
      }
      const proj = engine.projects.get(task.project_id);
      return proj ? matchWildcard(node.name, proj.name) : false;
    }
    case "label": {
      return (task.labels ?? []).some((lid) => {
        const l = engine.labels.get(lid);
        return l ? matchWildcard(node.name, l.name) : false;
      });
    }
    case "priority":
      return (task.priority ?? 4) === node.value;
    case "comparison":
      return evalComparison(node.field, node.op, node.value, task);
    case "keyword":
      return evalKeyword(node.name, task, ctx);
    case "noField":
      return evalNoField(node.field, task, ctx);
    case "assignee": {
      const id = task.assignee_id ?? null;
      if (node.value === "none") return !id;
      if (node.value === "any") return !!id;
      if (!id) return false;
      if (node.value === "me") return engine.myUserId !== null && id === engine.myUserId;
      if (matchWildcard(node.value, id)) return true;
      return engine.memberIdsByName(node.value).includes(id);
    }
    case "estimate": {
      const minutes = task.estimate_minutes;
      if (minutes === null || minutes === void 0) return false;
      return compareNumber(minutes, node.op, node.minutes);
    }
    case "search":
      return evalSearch(node.field, node.text, task);
    case "section": {
      const sec = sectionOf(task, engine);
      return sec ? matchWildcard(node.name, sec.name) : false;
    }
    case "energy":
      return task.energy === node.value;
    case "origin": {
      const origin = task.origin;
      if (!origin || typeof origin === "string") return false;
      const key = (origin.provider ?? origin.kind ?? "").toLowerCase();
      return key === node.value;
    }
    case "request":
      return !!task.requester && requestStatus(task) === node.value;
    case "sector": {
      const sector = (task.sector ?? "").trim();
      if (!sector) return false;
      const wanted = node.value.kind === "period" ? sectorPeriodFor(node.value.prefix, node.value.unit) : node.value.period;
      if (!wanted) return false;
      return sector.toUpperCase() === wanted.toUpperCase();
    }
    case "workspace": {
      const ids = engine.workspaceIdsByName(node.name);
      if (ids.length === 0) return false;
      const taskWorkspace = taskWorkspaceId(task, engine);
      return taskWorkspace !== null && ids.includes(taskWorkspace);
    }
    case "tracked": {
      const minutes = trackedMinutes(task, node.occurrence, ctx);
      return compareNumber(minutes, node.op, node.minutes);
    }
    case "customField":
      return evalCustomField(node.name, node.op, node.value, task, engine);
    case "noCustomField":
      return evalNoCustomField(node.name, task, engine);
    default:
      return false;
  }
}
function isWildcardPattern(pattern) {
  return pattern.split(/(\\\*|\*)/).includes("*");
}
function matchWildcard(pattern, value) {
  if (!pattern.includes("*")) {
    return pattern.toLowerCase() === value.toLowerCase();
  }
  const regex = new RegExp(
    "^" + pattern.split(/(\\\*|\*)/).map((part) => {
      if (part === "*") return ".*";
      if (part === "\\*") return "\\*";
      return escapeRegex(part);
    }).join("") + "$",
    "i"
  );
  return regex.test(value);
}
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function compareNumber(actual, op, expected) {
  switch (op) {
    case "<":
    case "before":
      return actual < expected;
    case "<=":
      return actual <= expected;
    case "=":
      return actual === expected;
    case ">=":
      return actual >= expected;
    case ">":
    case "after":
      return actual > expected;
  }
  return false;
}
function evalComparison(field, op, value, task) {
  const taskDate = getTaskDateStr(field, task);
  if (!taskDate) return false;
  const resolved = resolveDateValue(value);
  if (!resolved) return false;
  if (resolved.type === "range") {
    return evalRangeComparison(op, taskDate, resolved.start, resolved.end);
  }
  const cmp = compareDates(taskDate, resolved.date);
  switch (op) {
    case "<":
    case "before":
      return cmp < 0;
    case "<=":
      return cmp <= 0;
    case "=":
      return cmp === 0;
    case ">=":
      return cmp >= 0;
    case ">":
    case "after":
      return cmp > 0;
  }
}
function evalRangeComparison(op, taskDate, start, end) {
  switch (op) {
    case "=":
      return compareDates(taskDate, start) >= 0 && compareDates(taskDate, end) <= 0;
    case "<":
    case "before":
      return compareDates(taskDate, start) < 0;
    case "<=":
      return compareDates(taskDate, end) <= 0;
    case ">":
    case "after":
      return compareDates(taskDate, end) > 0;
    case ">=":
      return compareDates(taskDate, start) >= 0;
  }
}
function getTaskDateStr(field, task) {
  switch (field) {
    case "due":
      return task.due?.date ?? null;
    case "deadline":
      return task.deadline ?? null;
    case "start":
      return task.start === "someday" ? null : task.start ?? null;
    case "created":
      return msToDate(task.created_at);
    case "completed":
      return task.completed_at ? msToDate(task.completed_at) : null;
  }
  return null;
}
function compareDates(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
function requestStatus(task) {
  const raw = (task.request_status ?? "").toLowerCase();
  if (raw === "new" || raw === "waiting" || raw === "resolved" || raw === "closed") return raw;
  return "open";
}
function taskWorkspaceId(task, engine) {
  const project = task.project_id ? engine.projects.get(task.project_id) : void 0;
  return project?.workspace_id ?? task.workspace_id ?? engine.defaultWorkspaceId ?? null;
}
function entriesOf(task, ctx) {
  if (!ctx.entriesByTask) {
    const index = /* @__PURE__ */ new Map();
    for (const entry of ctx.engine.timeEntries.values()) {
      if (!entry.task_id || entry.deleted_at) continue;
      const list = index.get(entry.task_id);
      if (list) list.push(entry);
      else index.set(entry.task_id, [entry]);
    }
    ctx.entriesByTask = index;
  }
  return ctx.entriesByTask.get(task.id) ?? [];
}
function seriesRecordsOf(seriesId, ctx) {
  if (!ctx.seriesRecords) {
    const index = /* @__PURE__ */ new Map();
    for (const task of ctx.byId.values()) {
      if (!task.series_id) continue;
      const list = index.get(task.series_id);
      if (list) list.push(task);
      else index.set(task.series_id, [task]);
    }
    ctx.seriesRecords = index;
  }
  return ctx.seriesRecords.get(seriesId) ?? [];
}
function trackedMinutes(task, occurrence, ctx) {
  const since = occurrence ? occurrenceStart(task, ctx) : -Infinity;
  const now = Date.now();
  let ms = 0;
  for (const entry of entriesOf(task, ctx)) {
    const start = entry.started_at ?? 0;
    if (start < since) continue;
    const end = entry.ended_at ?? now;
    if (end > start) ms += end - start;
  }
  return ms / 6e4;
}
function occurrenceStart(task, ctx) {
  if (!task.recurrence && !task.series_id) return -Infinity;
  let since = task.completed_at ?? -Infinity;
  for (const other of seriesRecordsOf(task.id, ctx)) {
    if (!other.completed_at && !other.skipped) continue;
    const at = other.completed_at ?? 0;
    if (at > since) since = at;
  }
  return since;
}
function fieldApplies(field, task, engine) {
  if (field.deleted_at) return false;
  if (!task.project_id) return false;
  if (field.project_id) {
    if (field.project_id === task.project_id) return true;
    return engine.getProjectAncestors(task.project_id).includes(field.project_id);
  }
  if (field.workspace_id === "*") return true;
  const project = engine.projects.get(task.project_id);
  const projectWorkspace = project?.workspace_id ?? engine.defaultWorkspaceId ?? null;
  const fieldWorkspace = field.workspace_id ?? engine.defaultWorkspaceId ?? null;
  return fieldWorkspace === projectWorkspace;
}
function evalCustomField(name, op, value, task, engine) {
  const wanted = name.toLowerCase();
  for (const field of engine.fields.values()) {
    if ((field.name ?? "").toLowerCase() !== wanted) continue;
    if (!fieldApplies(field, task, engine)) continue;
    const raw = task.fields?.[field.id];
    if (field.type !== "checkbox" && (raw === void 0 || raw === null || raw === "")) continue;
    if (compareCustomValue(field, op, value, raw)) return true;
  }
  return false;
}
function customText(value) {
  if (value.raw !== void 0) return value.raw;
  switch (value.kind) {
    case "text":
      return value.value;
    case "number":
    case "bool":
      return String(value.value);
    case "date":
      return "";
  }
}
function compareCustomValue(field, op, value, raw) {
  switch (field.type) {
    case "number": {
      const actual = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(actual)) return false;
      if (value.kind !== "number") return false;
      return compareNumber(actual, op, value.value);
    }
    case "checkbox": {
      if (op !== "=" || value.kind !== "bool") return false;
      return raw === true === value.value;
    }
    case "date": {
      if (value.kind !== "date") return false;
      const actual = typeof raw === "string" ? raw.slice(0, 10) : "";
      if (!actual) return false;
      const resolved = resolveDateValue(value.value);
      if (!resolved) return false;
      if (resolved.type === "range") return evalRangeComparison(op, actual, resolved.start, resolved.end);
      const cmp = compareDates(actual, resolved.date);
      return compareNumber(cmp, op, 0);
    }
    case "choices": {
      if (op !== "=") return false;
      const wanted = customText(value).toLowerCase();
      return String(raw).split("\n").some((line) => line.trim().toLowerCase() === wanted);
    }
    default: {
      if (op !== "=") return false;
      return String(raw).toLowerCase() === customText(value).toLowerCase();
    }
  }
}
function evalNoCustomField(name, task, engine) {
  const wanted = name.toLowerCase();
  for (const field of engine.fields.values()) {
    if ((field.name ?? "").toLowerCase() !== wanted) continue;
    if (!fieldApplies(field, task, engine)) continue;
    if (field.type === "checkbox") continue;
    const raw = task.fields?.[field.id];
    if (raw === void 0 || raw === null || raw === "") return true;
  }
  return false;
}
function evalKeyword(name, task, ctx) {
  const today = todayStr();
  const { engine, parentIds } = ctx;
  switch (name) {
    case "overdue":
      return !!task.due?.date && task.due.date < today && !task.completed_at;
    case "today":
      return task.due?.date === today;
    case "tomorrow":
      return task.due?.date === addDays(today, 1);
    case "someday":
      return task.start === "someday";
    case "deferred":
      return task.start != null && task.start !== "someday" && task.start > today;
    case "evening":
      return task.evening === true;
    case "morning":
      return task.day_part === "morning";
    case "afternoon":
      return task.day_part === "afternoon";
    case "blocked":
      return ctx.blocked.has(task.id);
    case "unblocked":
      return !ctx.blocked.has(task.id);
    case "available":
      return isAvailable(task, ctx, today);
    case "habit":
      return task.habit === true && !task.habit_graduated_at;
    case "assigned":
      return !!task.assignee_id;
    case "unassigned":
      return !task.assignee_id;
    case "recurring":
      return task.recurrence !== null && task.recurrence !== void 0;
    case "subtask":
      return task.parent_id !== null && task.parent_id !== void 0;
    case "has subtasks":
      return parentIds.has(task.id);
    // Truthiness on purpose, like the visibility filter above: an entity
    // rebuilt from sync ops may not carry the field yet (undefined), and it
    // must not be "open" for one filter and completed for another.
    case "completed":
      return !!task.completed_at && !task.skipped;
    case "open":
      return !task.completed_at && !task.skipped;
    case "origin":
      return task.origin !== null && task.origin !== void 0;
    case "notes":
      return (task.description ?? "").trim().length > 0;
    case "energy":
      return !!task.energy;
    case "sector":
      return !!(task.sector ?? "").trim();
    case "carried":
      return sectorIsCarried(task.sector ?? "");
    case "billable":
      return isBillable(task, engine);
    case "request":
      return !!task.requester;
    case "area":
      return isAreaTask(task, engine);
    case "tracked":
      return trackedMinutes(task, false, ctx) >= 1;
    case "tracked occurrence":
      return trackedMinutes(task, true, ctx) >= 1;
    default: {
      const unhandled = name;
      return unhandled;
    }
  }
}
function isBillable(task, engine) {
  if (task.billable === true) return true;
  if (!task.project_id) return false;
  return engine.projects.get(task.project_id)?.billable === true;
}
function isAreaTask(task, engine) {
  if (!task.project_id) return false;
  return engine.projects.get(task.project_id)?.flow_mode === "area";
}
function evalNoField(field, task, ctx) {
  const { engine, parentIds } = ctx;
  switch (field) {
    case "date":
      return !task.due;
    case "time":
      return !task.due || !task.due.time;
    case "deadline":
      return !task.deadline;
    case "start":
      return task.start === null || task.start === void 0;
    case "project":
      return !task.project_id;
    case "labels":
      return !task.labels || task.labels.length === 0;
    case "estimate":
      return task.estimate_minutes === null || task.estimate_minutes === void 0;
    case "subtasks":
      return !parentIds.has(task.id);
    case "origin":
      return task.origin === null || task.origin === void 0;
    case "notes":
      return (task.description ?? "").trim().length === 0;
    case "energy":
      return !task.energy;
    case "sector":
      return !(task.sector ?? "").trim();
    case "section":
      return !sectionOf(task, engine);
    default: {
      const unhandled = field;
      return unhandled;
    }
  }
}
function evalSearch(field, text, task) {
  const lower = text.toLowerCase();
  if (field === "both") {
    if ((task.title ?? "").toLowerCase().includes(lower)) return true;
  }
  if ((task.description ?? "").toLowerCase().includes(lower)) return true;
  return false;
}

// src/filter/defaults.ts
function extractDefaults(node, engine) {
  const result = { projectId: null, due: null };
  walk(node, result, engine);
  return result;
}
function walk(node, out, engine) {
  switch (node.type) {
    case "project":
      if (!out.projectId) {
        const proj = engine.findProjectByName(node.name);
        if (proj) out.projectId = proj.id;
      }
      break;
    case "comparison":
      if (node.field === "due" && node.op === "=" && !out.due) {
        const resolved = resolveDateValue(node.value);
        if (resolved?.type === "single") out.due = { date: resolved.date };
      }
      break;
    case "keyword":
      if (node.name === "today" && !out.due) {
        out.due = { date: todayStr() };
      } else if (node.name === "tomorrow" && !out.due) {
        out.due = { date: addDays(todayStr(), 1) };
      }
      break;
    case "and":
    case "or":
      walk(node.left, out, engine);
      walk(node.right, out, engine);
      break;
    default:
      break;
  }
}

// src/tasklist.ts
function filterMentionsSubtasks(node) {
  switch (node.type) {
    case "keyword":
      return node.name === "subtask";
    case "and":
    case "or":
      return filterMentionsSubtasks(node.left) || filterMentionsSubtasks(node.right);
    case "not":
      return filterMentionsSubtasks(node.child);
    default:
      return false;
  }
}
function selectTasks(allTasks, filter, engine, opts) {
  let matched = evaluateFilter(filter, allTasks, engine, {
    includeCompleted: opts.includeCompleted
  });
  if (!filterMentionsSubtasks(filter)) {
    matched = matched.filter((t2) => !t2.parent_id);
  }
  if (opts.subtasks) {
    const matchedIds = new Set(matched.map((t2) => t2.id));
    const includeCompleted = opts.includeCompleted || filterMentionsCompleted(filter);
    const subtasks = allTasks.filter(
      (t2) => t2.parent_id && matchedIds.has(t2.parent_id) && !matchedIds.has(t2.id) && isVisibleTask(t2, engine, includeCompleted)
    );
    matched = [...matched, ...subtasks];
  }
  matched.sort((a, b) => {
    if (a.completed_at && !b.completed_at) return 1;
    if (!a.completed_at && b.completed_at) return -1;
    let cmp = 0;
    switch (opts.sortMode) {
      case "due":
        if (a.due && b.due) cmp = a.due.date.localeCompare(b.due.date);
        else if (a.due && !b.due) cmp = -1;
        else if (!a.due && b.due) cmp = 1;
        break;
      case "created":
        cmp = a.created_at - b.created_at;
        break;
      case "title":
        cmp = (a.title ?? "").localeCompare(b.title ?? "");
        break;
      case "priority":
      default:
        if (normalPriority(a.priority) !== normalPriority(b.priority)) {
          cmp = normalPriority(a.priority) - normalPriority(b.priority);
        } else if (a.due && b.due) {
          cmp = a.due.date.localeCompare(b.due.date);
        } else if (a.due && !b.due) {
          cmp = -1;
        } else if (!a.due && b.due) {
          cmp = 1;
        }
        break;
    }
    return opts.sortDesc ? -cmp : cmp;
  });
  return matched;
}
function pinnedProjectName(node) {
  switch (node.type) {
    case "project":
      if (node.recursive || isWildcardPattern(node.name)) return null;
      return node.name.toLowerCase();
    case "and":
      return pinnedProjectName(node.left) ?? pinnedProjectName(node.right);
    case "or": {
      const left = pinnedProjectName(node.left);
      const right = pinnedProjectName(node.right);
      return left !== null && left === right ? left : null;
    }
    default:
      return null;
  }
}
function filterPinsProject(node) {
  return pinnedProjectName(node) !== null;
}
function sectionHeaderText(name, projectName, pinned) {
  if (pinned || !projectName) return name;
  return `${projectName} / ${name}`;
}
function splitRoots(tasks, subtasks) {
  const rootIds = new Set(tasks.filter((t2) => !t2.parent_id).map((t2) => t2.id));
  const children = /* @__PURE__ */ new Map();
  const roots = [];
  for (const task of tasks) {
    if (subtasks && task.parent_id && rootIds.has(task.parent_id)) {
      const list = children.get(task.parent_id) ?? [];
      list.push(task);
      children.set(task.parent_id, list);
    } else {
      roots.push(task);
    }
  }
  return { roots, children };
}
var SelectionMemo = class {
  key = null;
  tasks = [];
  /**
   * The list for this store version and day, recomputed only when one of the
   * two changed. `compute` is what a caller would otherwise run every time.
   */
  select(key, compute) {
    const k = `${key.version}|${key.today}`;
    if (k !== this.key) {
      this.key = k;
      this.tasks = compute();
    }
    return this.tasks;
  }
  /** Drop the memo (the store instance was replaced: its version means nothing). */
  invalidate() {
    this.key = null;
  }
};
function pageTasks(items, paging) {
  if (paging.limit !== null && paging.limit > 0) {
    const display = items.slice(0, paging.limit);
    return {
      display,
      showMore: false,
      visible: display.length,
      remaining: Math.max(0, items.length - display.length),
      next: 0
    };
  }
  if (paging.more !== null && paging.more > 0) {
    const visible = paging.visible > 0 ? paging.visible : paging.more;
    const display = items.slice(0, visible);
    const remaining = Math.max(0, items.length - visible);
    return {
      display,
      showMore: visible < items.length,
      visible,
      remaining,
      next: Math.min(paging.more, remaining)
    };
  }
  return { display: items, showMore: false, visible: items.length, remaining: 0, next: 0 };
}
function pageRows(roots, children, paging) {
  const rows = [];
  for (const root of roots) {
    rows.push(root);
    for (const child of children.get(root.id) ?? []) rows.push(child);
  }
  const page = pageTasks(rows, paging);
  const shown = new Set(page.display.map((t2) => t2.id));
  const visibleRoots = [];
  const visibleChildren = /* @__PURE__ */ new Map();
  for (const root of roots) {
    if (shown.has(root.id)) visibleRoots.push(root);
    const kids = (children.get(root.id) ?? []).filter((c) => shown.has(c.id));
    if (kids.length > 0) visibleChildren.set(root.id, kids);
  }
  return { roots: visibleRoots, children: visibleChildren, page };
}
function emptyStage(state) {
  if (state.loaded || state.taskCount > 0) return null;
  if (!state.configured) return "not-connected";
  if (state.loadError) return "error";
  return "loading";
}
function metaParts(task, engine, opts) {
  const count = opts.subtasks && opts.subtasks.total > 0 ? opts.subtasks : null;
  const labels = [];
  for (const id of task.labels ?? []) {
    const name = engine.getLabelName(id);
    if (name) labels.push(name);
  }
  return {
    due: task.due ?? null,
    overdue: Boolean(task.due && !task.completed_at && task.due.date < opts.today),
    priority: normalPriority(task.priority),
    project: task.project_id ? engine.getProjectName(task.project_id) : null,
    labels,
    subtaskBadge: count ? `${count.done}/${count.total}` : null,
    subtaskProgress: count ? count.done / count.total : null,
    recurrence: Boolean(task.recurrence),
    habit: Boolean(task.habit)
  };
}
function hasMetadata(parts) {
  return parts.due !== null || parts.priority < 4 || parts.project !== null || parts.labels.length > 0 || parts.subtaskBadge !== null || parts.recurrence || parts.habit;
}
function subtaskCounts(tasks) {
  const counts = /* @__PURE__ */ new Map();
  for (const task of tasks) {
    if (!task.parent_id || task.deleted_at || task.skipped) continue;
    const count = counts.get(task.parent_id) ?? { done: 0, total: 0 };
    count.total++;
    if (task.completed_at) count.done++;
    counts.set(task.parent_id, count);
  }
  return counts;
}
function normalPriority(value) {
  return value !== void 0 && value >= 1 && value <= 4 ? value : 4;
}
function rowState(task, opts) {
  const depth = opts.depth ?? 0;
  const hasChildren = opts.hasChildren === true;
  const pending = task.pending === true;
  const queued = pending || task.queued === true;
  const priority = normalPriority(task.priority);
  const classes = [];
  if (depth > 0) classes.push("ot-task--subtask");
  if (hasChildren) classes.push("ot-task--has-subtasks");
  if (task.completed_at) classes.push("ot-task--done");
  if (queued) classes.push("ot-task--pending");
  if (task.due && !task.completed_at) {
    if (task.due.date < opts.today) classes.push("ot-task--overdue");
    else if (task.due.date === opts.today) classes.push("ot-task--due-today");
  }
  return { classes, priority, pending, queued };
}

// src/grouping.ts
function groupBySection(tasks, subtasks, resolveSection = (task) => task.section_id ?? null) {
  const { roots, children } = splitRoots(tasks, subtasks);
  const groups = [];
  const bySection = /* @__PURE__ */ new Map();
  const resolved = /* @__PURE__ */ new Map();
  for (const task of roots) resolved.set(task.id, resolveSection(task));
  const add = (task) => {
    const sectionId = resolved.get(task.id) ?? null;
    const key = sectionId ?? "";
    let group = bySection.get(key);
    if (!group) {
      group = { sectionId, roots: [], children };
      bySection.set(key, group);
      groups.push(group);
    }
    group.roots.push(task);
  };
  for (const task of roots) if (!resolved.get(task.id)) add(task);
  for (const task of roots) if (resolved.get(task.id)) add(task);
  return groups;
}

// src/duelabel.ts
var import_obsidian3 = require("obsidian");
function memoByKey(build) {
  const cache = /* @__PURE__ */ new Map();
  return (key) => {
    let hit = cache.get(key);
    if (hit === void 0) {
      hit = build(key);
      cache.set(key, hit);
    }
    return hit;
  };
}
var relativeDayFormat = memoByKey(
  (lang) => new Intl.RelativeTimeFormat(lang, { numeric: "auto" })
);
var weekdayFormat = memoByKey((lang) => new Intl.DateTimeFormat(lang, { weekday: "long" }));
var shortDayFormat = memoByKey(
  (lang) => new Intl.DateTimeFormat(lang, { day: "numeric", month: "short" })
);
function formatDueLabel(dateStr) {
  const today = todayStr();
  const tomorrowStr = addDays(today, 1);
  const yesterdayStr = addDays(today, -1);
  const lang = import_obsidian3.moment.locale() || "fr-FR";
  if (dateStr === today) return relativeDayFormat(lang).format(0, "day");
  if (dateStr === tomorrowStr) return relativeDayFormat(lang).format(1, "day");
  if (dateStr === yesterdayStr) return relativeDayFormat(lang).format(-1, "day");
  const d = /* @__PURE__ */ new Date(dateStr + "T00:00:00");
  const todayDate = /* @__PURE__ */ new Date(today + "T00:00:00");
  const diffDays = Math.round((d.getTime() - todayDate.getTime()) / 864e5);
  if (diffDays > 0 && diffDays <= 6) return weekdayFormat(lang).format(d);
  return shortDayFormat(lang).format(d);
}

// src/quickadd.ts
function parseQuickAdd(input, engine) {
  const result = {
    title: "",
    projectId: null,
    labels: [],
    priority: null,
    due: null,
    time: null
  };
  const parts = [];
  let rest = input;
  const addLabel = (id) => {
    if (!result.labels.includes(id)) result.labels.push(id);
  };
  while (rest.length > 0) {
    const wsMatch = rest.match(/^\s+/);
    if (wsMatch) {
      rest = rest.slice(wsMatch[0].length);
      continue;
    }
    const quotedMatch = rest.match(/^([#@])"([^"]*)"/);
    if (quotedMatch) {
      const name = quotedMatch[2];
      rest = rest.slice(quotedMatch[0].length);
      if (quotedMatch[1] === "#") {
        const proj = engine.findProjectByName(name);
        if (proj) {
          result.projectId = proj.id;
          continue;
        }
      } else {
        const label = engine.findLabelByName(name);
        if (label) {
          addLabel(label.id);
          continue;
        }
      }
      parts.push(quotedMatch[0]);
      continue;
    }
    const phrase = matchDatePhrase(rest);
    if (phrase) {
      const phraseText = rest.slice(0, phrase.length);
      if (!result.due) {
        result.due = { date: addDays(todayStr(), phrase.days) };
      } else {
        parts.push(phraseText);
      }
      rest = rest.slice(phrase.length);
      continue;
    }
    const wordMatch = rest.match(/^\S+/);
    if (!wordMatch) break;
    const token = wordMatch[0];
    rest = rest.slice(token.length);
    if (token.startsWith("#") && token.length > 1) {
      const proj = engine.findProjectByName(token.slice(1));
      if (proj) {
        result.projectId = proj.id;
        continue;
      }
    }
    if (token.startsWith("@") && token.length > 1) {
      const label = engine.findLabelByName(token.slice(1));
      if (label) {
        addLabel(label.id);
        continue;
      }
    }
    if (/^p[1-4]$/i.test(token)) {
      result.priority = parseInt(token[1]);
      continue;
    }
    const hmMatch = token.match(/^(\d{1,2})(?::(\d{2})|h(\d{2})?)(?!\d)$/i);
    if (hmMatch) {
      const hh = parseInt(hmMatch[1]);
      const mmStr = hmMatch[2] ?? hmMatch[3];
      const mm = mmStr !== void 0 ? parseInt(mmStr) : 0;
      if (hh < 24 && mm < 60) {
        if (!result.time) result.time = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
        else parts.push(token);
        continue;
      }
    }
    const dmyMatch = token.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (dmyMatch) {
      const date = `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
      if (!isValidDateStr(date)) {
        parts.push(token);
        continue;
      }
      if (!result.due) result.due = { date };
      else parts.push(token);
      continue;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(token)) {
      if (!isValidDateStr(token)) {
        parts.push(token);
        continue;
      }
      if (!result.due) result.due = { date: token };
      else parts.push(token);
      continue;
    }
    const lower = token.toLowerCase();
    if (Object.hasOwn(DAY_WORDS, lower)) {
      if (!result.due) result.due = { date: addDays(todayStr(), DAY_WORDS[lower].days) };
      else parts.push(token);
      continue;
    }
    if (Object.hasOwn(WEEKDAY_WORDS, lower)) {
      if (!result.due) {
        result.due = { date: nextWeekdayDate(WEEKDAY_WORDS[lower], false) };
      } else {
        parts.push(token);
      }
      continue;
    }
    parts.push(token);
  }
  result.title = parts.join(" ").replace(/\s+/g, " ").trim();
  if (result.time) {
    if (result.due) {
      result.due.time = result.time;
    } else {
      const now = /* @__PURE__ */ new Date();
      const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      result.due = {
        date: result.time <= hhmm ? addDays(todayStr(), 1) : todayStr(),
        time: result.time
      };
    }
  }
  return result;
}
function quickDuePatch(task, date) {
  if (task.due && task.due.date === date) return null;
  return { due: { date } };
}
function buildQuickAddPatch(task, qa) {
  const patch = {};
  const titleChanged = Boolean(qa.title) && qa.title !== task.title;
  if (titleChanged) patch.title = qa.title;
  if (qa.due) {
    const due = qa.due.time == null && task.due?.time && task.due.date === qa.due.date ? { ...qa.due, time: task.due.time } : qa.due;
    if (!dueEquals(task.due, due)) patch.due = due;
  }
  if (qa.priority != null && qa.priority !== (task.priority ?? 4)) {
    patch.priority = qa.priority;
  }
  if (qa.labels.length > 0) {
    const current = task.labels ?? [];
    const next = [...current, ...qa.labels.filter((id) => !current.includes(id))];
    const sameLabels = next.length === current.length;
    if (!sameLabels) patch.labels = next;
  }
  if (qa.projectId && qa.projectId !== (task.project_id ?? null)) {
    patch.project_id = qa.projectId;
  }
  return patch;
}

// src/autocomplete.ts
function tokenAtCaret(value, caret) {
  const pos = Math.min(Math.max(caret, 0), value.length);
  let i = 0;
  while (i < value.length) {
    if (/\s/.test(value[i])) {
      i++;
      continue;
    }
    const start = i;
    const quoted = (value[i] === "#" || value[i] === "@") && value[i + 1] === '"';
    let end;
    if (quoted) {
      const close = value.indexOf('"', i + 2);
      end = close < 0 ? value.length : close + 1;
    } else {
      end = i;
      while (end < value.length && !/\s/.test(value[end])) end++;
    }
    if (pos >= start && pos <= end) {
      const token = value.slice(start, end);
      if (token[0] !== "#" && token[0] !== "@" || token.length < 2) return null;
      return { token, start };
    }
    i = Math.max(end, i + 1);
  }
  return null;
}
function formatAcceptedToken(prefix, name) {
  return /\s/.test(name) ? `${prefix}"${name}"` : prefix + name;
}
function typedName(token) {
  const raw = token.slice(1);
  if (!raw.startsWith('"')) return raw;
  const inner = raw.slice(1);
  return inner.endsWith('"') ? inner.slice(0, -1) : inner;
}
function matchNames(names, typed) {
  const query = typed.toLowerCase();
  return names.filter((name) => name.toLowerCase().includes(query) && !name.includes('"'));
}
function listNames(engine, prefix) {
  const source = prefix === "#" ? [...engine.projects.values()].filter((p) => !p.deleted_at && !p.archived) : [...engine.labels.values()].filter((l) => !l.deleted_at);
  return source.map((x) => x.name).sort((a, b) => a.localeCompare(b));
}
function acceptsPrefix(prefix, prefixes) {
  return !prefixes || prefixes.includes(prefix);
}
function nameHasQuote(name) {
  return name.includes('"');
}
function createCandidate(typed, matches) {
  const name = typed.trim();
  if (name.length < 2) return null;
  if (!/\p{L}/u.test(name)) return null;
  if (nameHasQuote(name)) return null;
  const lower = name.toLowerCase();
  return matches.some((n) => n.toLowerCase() === lower) ? null : name;
}
function attachAutocomplete(input, engine, opts) {
  let popup = null;
  const busy = opts?.busyState ?? { creating: false };
  let suppressNextShow = false;
  const currentToken = () => tokenAtCaret(input.value, input.selectionStart ?? input.value.length);
  const dismiss = () => {
    if (popup) {
      popup.el.remove();
      popup = null;
    }
  };
  const show = (token, start) => {
    const prefix = token[0];
    if (!acceptsPrefix(prefix, opts?.prefixes)) {
      dismiss();
      return;
    }
    const typed = typedName(token);
    const matches = matchNames(listNames(engine, prefix), typed);
    const createName = opts?.onCreate ? createCandidate(typed, matches) : null;
    if (matches.length === 0 && !createName) {
      dismiss();
      return;
    }
    const max = 8;
    const room = createName ? max - 1 : max;
    const rows = matches.slice(0, room).map((name) => ({ kind: "name", name }));
    if (createName) rows.push({ kind: "create", name: createName });
    if (!popup) {
      const el = createDiv({ cls: "ot-autocomplete" });
      el.addEventListener("mousedown", (e) => e.preventDefault());
      (opts?.host ?? activeDocument.body).appendChild(el);
      popup = { el, rows, selected: 0, token, start };
    } else {
      popup.rows = rows;
      popup.selected = 0;
      popup.token = token;
      popup.start = start;
    }
    popup.el.empty();
    popup.rows.forEach((row, i) => {
      const active = i === popup.selected ? " is-active" : "";
      if (row.kind === "create") {
        const item2 = popup.el.createDiv({
          cls: "ot-autocomplete-item ot-autocomplete-create" + active
        });
        item2.createSpan({ cls: "ot-autocomplete-create-text", text: tf("autocomplete.create")(row.name) });
        item2.onclick = () => void acceptCreate(row.name);
        return;
      }
      const item = popup.el.createDiv({ cls: "ot-autocomplete-item" + active });
      item.createSpan({ cls: "ot-autocomplete-prefix", text: prefix });
      item.createSpan({ text: row.name });
      item.onclick = () => {
        accept(row.name);
      };
    });
    if (matches.length > room) {
      popup.el.createDiv({ cls: "ot-autocomplete-more" });
    }
    position();
  };
  const position = () => {
    if (!popup) return;
    const rect = input.getBoundingClientRect();
    popup.el.setCssProps({
      left: `${rect.left}px`,
      top: `${rect.bottom + 4}px`,
      width: `${Math.max(rect.width, 220)}px`
    });
  };
  const completeToken = (prefix, name, token, start) => {
    const quoted = formatAcceptedToken(prefix, name);
    input.value = input.value.slice(0, start) + quoted + input.value.slice(start + token.length);
    const caret = start + quoted.length;
    input.setSelectionRange(caret, caret);
    dismiss();
    input.focus();
    suppressNextShow = true;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    opts?.onComplete?.(input.value);
  };
  const accept = (name) => {
    if (!popup) return;
    completeToken(popup.token[0], name, popup.token, popup.start);
  };
  const acceptCreate = async (name) => {
    const p = popup;
    if (!p || !opts?.onCreate) return;
    const { token, start } = p;
    const prefix = token[0];
    const asked = input.value;
    dismiss();
    busy.creating = true;
    let ok;
    try {
      ok = await opts.onCreate(prefix, name);
    } finally {
      busy.creating = false;
    }
    if (!ok) {
      input.focus();
      return;
    }
    if (input.value !== asked) return;
    completeToken(prefix, name, token, start);
  };
  const stop = (e) => {
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  const onKeyDown = (e) => {
    const p = popup;
    if (!p) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      stop(e);
      const delta = e.key === "ArrowDown" ? 1 : -1;
      const visible = p.rows.length;
      p.selected = (p.selected + delta + visible) % visible;
      const items = p.el.querySelectorAll(".ot-autocomplete-item");
      items.forEach((item, i) => {
        item.classList.toggle("is-active", i === p.selected);
      });
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      stop(e);
      const row = p.rows[p.selected];
      if (!row) return;
      if (row.kind === "create") void acceptCreate(row.name);
      else accept(row.name);
    } else if (e.key === "Escape") {
      stop(e);
      dismiss();
    }
  };
  const onInput = () => {
    if (suppressNextShow) {
      suppressNextShow = false;
      return;
    }
    const cur = currentToken();
    if (cur) show(cur.token, cur.start);
    else dismiss();
  };
  const showAtCaret = () => {
    const cur = currentToken();
    if (cur) show(cur.token, cur.start);
    else dismiss();
  };
  const onKeyUp = (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
      showAtCaret();
    }
  };
  const onBlur = () => {
    window.setTimeout(dismiss, 150);
  };
  input.addEventListener("input", onInput);
  input.addEventListener("keydown", onKeyDown);
  input.addEventListener("keyup", onKeyUp);
  input.addEventListener("click", showAtCaret);
  input.addEventListener("blur", onBlur);
  return {
    destroy() {
      dismiss();
      input.removeEventListener("input", onInput);
      input.removeEventListener("keydown", onKeyDown);
      input.removeEventListener("keyup", onKeyUp);
      input.removeEventListener("click", showAtCaret);
      input.removeEventListener("blur", onBlur);
    },
    isOpen: () => popup !== null,
    isBusy: () => busy.creating
  };
}

// src/tokencreate.ts
var import_obsidian6 = require("obsidian");

// src/notices.ts
var import_obsidian4 = require("obsidian");
function noticeForError(msg, fallback) {
  if (isOfflineFailure(msg)) {
    new import_obsidian4.Notice(t("offline-create"));
  } else {
    new import_obsidian4.Notice(fallback);
  }
}
function noticeForFailure(e, key) {
  const msg = errorMessage(e);
  noticeForError(msg, tf(key)(msg));
  return msg;
}

// src/namemodal.ts
var import_obsidian5 = require("obsidian");
function nameProblem(name, existing) {
  const trimmed = name.trim();
  if (!trimmed) return "empty";
  if (nameHasQuote(trimmed)) return "quote";
  const lower = trimmed.toLowerCase();
  return existing.some((n) => n.toLowerCase() === lower) ? "duplicate" : null;
}
var NameModal = class extends import_obsidian5.Modal {
  constructor(app, opts) {
    super(app);
    this.opts = opts;
  }
  opts;
  busy = false;
  onOpen() {
    const el = this.contentEl;
    el.addClass("opentodo-name-modal");
    this.titleEl.setText(this.opts.title);
    const input = el.createEl("input", { type: "text", cls: "opentodo-name-input" });
    input.placeholder = this.opts.placeholder;
    const hints = el.createDiv({ cls: "opentodo-name-hints" });
    el.createDiv({ cls: "opentodo-quickadd-hint", text: t("name-modal.hint") });
    const footer = el.createDiv({ cls: "opentodo-name-footer" });
    const cancelBtn = footer.createEl("button", { cls: "mod-muted", text: t("cancel") });
    const okBtn = footer.createEl("button", { cls: "mod-cta", text: t("create") });
    const trimmed = () => input.value.trim();
    const existingMatch = (name) => this.opts.existing().find((n) => n.toLowerCase() === name.toLowerCase()) ?? null;
    const refresh = () => {
      hints.empty();
      const name = trimmed();
      const problem = nameProblem(name, this.opts.existing());
      okBtn.disabled = problem !== null;
      if (!name) return;
      if (problem === "quote") {
        hints.createDiv({ cls: "opentodo-name-exists", text: t("name-modal.quote") });
      } else if (problem === "duplicate") {
        const dup = existingMatch(name) ?? name;
        hints.createDiv({ cls: "opentodo-name-exists", text: tf("name-modal.exists")(dup) });
      }
      const lower = name.toLowerCase();
      const matches = this.opts.existing().filter((n) => n.toLowerCase().includes(lower));
      if (matches.length > 0) {
        hints.createDiv({
          cls: "opentodo-name-suggestions",
          text: tf("name-modal.existing")(matches.slice(0, 6).join(", "))
        });
      }
    };
    const submit = async () => {
      if (this.busy) return;
      const name = trimmed();
      if (!name) return;
      if (nameProblem(name, this.opts.existing()) !== null) {
        refresh();
        input.focus();
        return;
      }
      this.busy = true;
      okBtn.disabled = true;
      input.disabled = true;
      let ok;
      try {
        ok = await this.opts.onSubmit(name);
      } finally {
        this.busy = false;
        input.disabled = false;
        okBtn.disabled = false;
      }
      if (ok) this.close();
      else input.focus();
    };
    input.addEventListener("input", refresh);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submit();
      } else if (e.key === "Escape") {
        this.close();
      }
    });
    okBtn.addEventListener("click", () => void submit());
    cancelBtn.addEventListener("click", () => this.close());
    refresh();
    window.setTimeout(() => input.focus(), 10);
  }
};

// src/tokencreate.ts
var RETRY_WINDOW_MS = 12e4;
var retryKeys = /* @__PURE__ */ new Map();
function retryId(prefix, name) {
  return prefix + name.trim();
}
function keyFor(prefix, name) {
  const id = retryId(prefix, name);
  const now = Date.now();
  for (const [k, v] of retryKeys) {
    if (now - v.at > RETRY_WINDOW_MS) retryKeys.delete(k);
  }
  const held = retryKeys.get(id);
  if (held) {
    held.at = now;
    return held.key;
  }
  const key = crypto.randomUUID();
  retryKeys.set(id, { key, at: now });
  return key;
}
async function createTokenEntity(engine, prefix, name) {
  const key = keyFor(prefix, name);
  try {
    if (prefix === "#") {
      const project = await engine.pushCreateProject(name, key);
      retryKeys.delete(retryId(prefix, name));
      new import_obsidian6.Notice(tf("project-created")(project.name));
      return { id: project.id, name: project.name };
    }
    const label = await engine.pushCreateLabel(name, key);
    retryKeys.delete(retryId(prefix, name));
    new import_obsidian6.Notice(tf("label-created")(label.name));
    return { id: label.id, name: label.name };
  } catch (e) {
    noticeForFailure(e, "create-failed");
    return null;
  }
}
function promptCreateToken(app, engine, prefix, onCreated) {
  new NameModal(app, {
    title: t(prefix === "#" ? "command.create-project" : "command.create-label"),
    placeholder: t(prefix === "#" ? "create-project.placeholder" : "create-label.placeholder"),
    existing: () => listNames(engine, prefix),
    onSubmit: async (name) => {
      const created = await createTokenEntity(engine, prefix, name);
      if (created) onCreated?.(created);
      return created !== null;
    }
  }).open();
}
function autocompleteCreate(engine) {
  return async (prefix, name) => await createTokenEntity(engine, prefix, name) !== null;
}

// src/inlineedit.ts
var import_obsidian7 = require("obsidian");
var InlineTitleEditor = class {
  constructor(host) {
    this.host = host;
  }
  host;
  /**
   * The editor open in this block, if any: one at a time. A single boolean
   * was not enough - two rows could each replace their title with a field,
   * and the pending save of the first redrew the block and wiped the second
   * with what had been typed in it (B22).
   */
  open = null;
  /** True while a field is in place: the block postpones its renders. */
  get isOpen() {
    return this.open !== null;
  }
  /** The editor is gone with the DOM (the block unloaded). */
  reset() {
    this.open = null;
  }
  /**
   * Commit the open editor before editing another row. Returns false when the
   * commit was deferred (a "+ Create" POST is in flight): the caller must
   * leave the DOM alone.
   */
  commitOpen() {
    if (!this.open) return true;
    return this.open.commit(true);
  }
  /** Replaces the row's title with an input, Enter saves. */
  edit(task) {
    if (this.open) {
      if (this.open.taskId === task.id) return;
      if (!this.commitOpen()) return;
    }
    const container = this.host.container;
    const titleEl = container.querySelector(
      `[data-task-id="${CSS.escape(task.id)}"] .ot-title`
    );
    if (!titleEl) return;
    const input = container.ownerDocument.body.createEl("input", {
      type: "text",
      cls: "ot-title-input"
    });
    input.value = task.title;
    titleEl.replaceWith(input);
    input.focus();
    input.select();
    const autocomplete = attachAutocomplete(input, this.host.engine, {
      onCreate: autocompleteCreate(this.host.engine)
    });
    this.host.onCleanup(() => autocomplete.destroy());
    let settled = false;
    const release = () => {
      if (this.open?.taskId === task.id) this.open = null;
    };
    const save = async () => {
      if (settled) return;
      settled = true;
      release();
      autocomplete.destroy();
      const raw = input.value.trim();
      const patch = raw ? buildQuickAddPatch(task, parseQuickAdd(raw, this.host.engine)) : {};
      if (Object.keys(patch).length > 0) {
        const outcome = await this.host.updateTask(task.id, patch);
        if (outcome === "sent") new import_obsidian7.Notice(t("title-saved"));
      }
      this.host.render();
    };
    const cancel = () => {
      if (settled) return;
      settled = true;
      release();
      autocomplete.destroy();
      this.host.render();
    };
    const commit = (leaving = false) => {
      if (settled) return true;
      if (autocomplete.isBusy()) return false;
      if (!leaving && autocomplete.isOpen()) return false;
      void save();
      return true;
    };
    this.open = { taskId: task.id, commit };
    input.addEventListener("keydown", (e) => {
      if (autocomplete.isOpen() || autocomplete.isBusy()) return;
      if (e.key === "Enter") {
        input.disabled = true;
        void save();
      } else if (e.key === "Escape") {
        cancel();
      }
    });
    input.addEventListener("blur", () => {
      window.setTimeout(() => {
        if (settled) return;
        if (input.ownerDocument.activeElement === input) return;
        commit();
      }, 250);
    });
  }
};

// src/taskmenu.ts
var import_obsidian11 = require("obsidian");

// src/taskeditor.ts
var import_obsidian10 = require("obsidian");

// src/deletetask.ts
var import_obsidian9 = require("obsidian");

// src/confirmmodal.ts
var import_obsidian8 = require("obsidian");
var ConfirmModal = class extends import_obsidian8.Modal {
  constructor(app, opts) {
    super(app);
    this.opts = opts;
  }
  opts;
  busy = false;
  onOpen() {
    const el = this.contentEl;
    el.addClass("opentodo-confirm");
    this.modalEl.addClass("opentodo-confirm-modal");
    if (this.opts.dimBackground === false) {
      this.dimBackground = false;
    }
    this.titleEl.setText(this.opts.title);
    const footer = el.createDiv({ cls: "opentodo-confirm-footer" });
    const cancelBtn = footer.createEl("button", { cls: "mod-muted", text: t("cancel") });
    const confirmBtn = footer.createEl("button", {
      cls: "mod-warning",
      text: this.opts.confirmLabel
    });
    const run = async () => {
      if (this.busy) return;
      this.busy = true;
      confirmBtn.setAttribute("disabled", "true");
      cancelBtn.setAttribute("disabled", "true");
      try {
        await this.opts.onConfirm();
        this.close();
      } catch (e) {
        noticeForFailure(e, "update-failed");
        this.busy = false;
        confirmBtn.removeAttribute("disabled");
        cancelBtn.removeAttribute("disabled");
      }
    };
    confirmBtn.addEventListener("click", () => void run());
    cancelBtn.addEventListener("click", () => this.close());
    window.setTimeout(() => cancelBtn.focus(), 10);
  }
};

// src/deletetask.ts
function confirmDeleteTask(app, engine, task, opts = {}) {
  new ConfirmModal(app, {
    title: tf("delete-confirm")(task.title),
    confirmLabel: t("delete-task"),
    dimBackground: opts.dimBackground,
    onConfirm: async () => {
      const outcome = await engine.pushDeleteTask(task.id);
      new import_obsidian9.Notice(outcome === "queued" ? t("change-queued") : t("task-deleted"));
      opts.onDeleted?.();
    }
  }).open();
}

// src/taskeditor.ts
function parseDueText(text, engine) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  return parseQuickAdd(trimmed, engine).due;
}
function buildTaskPatch(task, draft, engine) {
  const patch = {};
  const title = draft.title.trim();
  if (title && title !== task.title) patch.title = title;
  const dueText = draft.dueText.trim();
  if (!dueText) {
    if (task.due) patch.due = null;
  } else {
    const due = parseDueText(dueText, engine);
    if (due && !dueEquals(task.due, due)) patch.due = due;
  }
  if (draft.priority !== (task.priority ?? 4)) patch.priority = draft.priority;
  if (draft.projectId !== (task.project_id ?? null)) patch.project_id = draft.projectId;
  const currentLabels = task.labels ?? [];
  const labelsUnchanged = draft.labels.length === currentLabels.length && draft.labels.every((id) => currentLabels.includes(id));
  if (!labelsUnchanged) patch.labels = draft.labels;
  if (draft.description !== (task.description ?? "")) patch.description = draft.description;
  return patch;
}
function dueToText(due) {
  if (!due) return "";
  return due.time ? `${due.date} ${due.time}` : due.date;
}
var MAX_DESCRIPTION_BYTES = 64 * 1024;
function descriptionTooLong(text) {
  return new TextEncoder().encode(text).length > MAX_DESCRIPTION_BYTES;
}
var NEW_PROJECT = "__new__";
var TaskEditorModal = class extends import_obsidian10.Modal {
  constructor(app, engine, task) {
    super(app);
    this.engine = engine;
    this.task = task;
  }
  engine;
  task;
  busy = false;
  onOpen() {
    const el = this.contentEl;
    el.addClass("opentodo-editor");
    this.titleEl.setText(t("edit-task"));
    const titleInput = this.field(el, "editor.title").createEl("input", {
      type: "text",
      cls: "opentodo-editor-input"
    });
    titleInput.value = this.task.title;
    const dueBox = this.field(el, "editor.due");
    const dueRow = dueBox.createDiv({ cls: "opentodo-editor-due-row" });
    const dueInput = dueRow.createEl("input", {
      type: "text",
      cls: "opentodo-editor-input"
    });
    dueInput.placeholder = t("editor.due-placeholder");
    dueInput.value = dueToText(this.task.due);
    const datePicker = dueBox.createEl("input", {
      type: "date",
      cls: "opentodo-editor-date-input",
      attr: { tabindex: "-1", "aria-hidden": "true" }
    });
    const calBtn = dueRow.createEl("button", {
      type: "button",
      cls: "opentodo-editor-cal-btn",
      attr: { "aria-label": t("editor.pick-date"), title: t("editor.pick-date") }
    });
    (0, import_obsidian10.setIcon)(calBtn, "calendar");
    calBtn.addEventListener("click", () => {
      const due = parseDueText(dueInput.value, this.engine);
      datePicker.value = due?.date ?? "";
      try {
        if (typeof datePicker.showPicker === "function") datePicker.showPicker();
        else datePicker.click();
      } catch {
        datePicker.click();
      }
    });
    const preview = dueBox.createDiv({ cls: "opentodo-editor-preview" });
    const refreshPreview = () => {
      preview.empty();
      const text = dueInput.value.trim();
      if (!text) return;
      const due = parseDueText(text, this.engine);
      if (due) {
        const label = due.time ? `${due.date} ${due.time}` : due.date;
        preview.createSpan({ cls: "ot-chip ot-chip-due", text: label });
      } else {
        preview.createSpan({ cls: "opentodo-editor-invalid", text: t("editor.due-invalid") });
      }
    };
    dueInput.addEventListener("input", refreshPreview);
    datePicker.addEventListener("change", () => {
      if (!datePicker.value) return;
      const due = parseDueText(dueInput.value, this.engine);
      dueInput.value = due?.time ? `${datePicker.value} ${due.time}` : datePicker.value;
      refreshPreview();
    });
    refreshPreview();
    const prioRow = this.field(el, "priority").createDiv({
      cls: "opentodo-editor-priorities"
    });
    let priority = this.task.priority ?? 4;
    const prioBtns = [];
    for (const p of [1, 2, 3, 4]) {
      const btn = prioRow.createEl("button", {
        cls: `opentodo-editor-prio p${p}`,
        text: `P${p}`
      });
      btn.addEventListener("click", () => {
        priority = p;
        prioBtns.forEach((b, i) => b.toggleClass("is-on", i + 1 === priority));
      });
      prioBtns.push(btn);
    }
    prioBtns[priority - 1]?.addClass("is-on");
    const projWrap = this.field(el, "editor.project").createDiv({
      cls: "opentodo-editor-select-wrap"
    });
    const projSelect = projWrap.createEl("select", {
      cls: "opentodo-editor-select"
    });
    const noneOpt = projSelect.createEl("option");
    noneOpt.value = "";
    noneOpt.textContent = t("editor.no-project");
    for (const project of this.projectChoices()) {
      const opt = projSelect.createEl("option");
      opt.value = project.id;
      opt.textContent = project.name;
    }
    const newProjOpt = projSelect.createEl("option");
    newProjOpt.value = NEW_PROJECT;
    newProjOpt.textContent = t("editor.new-project");
    projSelect.value = this.task.project_id ?? "";
    projSelect.addEventListener("change", () => {
      if (projSelect.value !== NEW_PROJECT) return;
      projSelect.value = this.task.project_id ?? "";
      this.promptCreate("#", (created) => {
        const opt = projSelect.createEl("option");
        opt.value = created.id;
        opt.textContent = created.name;
        projSelect.value = created.id;
      });
    });
    const projChevron = projWrap.createSpan({ cls: "opentodo-editor-select-chevron" });
    (0, import_obsidian10.setIcon)(projChevron, "chevron-down");
    const labelIds = new Set(this.task.labels ?? []);
    const labelRow = this.field(el, "editor.labels").createDiv({
      cls: "opentodo-editor-labels"
    });
    const renderLabels = () => {
      labelRow.empty();
      for (const label of this.labelChoices()) {
        const chip = labelRow.createEl("button", {
          cls: "ot-chip opentodo-editor-chip",
          text: label.name
        });
        chip.toggleClass("is-on", labelIds.has(label.id));
        chip.addEventListener("click", () => {
          if (labelIds.has(label.id)) {
            labelIds.delete(label.id);
          } else {
            labelIds.add(label.id);
          }
          chip.toggleClass("is-on", labelIds.has(label.id));
        });
      }
      const addChip = labelRow.createEl("button", {
        cls: "ot-chip opentodo-editor-chip opentodo-editor-chip--new",
        text: t("editor.new-label")
      });
      addChip.addEventListener("click", () => {
        this.promptCreate("@", (created) => {
          labelIds.add(created.id);
          renderLabels();
        });
      });
    };
    renderLabels();
    const descInput = this.field(el, "editor.description").createEl("textarea", {
      cls: "opentodo-editor-textarea"
    });
    descInput.rows = 4;
    descInput.value = this.task.description ?? "";
    const footer = el.createDiv({ cls: "opentodo-editor-footer" });
    const deleteBtn = footer.createEl("button", {
      type: "button",
      cls: "mod-warning opentodo-editor-delete",
      text: t("delete-task")
    });
    const cancelBtn = footer.createEl("button", { cls: "mod-muted", text: t("cancel") });
    const saveBtn = footer.createEl("button", { cls: "mod-cta", text: t("editor.save") });
    const save = async () => {
      if (this.busy) return;
      if (descInput.value !== (this.task.description ?? "") && descriptionTooLong(descInput.value)) {
        new import_obsidian10.Notice(t("editor.description-too-long"));
        return;
      }
      const draft = {
        title: titleInput.value,
        dueText: dueInput.value,
        priority,
        projectId: projSelect.value || null,
        labels: [...labelIds],
        description: descInput.value
      };
      const patch = buildTaskPatch(this.task, draft, this.engine);
      if (Object.keys(patch).length === 0) {
        this.close();
        return;
      }
      this.busy = true;
      saveBtn.setAttribute("disabled", "true");
      deleteBtn.setAttribute("disabled", "true");
      try {
        const outcome = await this.engine.pushUpdateTask(this.task.id, patch);
        new import_obsidian10.Notice(outcome === "queued" ? t("change-queued") : t("task-saved"));
        this.close();
      } catch (e) {
        noticeForFailure(e, "update-failed");
        this.busy = false;
        saveBtn.removeAttribute("disabled");
        deleteBtn.removeAttribute("disabled");
      }
    };
    deleteBtn.addEventListener("click", () => {
      confirmDeleteTask(this.app, this.engine, this.task, {
        dimBackground: false,
        onDeleted: () => this.close()
      });
    });
    cancelBtn.addEventListener("click", () => this.close());
    saveBtn.addEventListener("click", () => void save());
    const saveOnEnter = (input) => {
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void save();
        }
      });
    };
    saveOnEnter(titleInput);
    saveOnEnter(dueInput);
    window.setTimeout(() => {
      titleInput.focus();
      titleInput.select();
    }, 10);
  }
  /** Ask for a name and create that project (#) or label (@). */
  promptCreate(prefix, onCreated) {
    promptCreateToken(this.app, this.engine, prefix, onCreated);
  }
  /** Label above a control; the control itself is appended by the caller. */
  field(parent, key) {
    const box = parent.createDiv({ cls: "opentodo-editor-field" });
    box.createDiv({ cls: "opentodo-editor-label", text: t(key) });
    return box;
  }
  projectChoices() {
    return [...this.engine.projects.values()].filter((p) => !p.deleted_at).sort((a, b) => a.name.localeCompare(b.name));
  }
  labelChoices() {
    return [...this.engine.labels.values()].filter((l) => !l.deleted_at).sort((a, b) => a.name.localeCompare(b.name));
  }
};

// src/taskmenu.ts
var QUICK_DUE = [
  { key: "due-today", icon: "calendar-check", offset: 0 },
  { key: "due-tomorrow", icon: "calendar-plus", offset: 1 },
  { key: "due-next-week", icon: "calendar-clock", offset: 7 }
];
function openQueuedMenu(evt, task, host) {
  const menu = new import_obsidian11.Menu();
  menu.addItem(
    (item) => item.setTitle(t("queue.remove")).setIcon("trash").onClick(() => {
      host.engine.dropOutboxItem(task.id);
      new import_obsidian11.Notice(tf("queue.removed")(task.title));
    })
  );
  menu.showAtMouseEvent(evt);
}
function openTaskMenu(evt, task, host) {
  const menu = new import_obsidian11.Menu();
  for (const { key, icon, offset } of QUICK_DUE) {
    menu.addItem(
      (item) => item.setTitle(t(key)).setIcon(icon).onClick(async () => {
        const patch = quickDuePatch(task, addDays(todayStr(), offset));
        if (!patch) return;
        await host.updateTask(task.id, patch);
      })
    );
  }
  if (task.due) {
    menu.addItem(
      (item) => item.setTitle(t("clear-due")).setIcon("calendar-x").onClick(async () => {
        await host.updateTask(task.id, { due: null });
      })
    );
  }
  menu.addSeparator();
  for (const p of [1, 2, 3, 4]) {
    menu.addItem(
      (item) => item.setTitle(`${t("priority")} P${p}`).onClick(async () => {
        await host.updateTask(task.id, { priority: p });
      })
    );
  }
  menu.addSeparator();
  menu.addItem(
    (item) => item.setTitle(t("edit-task")).setIcon("square-pen").onClick(() => {
      new TaskEditorModal(host.app, host.engine, task).open();
    })
  );
  menu.addItem(
    (item) => item.setTitle(t("view-on-server")).setIcon("external-link").onClick(() => {
      host.openInApp(task);
    })
  );
  menu.addItem(
    (item) => item.setTitle(t("add-subtask")).setIcon("git-branch").onClick(() => {
      host.addSubtask(task);
    })
  );
  menu.addItem(
    (item) => item.setTitle(t("delete-task")).setIcon("trash-2").onClick(() => {
      confirmDeleteTask(host.app, host.engine, task);
    })
  );
  menu.showAtMouseEvent(evt);
}

// src/subtaskmodal.ts
var import_obsidian12 = require("obsidian");
function subtaskDefaults(qa, parent) {
  return {
    projectId: parent.project_id,
    due: qa.due ?? parent.due,
    labels: qa.labels,
    priority: qa.priority,
    ignoredProject: qa.projectId !== null && qa.projectId !== parent.project_id ? qa.projectId : null
  };
}
var SubtaskModal = class extends import_obsidian12.Modal {
  constructor(app, engine, parent) {
    super(app);
    this.engine = engine;
    this.parent = parent;
  }
  engine;
  parent;
  busy = false;
  autocomplete = null;
  onOpen() {
    const el = this.contentEl;
    this.modalEl.addClass("opentodo-subtask-modal");
    this.titleEl.setText(t("subtask-of").replace("{title}", this.parent.title));
    const input = el.createEl("input", {
      type: "text",
      cls: "opentodo-subtask-input",
      placeholder: t("subtask-placeholder")
    });
    const footer = el.createDiv({ cls: "opentodo-subtask-footer" });
    const cancelBtn = footer.createEl("button", { cls: "mod-muted", text: t("cancel") });
    const okBtn = footer.createEl("button", { cls: "mod-cta", text: t("create") });
    const create = async () => {
      if (this.busy) return;
      const raw = input.value.trim();
      if (!raw) return this.close();
      const qa = parseQuickAdd(raw, this.engine);
      if (!qa.title) {
        input.focus();
        return;
      }
      this.busy = true;
      input.disabled = true;
      okBtn.setAttribute("disabled", "true");
      try {
        const plan = subtaskDefaults(qa, this.parent);
        const created = await this.engine.pushCreateSubtask(this.parent.id, qa.title, {
          projectId: plan.projectId,
          due: plan.due,
          labels: plan.labels,
          priority: plan.priority
        });
        if (plan.ignoredProject) {
          const name = this.engine.getProjectName(plan.ignoredProject) ?? plan.ignoredProject;
          new import_obsidian12.Notice(t("subtask-project-ignored").replace("{name}", name));
        }
        new import_obsidian12.Notice(created.pending ? tf("task-queued")(created.title) : tf("task-created")(qa.title));
        this.close();
      } catch (e) {
        noticeForFailure(e, "create-failed");
        this.busy = false;
        input.disabled = false;
        okBtn.removeAttribute("disabled");
        input.focus();
      }
    };
    this.autocomplete = attachAutocomplete(input, this.engine, {
      onCreate: autocompleteCreate(this.engine),
      prefixes: ["@"]
    });
    input.addEventListener("keydown", (e) => {
      if (this.autocomplete?.isOpen() || this.autocomplete?.isBusy()) return;
      if (e.key === "Enter") {
        e.preventDefault();
        void create();
      } else if (e.key === "Escape") {
        this.close();
      }
    });
    okBtn.addEventListener("click", () => void create());
    cancelBtn.addEventListener("click", () => this.close());
    window.setTimeout(() => input.focus(), 10);
  }
  onClose() {
    this.autocomplete?.destroy();
    this.autocomplete = null;
  }
};

// src/renderer.ts
var PRIORITY_CSS_VARS = {
  1: "var(--ot-p1)",
  2: "var(--ot-p2)",
  3: "var(--ot-p3)",
  4: "var(--ot-p4)"
};
function drawSubtaskRing(el, progress) {
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  const svg = el.createSvg("svg", {
    cls: "ot-subtask-ring",
    attr: { viewBox: "0 0 16 16", "aria-hidden": "true" }
  });
  svg.createSvg("circle", {
    cls: "ot-ring-track",
    attr: { cx: 8, cy: 8, r: radius }
  });
  if (progress <= 0) return;
  svg.createSvg("circle", {
    cls: "ot-ring-value",
    attr: {
      cx: 8,
      cy: 8,
      r: radius,
      // One dash as long as the done share, then a gap at least as long as
      // the whole circle: nothing is drawn twice.
      "stroke-dasharray": `${circumference * progress} ${circumference}`
    }
  });
}
var ShortcodeRenderer = class extends import_obsidian13.MarkdownRenderChild {
  constructor(containerEl, source, engine, serverUrl, onCreateTask, sourcePath, vaultName, app, display, configured, openSettings) {
    super(containerEl);
    this.source = source;
    this.engine = engine;
    this.serverUrl = serverUrl;
    this.onCreateTask = onCreateTask;
    this.sourcePath = sourcePath;
    this.vaultName = vaultName;
    this.app = app;
    this.display = display;
    this.configured = configured;
    this.openSettings = openSettings;
    this.inlineEditor = new InlineTitleEditor({
      engine: this.engine,
      container: this.containerEl,
      updateTask: (id, patch) => this.updateTaskSafe(id, patch),
      render: () => this.render(),
      onCleanup: (fn) => this.onunloadCleanup.push(fn)
    });
    this.menuHost = {
      app: this.app,
      engine: this.engine,
      updateTask: (id, patch) => this.updateTaskSafe(id, patch),
      openInApp: (task) => this.openTaskInApp(task),
      addSubtask: (parent) => this.addSubtaskTo(parent)
    };
    try {
      const opts = parseBlockOptions(source);
      this.sortMode = opts.sortMode;
      this.sortDesc = opts.sortDesc;
      this.limit = opts.limit;
      this.more = opts.more;
      this.showSubtasks = opts.subtasks;
      this.showSections = opts.sections;
      this.showCompleted = opts.showCompleted;
      this.noinput = opts.noinput;
      this.noMeta = opts.nometa;
      this.visibleCount = this.more ?? 0;
      const filter = parseFilter(opts.filterSource);
      this.filter = filter;
      this.pinnedToProject = filterPinsProject(this.filter);
    } catch (e) {
      this.parseError = errorMessage(e);
    }
  }
  source;
  engine;
  serverUrl;
  onCreateTask;
  sourcePath;
  vaultName;
  app;
  display;
  configured;
  openSettings;
  /**
   * The block's filter. A filter that does not parse leaves the empty node
   * (every open task) and sets `parseError`: render stops on the error before
   * the filter is ever read, so no guard or non-null assertion is needed
   * (R25).
   */
  filter = { type: "all" };
  parseError = null;
  unsubscribe = null;
  sortMode = null;
  sortDesc = false;
  limit = null;
  more = null;
  showSubtasks = false;
  showSections = false;
  showCompleted = false;
  noinput = false;
  noMeta = false;
  /**
   * True when the block's filter names a project (#Work, ##Work): its section
   * headers then print the section name alone (see sectionHeaderText).
   */
  pinnedToProject = false;
  visibleCount = 0;
  sectionVisibleCounts = /* @__PURE__ */ new Map();
  /** Memo of the filtered list, keyed on the store version and the day. */
  selection = new SelectionMemo();
  /**
   * Text typed in the block's "add a task" field, kept across renders: a
   * poll, or creating a project/label, notifies the store and redraws the
   * block — the field must not lose what is being typed.
   */
  newTaskDraft = "";
  /** The live "add a task" field of the current render, if any. */
  newTaskInput = null;
  /**
   * True while a "+ Create" POST from that field is in flight. Kept here, not
   * in the autocomplete: the POST notifies the store, the block is redrawn
   * and the field replaced, and the rebuilt autocomplete must still know the
   * token in the box is not resolved yet.
   */
  newTaskBusy = { creating: false };
  /**
   * The inline title editor of this block (src/inlineedit.ts): rendering while
   * a field is open would destroy it (blurring it, which saves the half-typed
   * text), so renders are postponed until it closes (B22).
   */
  inlineEditor;
  /** What the context menus need from this block (src/taskmenu.ts). */
  menuHost;
  /** Per-render cleanables (autocomplete popups) — flushed onunload
   * and before each full re-render via `cleanupTransient()`. */
  onunloadCleanup = [];
  /**
   * Subtasks of every task in the account, by parent id, rebuilt on each
   * render: the "2/3" badge must show on a task whose subtasks are not
   * listed in the block (`subtasks` option off).
   */
  subtaskCounts = /* @__PURE__ */ new Map();
  onload() {
    this.subscribe();
    this.render();
  }
  subscribe() {
    const cb = () => this.render();
    this.engine.addListener(cb);
    this.unsubscribe = () => this.engine.removeListener(cb);
  }
  /**
   * The plugin rebuilds its SyncEngine on connect/disconnect — follow the
   * new instance so the block keeps receiving updates and redraws.
   */
  setEngine(engine) {
    if (engine === this.engine) return;
    this.unsubscribe?.();
    this.engine = engine;
    this.selection.invalidate();
    this.subscribe();
    this.render();
  }
  onunload() {
    this.unsubscribe?.();
    for (const fn of this.onunloadCleanup) fn();
    this.onunloadCleanup = [];
    this.inlineEditor.reset();
  }
  render() {
    if (this.inlineEditor.isOpen) return;
    const el = this.containerEl;
    const hadFocus = this.newTaskInput !== null && el.ownerDocument.activeElement === this.newTaskInput;
    for (const fn of this.onunloadCleanup) fn();
    this.onunloadCleanup = [];
    this.newTaskInput = null;
    el.empty();
    el.addClass("opentodo-shortcode");
    try {
      this.renderInner(el);
    } catch (e) {
      el.createDiv({ cls: "opentodo-error", text: tf("render-error")(errorMessage(e)) });
    }
    const live = this.liveNewTaskInput();
    if (hadFocus && live) {
      live.focus();
      const end = live.value.length;
      live.setSelectionRange(end, end);
    }
  }
  /** The "add a task" field of the current DOM, if it was rendered. */
  liveNewTaskInput() {
    return this.newTaskInput;
  }
  renderInner(el) {
    if (this.parseError) {
      el.createDiv({ cls: "opentodo-error", text: tf("filter-error")(this.parseError) });
      return;
    }
    const stage = emptyStage({
      configured: this.configured(),
      loaded: this.engine.loaded,
      taskCount: this.engine.tasks.size,
      loadError: this.engine.loadError
    });
    if (stage === "not-connected") {
      this.renderBanner(el, t("not-connected"), "settings");
      return;
    }
    if (stage === "error") {
      const msg = this.engine.loadError ?? "";
      this.renderBanner(
        el,
        isOfflineFailure(msg) ? t("load-error-offline") : tf("load-error")(msg)
      );
      return;
    }
    if (stage === "loading") {
      el.createDiv({ cls: "ot-loading", text: t("loading") });
      return;
    }
    const allTasks = Array.from(this.engine.tasks.values());
    this.subtaskCounts = subtaskCounts(allTasks);
    const matched = this.filterTasks(allTasks);
    if (!this.engine.loaded && this.engine.loadError) this.renderBanner(el, t("offline-cache"));
    const header = el.createDiv({ cls: "ot-header" });
    const openCount = matched.filter((t2) => !t2.completed_at).length;
    const doneCount = matched.filter((t2) => t2.completed_at).length;
    const countEl = header.createSpan({ cls: "ot-count" });
    countEl.setText(tf("task-count")(openCount, doneCount));
    header.createSpan({ cls: "ot-header-sep", text: "\xB7" });
    const refreshBtn = header.createEl("button", { cls: "ot-refresh-btn" });
    (0, import_obsidian13.setIcon)(refreshBtn, "refresh-cw");
    refreshBtn.setAttribute("aria-label", t("refresh"));
    refreshBtn.addEventListener("click", () => {
      refreshBtn.setAttribute("disabled", "true");
      const run = this.engine.loaded ? this.engine.refresh() : this.engine.retry();
      run.catch(() => {
      }).finally(() => this.render());
    });
    if (!this.noinput && this.display().allowCreate) {
      this.renderNewTaskInput(el);
    }
    if (matched.length === 0) {
      el.createDiv({ cls: "ot-empty", text: t("empty") });
    } else if (this.showSections) {
      this.renderWithSections(el, matched);
    } else {
      this.renderTaskList(el, matched);
    }
  }
  /**
   * Red banner drawn in the block: the load error when there is nothing to
   * show, the offline line when the cached tasks are on screen, the "not
   * connected" line when the plugin has no credentials at all.
   *
   * The action is the link at the end of the sentence: "Retry" for a load
   * that failed (a new attempt can go through), "settings" for the "not
   * connected" line (it opens the plugin's own settings tab, where the
   * address and the token are entered), and none when there is neither.
   */
  renderBanner(el, text, action = "retry") {
    const banner = el.createDiv({ cls: "opentodo-error" });
    banner.createSpan({ text });
    if (action === "none") return;
    banner.appendText(" ");
    const link = banner.createEl("button", {
      cls: "ot-retry-link",
      text: action === "retry" ? t("retry") : t("open-settings")
    });
    if (action === "settings") {
      link.addEventListener("click", () => this.openSettings());
      return;
    }
    link.addEventListener("click", () => {
      link.setAttribute("disabled", "true");
      link.setText(t("loading"));
      void this.engine.retry();
    });
  }
  /**
   * Filter + subtask expansion + sort, shared by both render paths. Memoized
   * on the store version and the day: a notification that changed nothing for
   * this block (another block's write, another task's edit) does not re-run
   * the filter.
   */
  filterTasks(allTasks) {
    return this.selection.select(
      { version: this.engine.version, today: todayStr() },
      () => selectTasks(allTasks, this.filter, this.engine, {
        includeCompleted: this.showCompleted,
        subtasks: this.showSubtasks,
        sortMode: this.sortMode,
        sortDesc: this.sortDesc
      })
    );
  }
  renderTaskList(el, tasks) {
    const page = pageTasks(tasks, {
      limit: this.limit,
      more: this.more,
      visible: this.visibleCount
    });
    this.visibleCount = page.visible;
    const listEl = el.createDiv({ cls: "ot-task-list" });
    this.renderTaskItems(listEl, page.display);
    if (page.showMore) {
      this.moreButton(el, page.remaining, () => {
        this.visibleCount += page.next;
        this.render();
      });
    }
  }
  /**
   * "Show more (N)" button under a block or a section: the click grows the
   * visible rows by one step and redraws (where the count lives stays with
   * the caller). N is the number of rows still hidden (Page.remaining), so a
   * reader sees how much is left; the click itself adds the step
   * (Page.next), which is the `more` option capped by what is left.
   */
  moreButton(parent, remaining, grow) {
    const btn = parent.createEl("button", {
      cls: "ot-more-btn",
      text: tf("show-more")(remaining)
    });
    btn.addEventListener("click", grow);
  }
  renderWithSections(el, tasks) {
    for (const group of groupBySection(
      tasks,
      this.showSubtasks,
      (task) => sectionOf(task, this.engine)?.id ?? null
    )) {
      this.renderSectionBlock(el, group.sectionId, group.roots, group.children);
    }
  }
  renderSectionBlock(el, sectionId, tasks, subtasksByParent) {
    const sectionKey = sectionId ?? "__none__";
    const sectionName = sectionId ? this.engine.getSectionName(sectionId) ?? sectionId : null;
    const wrapper = el.createDiv({ cls: "ot-section" });
    if (sectionName) {
      const header = sectionHeaderText(
        sectionName,
        this.sectionProjectName(sectionId, tasks),
        this.pinnedToProject
      );
      wrapper.createDiv({ cls: "ot-section-header", text: header });
    }
    const stored = this.sectionVisibleCounts.get(sectionKey) ?? this.more ?? 0;
    const paged = pageRows(tasks, subtasksByParent, {
      limit: this.limit,
      more: this.more,
      visible: stored
    });
    const listEl = wrapper.createDiv({ cls: "ot-task-list" });
    this.renderRows(listEl, paged.roots, paged.children);
    if (paged.page.showMore) {
      this.moreButton(wrapper, paged.page.remaining, () => {
        this.sectionVisibleCounts.set(sectionKey, paged.page.visible + paged.page.next);
        this.render();
      });
    }
  }
  /**
   * Project of a section group, for its header: the section's own project, or
   * the project of its first task when the section entity is not in the store.
   */
  sectionProjectName(sectionId, tasks) {
    if (!sectionId) return null;
    const projectId = this.engine.sections.get(sectionId)?.project_id ?? tasks[0]?.project_id ?? null;
    return this.engine.getProjectName(projectId);
  }
  renderTaskItems(listEl, displayTasks) {
    const { roots, children } = splitRoots(displayTasks, this.showSubtasks);
    this.renderRows(listEl, roots, children);
  }
  /** Draw the roots of a list, each with its listed subtasks indented under it. */
  renderRows(listEl, roots, childrenOf) {
    for (const task of roots) {
      const children = childrenOf.get(task.id);
      this.renderTask(listEl, task, 0, children);
      if (children) {
        const subList = listEl.createDiv({ cls: "ot-subtask-group" });
        for (const child of children) {
          this.renderTask(subList, child, 1);
        }
      }
    }
  }
  renderTask(listEl, task, depth = 0, children) {
    const today = todayStr();
    const state = rowState(task, {
      depth,
      // Listed subtasks (the `subtasks` option) drop the row's bottom border;
      // the metadata line below counts the task's subtasks either way.
      hasChildren: (children?.length ?? 0) > 0,
      today
    });
    const meta = metaParts(task, this.engine, {
      subtasks: this.subtaskCounts.get(task.id) ?? null,
      today
    });
    const row = listEl.createDiv({ cls: "ot-task" });
    row.setAttribute("data-task-id", task.id);
    for (const cls of state.classes) row.addClass(cls);
    const prio = state.priority;
    const color = PRIORITY_CSS_VARS[prio] ?? PRIORITY_CSS_VARS[4];
    const pending = state.pending;
    const queued = state.queued;
    const inlineEdit = this.display().inlineEdit;
    const canEdit = this.display().allowEdit;
    const checkWrap = row.createDiv({ cls: "ot-check-wrap" });
    const markCls = "ot-check" + (task.completed_at ? " ot-check--done" : "");
    if (canEdit) {
      const checkBtn = checkWrap.createEl("button", { cls: markCls });
      checkBtn.style.setProperty("--ot-prio-color", color);
      checkBtn.setAttribute("aria-label", tf("task-checkbox")(Boolean(task.completed_at)));
      if (task.completed_at) (0, import_obsidian13.setIcon)(checkBtn, "check");
      checkBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        checkBtn.setAttribute("disabled", "true");
        const toggle = task.completed_at ? this.engine.pushReopenTask(task.id) : this.engine.pushCompleteTask(task.id);
        toggle.then((outcome) => this.notifyQueued(outcome)).catch((e2) => {
          noticeForFailure(e2, "update-failed");
          checkBtn.removeAttribute("disabled");
        });
      });
    } else {
      const checkMark = checkWrap.createDiv({ cls: markCls + " ot-check--static" });
      checkMark.style.setProperty("--ot-prio-color", color);
      if (task.completed_at) (0, import_obsidian13.setIcon)(checkMark, "check");
    }
    const body = row.createDiv({ cls: "ot-task-body" });
    const titleRow = body.createDiv({ cls: "ot-title-row" });
    const titleEl = titleRow.createSpan({ cls: "ot-title", text: task.title });
    titleEl.setAttribute("role", "button");
    titleEl.setAttribute("tabindex", "0");
    if (!canEdit || !inlineEdit) titleEl.addClass("ot-title--open");
    if (queued) {
      const badge = titleRow.createSpan({ cls: "ot-pending-badge", text: t("badge.pending") });
      badge.setAttribute("title", t("badge.pending"));
    }
    if (canEdit) {
      const addSubBtn = titleRow.createEl("button", { cls: "ot-add-subtask-btn" });
      (0, import_obsidian13.setIcon)(addSubBtn, "plus");
      addSubBtn.setAttribute("aria-label", t("add-subtask"));
      addSubBtn.setAttribute("title", t("add-subtask"));
      addSubBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.addSubtaskTo(task);
      });
    }
    const activateTask = (modifierClick) => {
      if (this.containerEl.ownerDocument.getSelection()?.toString()) return;
      if (!canEdit || modifierClick) {
        if (!pending) this.openTaskInApp(task);
        return;
      }
      if (inlineEdit) this.inlineEditor.edit(task);
      else new TaskEditorModal(this.app, this.engine, task).open();
    };
    titleEl.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      activateTask(e.ctrlKey || e.metaKey);
    });
    titleEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activateTask(e.ctrlKey || e.metaKey);
      }
    });
    row.addClass("ot-task--clickable");
    row.addEventListener("click", (e) => {
      e.preventDefault();
      activateTask(e.ctrlKey || e.metaKey);
    });
    if (pending) {
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openQueuedMenu(e, task, this.menuHost);
      });
    } else if (canEdit) {
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openTaskMenu(e, task, this.menuHost);
      });
    }
    if (hasMetadata(meta) && !this.noMeta && this.display().showMeta) {
      this.renderMeta(body.createDiv({ cls: "ot-meta" }), meta);
    }
  }
  /**
   * One badge of a metadata line: the span (with its class and optional
   * tooltip), an icon and a text. The six badges were the same trio of DOM
   * calls written out six times (R28).
   */
  metaBadge(parent, cls, text, icon, iconCls, title) {
    const el = parent.createSpan({ cls, attr: title ? { title } : void 0 });
    (0, import_obsidian13.setIcon)(el.createSpan({ cls: iconCls }), icon);
    el.createSpan({ text });
    return el;
  }
  /**
   * The metadata line under a task title: due date, priority, project,
   * recurrence and habit badges, subtask count with its ring, labels. What
   * there is to draw comes from `metaParts` (see tasklist.ts), the same object
   * `hasMetadata` read: the line cannot come out empty (R26).
   */
  renderMeta(meta, parts) {
    if (parts.due) {
      const label = formatDueLabel(parts.due.date);
      const dueEl = this.metaBadge(
        meta,
        "ot-due",
        parts.due.time ? `${label} ${parts.due.time}` : label,
        "calendar",
        "ot-due-icon"
      );
      if (parts.overdue) dueEl.addClass("ot-due--overdue");
    }
    const prio = parts.priority;
    if (prio < 4) {
      this.metaBadge(meta, `ot-prio ot-prio--${prio}`, `P${prio}`, "bar-chart-2", "ot-prio-icon");
    }
    if (parts.project) {
      this.metaBadge(meta, "ot-project", parts.project, "folder", "ot-project-icon");
    }
    if (parts.recurrence) {
      this.metaBadge(
        meta,
        "ot-recurrence",
        t("badge.recurring"),
        "repeat",
        "ot-badge-icon",
        t("badge.recurring")
      );
    }
    if (parts.habit) {
      this.metaBadge(meta, "ot-habit", t("badge.habit"), "flame", "ot-badge-icon", t("badge.habit"));
    }
    if (parts.subtaskBadge) {
      const subEl = meta.createSpan({ cls: "ot-subtask-count" });
      drawSubtaskRing(subEl.createSpan({ cls: "ot-subtask-icon" }), parts.subtaskProgress ?? 0);
      subEl.createSpan({ text: parts.subtaskBadge });
    }
    for (const name of parts.labels) {
      meta.createSpan({ cls: "ot-label", text: name });
    }
  }
  /** Open the task page on the OpenTodo server in a new tab. */
  openTaskInApp(task) {
    const win = this.containerEl.ownerDocument.defaultView ?? window;
    win.open(
      `${this.serverUrl()}/?task=${encodeURIComponent(task.id)}`,
      "_blank",
      "noopener"
    );
  }
  /**
   * PATCH wrapper with error notice. Returns how the write ended (null when
   * it failed) so the caller can word its own notice: a change made offline
   * waits in the queue instead of failing.
   */
  async updateTaskSafe(id, patch) {
    try {
      const outcome = await this.engine.pushUpdateTask(id, patch);
      this.notifyQueued(outcome);
      return outcome;
    } catch (e) {
      noticeForFailure(e, "update-failed");
      return null;
    }
  }
  /** Say that a change was kept in the queue (the server was unreachable). */
  notifyQueued(outcome) {
    if (outcome === "queued") new import_obsidian13.Notice(t("change-queued"));
  }
  /**
   * Modal asking for a subtask title, creating it under `parent`.
   * Replaces window.prompt, which is broken in Obsidian mobile webviews.
   */
  addSubtaskTo(parent) {
    new SubtaskModal(this.app, this.engine, parent).open();
  }
  renderNewTaskInput(el) {
    const row = el.createDiv({ cls: "ot-new-task" });
    const plusIcon = row.createSpan({ cls: "ot-new-plus" });
    (0, import_obsidian13.setIcon)(plusIcon, "plus");
    const input = row.createEl("input", {
      type: "text",
      cls: "ot-new-input",
      placeholder: t("add-task")
    });
    input.value = this.newTaskDraft;
    this.newTaskInput = input;
    input.addEventListener("input", () => {
      this.newTaskDraft = input.value;
    });
    const autocomplete = attachAutocomplete(input, this.engine, {
      onCreate: autocompleteCreate(this.engine),
      busyState: this.newTaskBusy,
      onComplete: (value) => {
        this.newTaskDraft = value;
        if (this.newTaskInput && this.newTaskInput !== input) {
          this.newTaskInput.value = value;
        }
      }
    });
    this.onunloadCleanup.push(() => autocomplete.destroy());
    input.addEventListener("keydown", (e) => {
      if (autocomplete.isOpen() || autocomplete.isBusy()) return;
      if (e.key === "Enter" && input.value.trim()) {
        const qa = parseQuickAdd(input.value.trim(), this.engine);
        if (!qa.title) {
          input.focus();
          return;
        }
        input.disabled = true;
        const filterDefaults = extractDefaults(this.filter, this.engine);
        const merged = {
          projectId: qa.projectId ?? filterDefaults.projectId,
          due: qa.due ?? filterDefaults.due
        };
        this.onCreateTask(qa.title, merged, qa.labels, qa.priority).then((created) => {
          const field = this.newTaskInput ?? input;
          if (created) {
            this.newTaskDraft = "";
            field.value = "";
          }
          field.disabled = false;
          field.focus();
        }).catch(() => {
          const field = this.newTaskInput ?? input;
          field.disabled = false;
          field.focus();
        });
      }
    });
  }
};

// src/blockbuilder.ts
var import_obsidian14 = require("obsidian");
var DATE_VALUE_CHOICES = ["today", "tomorrow", "yesterday", "friday", "this week", "next week", "next month"];
var KEYWORD_CHOICES = ["overdue", "today", "tomorrow", "someday", "blocked", "available", "assigned", "unassigned", "origin", "notes", "sector", "carried", "billable", "area", "tracked", "completed", "no date", "no project", "no labels"];
var BlockBuilderModal = class extends import_obsidian14.Modal {
  constructor(app, engine, onInsert, activeEditor) {
    super(app);
    this.engine = engine;
    this.onInsert = onInsert;
    this.activeEditor = activeEditor;
  }
  engine;
  onInsert;
  activeEditor;
  conditions = [];
  connector = "and";
  opts = {
    sort: "",
    sortDesc: false,
    limit: null,
    more: null,
    subtasks: false,
    sections: false,
    showCompleted: false,
    noinput: false,
    noMeta: false
  };
  onOpen() {
    this.contentEl.addClass("opentodo-builder");
    this.titleEl.setText(t("builder.title"));
    this.renderAll();
  }
  /* ── Full re-render (state is small, no granularity needed) ── */
  renderAll() {
    const el = this.contentEl;
    el.empty();
    el.createEl("h3", { text: t("builder.filter") });
    const condHost = el.createDiv({ cls: "opentodo-builder-conditions" });
    this.conditions.forEach((cond, idx) => {
      condHost.appendChild(this.renderConditionRow(cond, idx));
    });
    condHost.createEl("button", {
      cls: "opentodo-builder-add",
      text: t("builder.add-condition")
    }).onclick = () => {
      this.conditions.push({ type: "keyword", op: "=", value: "overdue" });
      this.renderAll();
    };
    el.createEl("h3", { text: t("builder.options") });
    this.renderOptions(el);
    el.createEl("h3", { text: t("builder.code-preview") });
    const preview = el.createDiv({ cls: "opentodo-builder-code" });
    preview.setText(this.buildCode());
    const copyBtn = el.createEl("button", {
      cls: "opentodo-builder-copy mod-cta",
      text: t("builder.copy")
    });
    copyBtn.onclick = async () => {
      await navigator.clipboard.writeText(this.buildCode());
      new import_obsidian14.Notice(t("builder.copied"));
    };
    el.appendChild(copyBtn);
    el.createEl("h3", { text: t("builder.task-preview") });
    const listEl = el.createDiv({ cls: "opentodo-builder-tasks" });
    const matchCount = this.renderTaskPreview(listEl);
    const footer = el.createDiv({ cls: "opentodo-builder-footer" });
    const info = footer.createDiv({ cls: "opentodo-builder-info" });
    info.setText(tf("builder.match-count")(matchCount));
    const actions = footer.createDiv({ cls: "opentodo-builder-actions" });
    actions.createEl("button", { text: t("builder.cancel") }).onclick = () => this.close();
    if (this.activeEditor()) {
      actions.createEl("button", {
        cls: "mod-cta",
        text: t("builder.insert")
      }).onclick = () => {
        const editor = this.activeEditor();
        if (!editor) return;
        this.onInsert(editor, this.buildCode());
        this.close();
      };
    }
  }
  /* ── One condition row ── */
  renderConditionRow(cond, idx) {
    const row = createDiv({ cls: "opentodo-builder-condition" });
    if (idx > 0) {
      const conn = row.createEl("button", {
        cls: "opentodo-builder-connector",
        text: this.connector === "and" ? t("builder.and") : t("builder.or")
      });
      conn.onclick = () => {
        this.connector = this.connector === "and" ? "or" : "and";
        this.renderAll();
      };
    }
    const typeNames = [
      ["due", t("builder.type.due")],
      ["deadline", t("builder.type.deadline")],
      ["created", t("builder.type.created")],
      ["project", t("builder.type.project")],
      ["noproject", t("builder.type.noproject")],
      ["nolabels", t("builder.type.nolabels")],
      ["label", t("builder.type.label")],
      ["priority", t("builder.type.priority")],
      ["keyword", t("builder.type.keyword")],
      ["search", t("builder.type.search")],
      ["energy", t("builder.type.energy")],
      ["section", t("builder.type.section")]
    ];
    const setType = (v) => {
      cond.type = v;
      cond.op = "=";
      cond.value = defaultValueFor(cond.type, this.engine);
    };
    const typeSelect = createBuilderSelect(
      row,
      typeNames.map(([id, label]) => ({ value: id, label })),
      cond.type,
      (v) => {
        setType(v);
        this.renderAll();
      }
    );
    if (typeSelect.fallback !== null) setType(typeSelect.fallback);
    const valueSelect = (options) => {
      const sel = createBuilderSelect(row, options, cond.value, (v) => {
        cond.value = v;
        this.renderAll();
      });
      if (sel.fallback !== null) cond.value = sel.fallback;
    };
    const isDate = cond.type === "due" || cond.type === "deadline" || cond.type === "created";
    if (isDate) {
      const opSelect = createBuilderSelect(
        row,
        ["=", "<", "<=", ">=", ">"].map((op) => ({ value: op, label: op })),
        cond.op,
        (v) => {
          cond.op = v;
          this.renderAll();
        }
      );
      if (opSelect.fallback !== null) cond.op = opSelect.fallback;
      valueSelect(DATE_VALUE_CHOICES.map((v) => ({ value: v, label: v })));
    } else if (cond.type === "project") {
      const projects = [...this.engine.projects.values()].filter((p) => !p.deleted_at && !p.archived).sort((a, b) => a.name.localeCompare(b.name));
      valueSelect(projects.map((p) => ({ value: p.name, label: "#" + p.name })));
    } else if (cond.type === "label") {
      const labels = [...this.engine.labels.values()].filter((l) => !l.deleted_at).sort((a, b) => a.name.localeCompare(b.name));
      valueSelect(labels.map((l) => ({ value: l.name, label: "@" + l.name })));
    } else if (cond.type === "priority") {
      valueSelect(["p1", "p2", "p3", "p4"].map((v) => ({ value: v, label: v })));
    } else if (cond.type === "keyword") {
      valueSelect(KEYWORD_CHOICES.map((v) => ({ value: v, label: v })));
    } else if (cond.type === "energy") {
      valueSelect(["deep", "medium", "low"].map((v) => ({ value: v, label: v })));
    } else if (cond.type === "search" || cond.type === "section") {
    } else {
    }
    if (cond.type === "search" || cond.type === "section") {
      const input = row.createEl("input", {
        cls: "opentodo-builder-input",
        type: "text"
      });
      input.placeholder = cond.type === "search" ? t("builder.search-placeholder") : t("builder.section-placeholder");
      input.value = cond.value;
      input.oninput = () => {
        cond.value = input.value;
        this.updatePreviewOnly();
      };
    }
    const rm = row.createEl("button", { cls: "opentodo-builder-remove", text: "\u2715" });
    rm.onclick = () => {
      this.conditions.splice(idx, 1);
      this.renderAll();
    };
    return row;
  }
  /* ── Block options ── */
  renderOptions(el) {
    const row = el.createDiv({ cls: "opentodo-builder-optrow" });
    const mkToggle = (label, on, cb) => {
      const b = row.createEl("button", {
        cls: "opentodo-builder-opt" + (on ? " is-on" : ""),
        text: label
      });
      b.onclick = () => {
        cb(!on);
      };
      return b;
    };
    mkToggle(t("builder.opt.subtasks"), this.opts.subtasks, (v) => {
      this.opts.subtasks = v;
      this.renderAll();
    });
    mkToggle(t("builder.opt.sections"), this.opts.sections, (v) => {
      this.opts.sections = v;
      this.renderAll();
    });
    mkToggle(t("builder.opt.show-completed"), this.opts.showCompleted, (v) => {
      this.opts.showCompleted = v;
      this.renderAll();
    });
    mkToggle(t("builder.opt.noinput"), this.opts.noinput, (v) => {
      this.opts.noinput = v;
      this.renderAll();
    });
    mkToggle(t("builder.opt.nometa"), this.opts.noMeta, (v) => {
      this.opts.noMeta = v;
      this.renderAll();
    });
    const sortWrap = row.createDiv({ cls: "opentodo-builder-opt opentodo-builder-opt-select" });
    sortWrap.createSpan({ text: t("builder.opt.sort") });
    const sortSelect = createBuilderSelect(
      sortWrap,
      [
        { value: "", label: t("builder.opt.sort-default") },
        { value: "priority", label: t("builder.opt.sort-priority") },
        { value: "due", label: t("builder.opt.sort-due") },
        { value: "created", label: t("builder.opt.sort-created") },
        { value: "title", label: t("builder.opt.sort-title") }
      ],
      this.opts.sort,
      (v) => {
        this.opts.sort = v;
        this.renderAll();
      }
    );
    if (sortSelect.fallback !== null) this.opts.sort = sortSelect.fallback;
    const desc = sortWrap.createEl("input", { type: "checkbox" });
    desc.checked = this.opts.sortDesc;
    desc.onchange = () => {
      this.opts.sortDesc = desc.checked;
      this.renderAll();
    };
    sortWrap.createSpan({ text: " desc" });
    const limitWrap = row.createDiv({ cls: "opentodo-builder-opt" });
    limitWrap.createSpan({ text: t("builder.opt.limit") });
    const limitInput = limitWrap.createEl("input", {
      type: "number",
      cls: "opentodo-builder-num"
    });
    limitInput.min = "1";
    limitInput.value = this.opts.limit ? String(this.opts.limit) : "";
    limitInput.onchange = () => {
      this.opts.limit = limitInput.value ? parseInt(limitInput.value, 10) : null;
      this.renderAll();
    };
    const moreWrap = row.createDiv({ cls: "opentodo-builder-opt" });
    moreWrap.createSpan({ text: t("builder.opt.more") });
    const moreInput = moreWrap.createEl("input", {
      type: "number",
      cls: "opentodo-builder-num"
    });
    moreInput.min = "1";
    moreInput.value = this.opts.more ? String(this.opts.more) : "";
    moreInput.onchange = () => {
      this.opts.more = moreInput.value ? parseInt(moreInput.value, 10) : null;
      this.renderAll();
    };
  }
  /* ── Code generation ── */
  buildFilterString() {
    return buildFilterCode(this.conditions, this.connector);
  }
  buildCode() {
    const filter = this.buildFilterString().trim();
    const lines = filter ? [filter] : [];
    if (this.opts.sort) lines.push(`sort: ${this.opts.sort}${this.opts.sortDesc ? " desc" : ""}`);
    if (this.opts.limit) lines.push(`limit: ${this.opts.limit}`);
    if (this.opts.more) lines.push(`more: ${this.opts.more}`);
    if (this.opts.subtasks) lines.push("subtasks");
    if (this.opts.sections) lines.push("sections");
    if (this.opts.showCompleted) lines.push("show: completed");
    if (this.opts.noinput) lines.push("noinput");
    if (this.opts.noMeta) lines.push("nometa");
    return "```opentodo\n" + lines.join("\n") + "\n```";
  }
  /* ── Matching tasks (real evaluation via the plugin's filter engine) ── */
  /**
   * The "matching tasks" list of the preview, drawn into `host` (emptied
   * first: a keystroke redraws it without rebuilding the modal, which would
   * take the focus out of the field being typed in). Returns the number of
   * matching tasks, for the footer counter.
   */
  renderTaskPreview(host) {
    host.empty();
    const { tasks, error } = this.matchingTasks();
    if (error) {
      host.createDiv({ cls: "opentodo-builder-empty", text: tf("filter-error")(error) });
      return 0;
    }
    if (tasks.length === 0) {
      host.createDiv({ cls: "opentodo-builder-empty", text: t("builder.no-match") });
      return 0;
    }
    const max = 8;
    tasks.slice(0, max).forEach((task) => {
      const row = host.createDiv({ cls: "opentodo-builder-task" });
      const prio = normalPriority(task.priority);
      const badge = row.createSpan({ cls: "opentodo-builder-prio", text: `p${prio}` });
      badge.style.color = `var(--ot-p${prio})`;
      row.createSpan({ text: task.title });
      const meta = row.createSpan({ cls: "opentodo-builder-meta" });
      const parts = [];
      if (task.due) parts.push(task.due.date);
      const proj = this.engine.getProjectName(task.project_id);
      if (proj) parts.push(proj);
      meta.setText(parts.join(" \xB7 "));
    });
    if (tasks.length > max) {
      host.createDiv({
        cls: "opentodo-builder-more",
        text: tf("builder.match-count")(tasks.length)
      });
    }
    return tasks.length;
  }
  /**
   * An empty filter is an `all` node: `selectTasks` applies the same rules
   * as a rendered block (visibility, root tasks unless the filter targets
   * subtasks, the `subtasks` expansion, `show: completed`, the chosen sort),
   * so the preview and its counter cannot promise rows the block hides. A
   * filter that does not parse comes back as an error, not as an empty list.
   */
  matchingTasks() {
    try {
      const node = parseFilter(this.buildFilterString());
      const tasks = selectTasks([...this.engine.tasks.values()], node, this.engine, {
        includeCompleted: this.opts.showCompleted,
        subtasks: this.opts.subtasks,
        sortMode: this.opts.sort === "" ? null : this.opts.sort,
        sortDesc: this.opts.sortDesc
      });
      return { tasks, error: null };
    } catch (e) {
      return { tasks: [], error: errorMessage(e) };
    }
  }
  /**
   * Keystroke-level refresh of the preview: the generated code, the list of
   * matching tasks and its counter, without rebuilding the modal (which would
   * take the focus out of the field being typed in). It used to refresh the
   * code only, so the list and the counter stayed on the previous value.
   */
  updatePreviewOnly() {
    const code = this.contentEl.querySelector(".opentodo-builder-code");
    if (code) code.setText(this.buildCode());
    const list = this.contentEl.querySelector(".opentodo-builder-tasks");
    if (!list) return;
    const count = this.renderTaskPreview(list);
    const info = this.contentEl.querySelector(".opentodo-builder-info");
    if (info) info.setText(tf("builder.match-count")(count));
  }
};
function buildFilterCode(conditions, connector) {
  return conditions.map((cond) => {
    switch (cond.type) {
      case "due":
      case "deadline":
      case "created":
        return `${cond.type} ${cond.op} ${cond.value}`;
      case "project":
        return cond.value ? `#${quoteNameIfNeeded(cond.value)}` : "";
      case "noproject":
        return "no project";
      case "nolabels":
        return "no labels";
      case "label":
        return cond.value ? `@${quoteNameIfNeeded(cond.value)}` : "";
      case "priority":
        return cond.value;
      case "keyword":
        return cond.value;
      case "search":
        return `search:${quoteNameIfNeeded(cond.value || "\u2026")}`;
      case "energy":
        return `energy:${cond.value}`;
      case "section":
        return `section:${quoteNameIfNeeded(cond.value || "\u2026")}`;
    }
  }).filter(Boolean).join(connector === "and" ? " & " : " | ");
}
function defaultValueFor(type, engine) {
  switch (type) {
    case "due":
    case "deadline":
    case "created":
      return "today";
    case "project": {
      const p = [...engine.projects.values()].filter((x) => !x.deleted_at && !x.archived).sort((a, b) => a.name.localeCompare(b.name))[0];
      return p?.name ?? "";
    }
    case "label":
      return "";
    case "priority":
      return "p1";
    case "keyword":
      return "overdue";
    case "energy":
      return "deep";
    default:
      return "";
  }
}
function quoteNameIfNeeded(name) {
  if (!/[\s&|!()=<>"]/.test(name) && !/^[#@]/.test(name)) return name;
  const escaped = name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}
function createBuilderSelect(host, options, current, onChange) {
  const sel = host.createEl("select", { cls: "opentodo-builder-select" });
  let matched = false;
  for (const o of options) {
    const opt = sel.createEl("option");
    opt.value = o.value;
    opt.textContent = o.label;
    if (o.value === current) {
      opt.selected = true;
      matched = true;
    }
  }
  let fallback = null;
  if (!matched && options.length > 0) {
    fallback = options[0].value;
    sel.value = fallback;
  }
  sel.onchange = () => onChange(sel.value);
  return { el: sel, fallback };
}

// src/quickaddmodal.ts
var import_obsidian15 = require("obsidian");
var QuickAddModal = class extends import_obsidian15.Modal {
  constructor(app, engine, onCreateTask, sourcePath) {
    super(app);
    this.engine = engine;
    this.onCreateTask = onCreateTask;
    this.sourcePath = sourcePath;
  }
  engine;
  onCreateTask;
  sourcePath;
  busy = false;
  autocomplete = null;
  onOpen() {
    this.contentEl.addClass("opentodo-quickadd");
    this.titleEl.setText(t("quickadd.title"));
    const input = this.contentEl.createEl("input", {
      type: "text",
      cls: "opentodo-quickadd-input"
    });
    input.placeholder = t("quickadd.placeholder");
    const preview = this.contentEl.createDiv({ cls: "opentodo-quickadd-preview" });
    const hint = this.contentEl.createDiv({ cls: "opentodo-quickadd-hint" });
    hint.setText(t("quickadd.hint"));
    input.addEventListener("input", () => this.updatePreview(preview, input.value));
    input.addEventListener("keydown", (e) => {
      if (this.autocomplete?.isOpen() || this.autocomplete?.isBusy()) return;
      if (e.key === "Enter") {
        e.preventDefault();
        void this.submit(input);
      } else if (e.key === "Escape") {
        this.close();
      }
    });
    this.autocomplete = attachAutocomplete(input, this.engine, {
      onCreate: autocompleteCreate(this.engine)
    });
    window.setTimeout(() => input.focus(), 10);
  }
  onClose() {
    this.autocomplete?.destroy();
    this.autocomplete = null;
  }
  updatePreview(preview, raw) {
    preview.empty();
    const text = raw.trim();
    if (!text) {
      preview.addClass("is-empty");
      return;
    }
    preview.removeClass("is-empty");
    const qa = parseQuickAdd(text, this.engine);
    const chips = [];
    if (qa.projectId) {
      const name = this.engine.getProjectName(qa.projectId);
      if (name) chips.push({ cls: "ot-chip-project", text: "#" + name });
    }
    if (qa.labels.length > 0) {
      for (const lid of qa.labels) {
        const name = this.engine.getLabelName(lid);
        if (name) chips.push({ cls: "ot-chip-label", text: "@" + name });
      }
    }
    if (qa.priority != null) chips.push({ cls: `ot-chip-prio p${qa.priority}`, text: `p${qa.priority}` });
    if (qa.due) {
      const due = qa.due.date + (qa.due.time ? " " + qa.due.time : "");
      chips.push({ cls: "ot-chip-due", text: due });
    }
    if (chips.length === 0) {
      preview.createSpan({ cls: "opentodo-quickadd-noparse", text: t("quickadd.inbox") });
    } else {
      chips.forEach((c) => preview.createSpan({ cls: "ot-chip " + c.cls, text: c.text }));
    }
  }
  async submit(input) {
    if (this.busy) return;
    const text = input.value.trim();
    if (!text) return;
    if (!parseQuickAdd(text, this.engine).title) {
      input.focus();
      return;
    }
    this.busy = true;
    input.disabled = true;
    const qa = parseQuickAdd(text, this.engine);
    const created = await this.onCreateTask(
      qa.title,
      {
        projectId: qa.projectId,
        due: qa.due,
        sourcePath: this.sourcePath ?? void 0
      },
      qa.labels,
      qa.priority
    );
    this.busy = false;
    input.disabled = false;
    if (created) {
      input.value = "";
      this.close();
    } else {
      input.focus();
    }
  }
};

// src/settings-tab.ts
var import_obsidian16 = require("obsidian");
var REPO_URL = "https://github.com/gestaltfabrik/obsidian-opentodo-shortcodes";
function tokenCanSync(me) {
  const auth = me.auth;
  const scope = typeof auth?.scope === "string" ? auth.scope : null;
  return scope !== "read" && scope !== "agent";
}
function versionLabel(raw) {
  const text = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
  if (!text) return null;
  return text.startsWith("v") ? text : `v${text}`;
}
function clearRefusedCredentials(settings) {
  settings.serverUrl = "";
  settings.apiToken = "";
  settings.connectedUser = null;
  settings.connectedVersion = null;
}
function probeIsCurrent(probed, current) {
  return probed.serverUrl === current.serverUrl && probed.token === current.token;
}
var OpenTodoSettingsTab = class extends import_obsidian16.PluginSettingTab {
  plugin;
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  /**
   * Declarative settings (Obsidian 1.13+, our minAppVersion): makes the
   * connection settings searchable in the settings dialog. Action rows
   * (connect/disconnect) and the credits section use `render` definitions.
   */
  getSettingDefinitions() {
    const connected = this.plugin.api.configured && this.plugin.settings.connectedUser;
    const definitions = [];
    if (!connected) {
      definitions.push(
        {
          name: t("settings.server-url"),
          desc: t("settings.server-url-desc"),
          control: {
            type: "text",
            key: "serverUrl",
            placeholder: "todo.example.com",
            defaultValue: ""
          }
        },
        {
          name: t("settings.api-token"),
          desc: t("settings.api-token-desc"),
          control: {
            type: "secret",
            key: "apiToken",
            defaultValue: ""
          }
        }
      );
    }
    if (connected) {
      const serverUrl = this.plugin.serverBaseUrl();
      const user = this.plugin.settings.connectedUser ?? "";
      const version = (this.plugin.settings.connectedVersion ?? "").replace(/^v{2,}/, "v");
      definitions.push({
        name: t("settings.connected"),
        desc: tf("settings.connected-desc")(serverUrl, user, version),
        render: (setting) => {
          setting.addButton(
            (btn) => btn.setButtonText(t("settings.disconnect-btn")).setDestructive().onClick(async () => {
              await this.plugin.disconnect();
              this.update();
            })
          );
          this.scheduleCredits();
        }
      });
      definitions.push({
        name: t("settings.queue-heading"),
        desc: t("settings.queue-pending-desc"),
        visible: () => this.plugin.sync.pendingCount > 0,
        render: (setting) => {
          setting.setName(tf("settings.queue-pending")(this.plugin.sync.pendingCount));
          setting.addButton(
            (btn) => btn.setButtonText(t("settings.send-now")).onClick(async () => {
              await this.plugin.sync.refresh();
              this.update();
            })
          );
        }
      });
      definitions.push({
        type: "group",
        heading: t("settings.display-heading"),
        items: [
          {
            name: t("settings.allow-edit"),
            desc: t("settings.allow-edit-desc"),
            control: { type: "toggle", key: "allowEdit", defaultValue: true }
          },
          {
            name: t("settings.inline-edit"),
            desc: t("settings.inline-edit-desc"),
            control: { type: "toggle", key: "inlineEdit", defaultValue: true }
          },
          {
            name: t("settings.allow-create"),
            desc: t("settings.allow-create-desc"),
            control: { type: "toggle", key: "allowCreate", defaultValue: true }
          },
          {
            name: t("settings.show-meta"),
            desc: t("settings.show-meta-desc"),
            control: { type: "toggle", key: "showMeta", defaultValue: true }
          },
          {
            name: t("settings.ribbon-icon"),
            desc: t("settings.ribbon-icon-desc"),
            control: { type: "toggle", key: "ribbonIcon", defaultValue: true }
          },
          {
            name: t("settings.poll-interval"),
            desc: t("settings.poll-interval-desc"),
            control: {
              type: "number",
              key: "pollInterval",
              min: 10,
              defaultValue: DEFAULT_SETTINGS.pollInterval
            }
          }
        ]
      });
    } else {
      definitions.push({
        name: t("settings.connect"),
        desc: t("settings.connect-desc"),
        render: (setting) => {
          setting.addButton(
            (btn) => btn.setButtonText(t("settings.connect-btn")).onClick(async () => {
              await this.connect();
            })
          );
          this.scheduleCredits();
        }
      });
    }
    return definitions;
  }
  /**
   * Credits live outside the framework-built settings card, at the bottom
   * of the tab page (like other plugins' credits). The declarative
   * framework wipes containerEl during its render pass, so appending must
   * wait until after that pass: hence the deferred timeout. Any previous
   * credits block is removed first (update() can re-render several times
   * in a row), and the pending callback is dropped when the tab closes.
   */
  creditsHandle = null;
  scheduleCredits() {
    if (this.creditsHandle !== null) return;
    this.creditsHandle = window.setTimeout(() => {
      this.creditsHandle = null;
      this.containerEl.querySelectorAll(".opentodo-credits").forEach((el) => el.remove());
      this.displayCredits(this.containerEl);
    }, 0);
  }
  hide() {
    if (this.creditsHandle !== null) {
      window.clearTimeout(this.creditsHandle);
      this.creditsHandle = null;
    }
  }
  /** Wire the declarative controls to plugin.settings (framework contract). */
  getControlValue(key) {
    return this.plugin.settings[key];
  }
  setControlValue(key, value) {
    if (key === "pollInterval") {
      const seconds = Math.max(10, Number(value) || DEFAULT_SETTINGS.pollInterval);
      this.plugin.settings.pollInterval = seconds;
      this.plugin.sync.setPollInterval(seconds * 1e3);
    } else {
      this.plugin.settings[key] = value;
      if (key === "allowEdit" || key === "inlineEdit" || key === "allowCreate" || key === "showMeta") {
        this.plugin.sync.refreshViews();
      }
      if (key === "ribbonIcon") this.plugin.syncRibbonIcon();
    }
    this.plugin.saveSettingsDebounced();
  }
  /** Test the credentials and start syncing (Connect button). */
  async connect() {
    const serverUrl = this.plugin.settings.serverUrl;
    const token = this.plugin.resolveToken();
    const probe = new OpenTodoAPI(serverUrl, token);
    try {
      const [health, me] = await Promise.all([probe.healthz(), probe.me()]);
      if (!probeIsCurrent(
        { serverUrl, token },
        { serverUrl: this.plugin.settings.serverUrl, token: this.plugin.resolveToken() }
      )) {
        console.warn(
          "[opentodo-shortcodes] connect: the connection fields changed during the test, not connecting"
        );
        return;
      }
      if (!tokenCanSync(me)) {
        new import_obsidian16.Notice(t("connect-read-token"));
        clearRefusedCredentials(this.plugin.settings);
        await this.plugin.saveSettings();
        this.update();
        return;
      }
      const meUser = me.user;
      const userName = meUser?.name ?? meUser?.email ?? "?";
      this.plugin.settings.connectedUser = userName;
      const version = versionLabel(health.version);
      this.plugin.settings.connectedVersion = version;
      await this.plugin.saveSettings();
      new import_obsidian16.Notice(version ? tf("connected")(version) : t("settings.connected"));
      await this.plugin.restartSync({ serverUrl, token });
      this.update();
    } catch (e) {
      new import_obsidian16.Notice(tf("connect-failed")(errorMessage(e)));
    }
  }
  /** Credits: plugin info + support links, rendered into the given element. */
  displayCredits(host) {
    const info = host.createDiv({ cls: "opentodo-credits" });
    const link = (href, text, external = true) => {
      const a = info.createEl("a", { text });
      a.href = href;
      if (external) {
        a.target = "_blank";
        a.rel = "noopener";
      }
      return a;
    };
    const line1 = info.createDiv({ cls: "opentodo-credits-line" });
    line1.appendChild(link(REPO_URL, "OpenTodo Shortcodes"));
    line1.appendText(tf("credits.made-by")());
    line1.appendChild(link("https://bocan.work/", "Andrei Bocan"));
    const line2 = info.createDiv({ cls: "opentodo-credits-line" });
    const bug = tf("credits.report-bug")();
    line2.appendText(bug.before);
    line2.appendChild(link(`${REPO_URL}/issues/new?template=bug_report.yml`, bug.linkText));
    line2.appendText(bug.after);
    const feat = tf("credits.request-feature")();
    line2.appendText(feat.before);
    line2.appendChild(link(`${REPO_URL}/issues/new?template=feature_request.yml`, feat.linkText));
    line2.appendText(feat.after);
    const coffee = info.createDiv({ cls: "opentodo-credits-coffee" });
    const coffeeBtn = link("https://buymeacoffee.com/gstltfbrk", "\u2615 Buy Me a Coffee");
    coffeeBtn.addClass("opentodo-coffee-btn");
    coffee.appendChild(coffeeBtn);
  }
};

// src/secrets.ts
function looksLikeToken(value) {
  return /^otw?_/.test(value) || value.length >= 32 && !/\s/.test(value);
}
function resolveApiToken(storage, value) {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  const secret = storage?.getSecret(raw);
  if (secret) return secret;
  return looksLikeToken(raw) ? raw : "";
}

// src/main.ts
var OpenTodoShortcodesPlugin = class extends import_obsidian17.Plugin {
  settings = { ...DEFAULT_SETTINGS };
  /** Sync cursor, disk cache and outbox: state.json, not data.json. */
  state = { ...DEFAULT_STATE, outbox: [] };
  api;
  sync;
  persistence;
  started = false;
  renderers = /* @__PURE__ */ new Set();
  /** The settings tab, to refresh the queue row while it is on screen. */
  settingsTab = null;
  async onload() {
    this.persistence = this.createPersistence();
    await this.loadSettings();
    setLocale();
    this.api = new OpenTodoAPI(this.settings.serverUrl, this.resolveToken());
    this.sync = this.createSyncEngine();
    this.registerMarkdownCodeBlockProcessor("opentodo", (source, el, ctx) => {
      const renderer = new ShortcodeRenderer(
        el,
        source,
        this.sync,
        // A function, not the value: the block reads the address when a link
        // is built, so blocks already on screen follow a server change.
        () => this.serverBaseUrl(),
        (title, defaults, labels, priority) => this.createTask(title, { ...defaults, sourcePath: ctx.sourcePath }, labels, priority),
        ctx.sourcePath,
        this.app.vault.getName(),
        this.app,
        () => ({
          allowEdit: this.settings.allowEdit,
          inlineEdit: this.settings.inlineEdit,
          allowCreate: this.settings.allowCreate,
          showMeta: this.settings.showMeta
        }),
        // A function, not the value: connecting or disconnecting changes the
        // answer without rebuilding the block (B96).
        () => this.api.configured,
        // The "not connected" banner offers a link to the plugin's own
        // settings tab, where the address and the token are entered.
        () => this.openSettingsTab()
      );
      ctx.addChild(renderer);
      this.renderers.add(renderer);
      renderer.register(() => this.renderers.delete(renderer));
    });
    this.settingsTab = new OpenTodoSettingsTab(this.app, this);
    this.addSettingTab(this.settingsTab);
    this.addCommand({
      id: "refresh",
      name: t("command.refresh"),
      callback: async () => {
        if (!this.api.configured) {
          new import_obsidian17.Notice(t("command.not-configured"));
          return;
        }
        try {
          await (this.sync.loaded ? this.sync.refresh() : this.sync.retry());
        } catch {
        }
      }
    });
    this.addCommand({
      id: "insert-block",
      name: t("command.insert-block"),
      // Same wiring as the ribbon: the editor is read when Insert is clicked,
      // not when the command runs (a modal left open while the focus moved to
      // another note used to insert into the note it was opened from).
      callback: () => this.openBlockBuilder()
    });
    this.syncRibbonIcon();
    this.addCommand({
      id: "quick-add",
      name: t("command.quick-add"),
      callback: () => {
        if (!this.api.configured) {
          new import_obsidian17.Notice(t("command.not-configured"));
          return;
        }
        const file = this.app.workspace.getActiveFile();
        new QuickAddModal(
          this.app,
          this.sync,
          (title, defaults, labels, priority) => this.createTask(title, defaults, labels, priority),
          file?.path ?? null
        ).open();
      }
    });
    this.addCommand({
      id: "create-project",
      name: t("command.create-project"),
      callback: () => this.openCreateModal("#")
    });
    this.addCommand({
      id: "create-label",
      name: t("command.create-label"),
      callback: () => this.openCreateModal("@")
    });
    if (this.api.configured) void this.startSync();
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
      if (!this.started && this.api.configured && this.sync.loadErrorFromStartup) {
        void this.startSync();
      } else if (!this.started && this.sync.loaded && !this.sync.loadError) {
        this.started = true;
      }
    }));
    this.registerDomEvent(window, "online", () => {
      if (!this.api.configured) return;
      if (!this.started) void this.startSync();
      else void this.sync.refresh();
    });
  }
  onunload() {
    this.sync.stop();
    this.started = false;
    void this.persistence.saveState();
    void this.saveSettings();
  }
  async startSync() {
    if (this.started) return;
    this.started = true;
    try {
      await this.sync.start();
    } catch (e) {
      new import_obsidian17.Notice(tf("sync-failed")(errorMessage(e)));
      this.started = false;
    }
    if (this.sync.loadError) {
      this.started = false;
    }
  }
  /** Ribbon icon opening the block builder (null while hidden). */
  ribbonEl = null;
  /**
   * Add or remove the ribbon icon to match the setting — called at startup
   * and when the toggle changes (no reload needed).
   */
  syncRibbonIcon() {
    const title = t("command.insert-block");
    if (this.settings.ribbonIcon && !this.ribbonEl) {
      this.ribbonEl = this.addRibbonIcon("list-plus", title, () => {
        this.openBlockBuilder();
      });
    } else if (!this.settings.ribbonIcon && this.ribbonEl) {
      this.ribbonEl.detach();
      this.ribbonEl = null;
      const ribbon = this.app.workspace.leftRibbon;
      ribbon.removeRibbonAction?.(`${this.manifest.id}:${title}`);
    }
  }
  /** The block builder modal, with the editor of the focused note if any. */
  openBlockBuilder() {
    new BlockBuilderModal(
      this.app,
      this.sync,
      (ed, code) => ed.replaceSelection(code + "\n"),
      () => this.app.workspace.activeEditor?.editor ?? null
    ).open();
  }
  /**
   * "Create a project" / "Create a label": ask for a name (the modal lists
   * the close existing names and refuses an exact match) then post it.
   * Like "Add a task", no editor is required, so a global hotkey works.
   */
  openCreateModal(prefix) {
    if (!this.api.configured) {
      new import_obsidian17.Notice(t("command.not-configured"));
      return;
    }
    promptCreateToken(this.app, this.sync, prefix);
  }
  /**
   * Builds a SyncEngine wired to the persisted cursor/generation/deviceId
   * and persisting sync-state changes back to state.json (debounced).
   */
  createSyncEngine() {
    const engine = new SyncEngine(this.api, {
      pollInterval: this.settings.pollInterval * 1e3,
      initialCursor: this.state.syncCursor,
      initialGeneration: this.state.syncGeneration,
      deviceId: this.state.deviceId,
      initialCache: this.state.cache ?? null,
      initialOutbox: this.state.outbox ?? [],
      onOutboxChange: (items) => {
        if (this.sync !== engine) return;
        if (!this.api.configured) return;
        this.state.outbox = items;
        this.persistence.scheduleState();
        if (this.settingsTab?.containerEl.isConnected) this.settingsTab.update();
      },
      onOutboxError: (op, msg, title) => {
        if (this.sync !== engine) return;
        new import_obsidian17.Notice(tf("outbox-dropped")(title, msg));
      },
      onOutboxSent: (count) => {
        if (this.sync !== engine) return;
        new import_obsidian17.Notice(tf("outbox-flushed")(count));
      },
      onSyncStateChange: (state) => {
        if (this.sync !== engine) return;
        if (!this.api.configured) return;
        this.state.syncCursor = state.cursor;
        this.state.syncGeneration = state.generation;
        this.state.deviceId = engine.persistentDeviceId;
        this.persistence.scheduleState();
      },
      onCacheChange: () => {
        if (this.sync !== engine) return;
        if (!this.api.configured) return;
        this.persistence.scheduleCacheSnapshot();
      }
    });
    return engine;
  }
  /**
   * The two files (data.json and state.json), handed to PluginPersistence with
   * the current settings, state and cache snapshot.
   */
  createPersistence() {
    return new PluginPersistence(
      {
        // state.json lives next to data.json, in the plugin's own folder:
        // Obsidian's saveData()/loadData() only ever handle data.json.
        statePath: () => {
          const dir = this.manifest.dir;
          return dir ? (0, import_obsidian17.normalizePath)(`${dir}/state.json`) : null;
        },
        writeData: (payload) => this.saveData(payload),
        readText: async (path) => {
          const adapter = this.app.vault.adapter;
          return await adapter.exists(path) ? adapter.read(path) : null;
        },
        writeText: (path, text) => this.app.vault.adapter.write(path, text),
        rename: (from, to) => this.app.vault.adapter.rename(from, to)
      },
      {
        settings: () => this.settings,
        state: () => this.state,
        snapshot: () => this.cacheSnapshot()
      }
    );
  }
  /**
   * Snapshot of the synced data to fold into the cache, or null when the
   * credentials are cleared: nothing must be written back to an account we
   * just left. Only called while a cache snapshot is pending, i.e. after the
   * engine was created.
   */
  cacheSnapshot() {
    if (!this.api?.configured) return null;
    const sync = this.sync;
    if (!sync) return null;
    return { cache: sync.snapshot(), authoritative: sync.loaded };
  }
  /**
   * Blocks rendered before an engine was rebuilt are still subscribed to the
   * old one: hand them the new engine (they re-render with it).
   */
  rebindRenderers() {
    for (const renderer of this.renderers) renderer.setEngine(this.sync);
  }
  /**
   * Restart the engine on the credentials Connect just validated. They are
   * passed in rather than re-read from the settings: the fields may have been
   * edited while the two probe requests were out, and the engine would then
   * start on credentials nobody tested (B80). Without them the settings are
   * used as they stand.
   */
  async restartSync(credentials) {
    this.sync.stop();
    this.started = false;
    this.api.updateCredentials(
      credentials?.serverUrl ?? this.settings.serverUrl,
      credentials?.token ?? this.resolveToken()
    );
    this.sync = this.createSyncEngine();
    this.rebindRenderers();
    if (this.api.configured) {
      await this.startSync();
    }
  }
  async disconnect() {
    this.sync.stop();
    this.started = false;
    this.api.updateCredentials("", "");
    this.persistence.cancelPending();
    this.settings.serverUrl = "";
    this.settings.apiToken = "";
    this.settings.connectedUser = null;
    this.settings.connectedVersion = null;
    this.state = { ...DEFAULT_STATE, outbox: [] };
    this.sync = this.createSyncEngine();
    this.rebindRenderers();
    await this.persistence.saveState();
    await this.saveSettings();
  }
  /**
   * API token value. The setting holds a keychain secret *name* (Obsidian's
   * secret field) — read the value back from SecretStorage; installs created
   * before that field still store the raw token (fallback inside).
   */
  resolveToken() {
    return resolveApiToken(this.app.secretStorage, this.settings.apiToken);
  }
  serverBaseUrl() {
    return normalizeServerUrl(this.settings.serverUrl);
  }
  /**
   * Open Obsidian's settings dialog on this plugin's own tab (where the
   * server address and the token are entered). Called by the "not connected"
   * banner of the blocks.
   *
   * `app.setting` (the dialog behind Settings) is not in the public typings,
   * but it is what every plugin uses for this and has been stable for years.
   * The built-in `app:open-settings` command is the fallback (it opens the
   * dialog on the tab it last showed), and a Notice saying where to look is
   * the last resort: the link must never be a dead click.
   */
  openSettingsTab() {
    const setting = this.app.setting;
    if (typeof setting?.open === "function") {
      setting.open();
      setting.openTabById?.(this.manifest.id);
      return;
    }
    const commands = this.app.commands;
    if (commands?.executeCommandById?.("app:open-settings") === true) return;
    new import_obsidian17.Notice(t("not-connected"));
  }
  async createTask(title, defaults, labels, priority) {
    try {
      const payload = { title };
      if (defaults.projectId) payload.project_id = defaults.projectId;
      if (defaults.due) payload.due = defaults.due;
      if (labels && labels.length > 0) payload.labels = labels;
      if (priority != null) payload.priority = priority;
      if (defaults.sourcePath) {
        const vaultName = this.app.vault.getName();
        payload.origin = {
          kind: "obsidian",
          id: defaults.sourcePath,
          url: `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(defaults.sourcePath)}`
        };
      }
      const task = await this.sync.pushCreateTask(payload);
      new import_obsidian17.Notice(task.pending ? tf("task-queued")(task.title) : tf("task-created")(task.title));
      return task;
    } catch (e) {
      noticeForFailure(e, "create-failed");
      return null;
    }
  }
  async loadSettings() {
    const saved = await this.loadData();
    if (saved) {
      delete saved.pollIntervalConnected;
      delete saved.pollIntervalDisconnected;
    }
    const { settings, state, needsStateWrite } = splitPluginData(
      saved,
      await this.persistence.readState()
    );
    this.settings = settings;
    this.state = state;
    if (needsStateWrite) {
      await this.persistence.saveState();
    } else {
      this.persistence.markStateRead(this.state);
    }
  }
  /**
   * Debounced data.json write, for the settings tab controls: their onChange
   * fires on every keystroke (see PluginPersistence.scheduleSettings).
   */
  saveSettingsDebounced() {
    this.persistence.scheduleSettings();
  }
  /** data.json: the settings only (plus the state while state.json is missing). */
  saveSettings() {
    return this.persistence.saveSettings();
  }
};
