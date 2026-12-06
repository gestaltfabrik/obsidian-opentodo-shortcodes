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
var import_obsidian4 = require("obsidian");

// src/types.ts
var DEFAULT_SETTINGS = {
  serverUrl: "",
  apiToken: "",
  pollIntervalConnected: 3e5,
  pollIntervalDisconnected: 3e4,
  connectedUser: null,
  connectedVersion: null,
  syncCursor: 0,
  syncGeneration: null,
  deviceId: null,
  cache: null
};

// src/api.ts
var import_obsidian = require("obsidian");
var OpenTodoAPI = class {
  constructor(serverUrl, token) {
    this.serverUrl = serverUrl;
    this.token = token;
  }
  updateCredentials(serverUrl, token) {
    this.serverUrl = serverUrl;
    this.token = token;
  }
  get configured() {
    return this.serverUrl.length > 0 && this.token.length > 0;
  }
  baseUrl() {
    let url = this.serverUrl.trim();
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      url = "https://" + url;
    }
    return url.replace(/\/+$/, "");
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
      const body = resp.json;
      const msg = body?.error?.message ?? resp.text ?? `HTTP ${resp.status}`;
      throw new Error(`OpenTodo API ${resp.status}: ${msg}`);
    }
    return resp.json;
  }
  async healthz() {
    return this.request("/healthz");
  }
  async me() {
    return this.request("/api/v1/me");
  }
  async getTasks(params) {
    let qs = "";
    if (params) {
      const parts = [];
      if (params.completed_after) parts.push(`completed_after=${encodeURIComponent(params.completed_after)}`);
      if (params.completed_before) parts.push(`completed_before=${encodeURIComponent(params.completed_before)}`);
      if (parts.length) qs = "?" + parts.join("&");
    }
    const resp = await this.request(`/api/v1/tasks${qs}`);
    return resp.tasks;
  }
  async getProjects() {
    const resp = await this.request("/api/v1/projects");
    return resp.projects;
  }
  async getLabels() {
    const resp = await this.request("/api/v1/labels");
    return resp.labels;
  }
  async getSections() {
    const resp = await this.request("/api/v1/sections");
    return resp.sections;
  }
  async createTask(task) {
    return this.request("/api/v1/tasks", {
      method: "POST",
      body: JSON.stringify(task)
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
  sseUrl(deviceId) {
    return `${this.baseUrl()}/api/v1/sync/events?device=${encodeURIComponent(deviceId)}`;
  }
  get authHeader() {
    return `Bearer ${this.token}`;
  }
};

// src/sync.ts
var SyncEngine = class {
  cursor = 0;
  generation = null;
  deviceId;
  sseAbort = null;
  pollTimer = null;
  sseConnected = false;
  retryDelay = 1e3;
  maxRetryDelay = 3e4;
  loaded = false;
  tasks = /* @__PURE__ */ new Map();
  projects = /* @__PURE__ */ new Map();
  labels = /* @__PURE__ */ new Map();
  sections = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Set();
  api;
  pollIntervalConnected;
  pollIntervalDisconnected;
  startPromise = null;
  stopped = false;
  sseRetryTimer = null;
  syncDebounceTimer = null;
  syncInFlight = null;
  onSyncStateChange = null;
  onCacheChange = null;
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
    this.onSyncStateChange = opts.onSyncStateChange ?? null;
    this.onCacheChange = opts.onCacheChange ?? null;
    this.pollIntervalConnected = opts.pollIntervalConnected;
    this.pollIntervalDisconnected = opts.pollIntervalDisconnected;
    if (opts.initialCache) this.hydrateCache(opts.initialCache);
  }
  /**
   * Restore the maps from the persisted snapshot so blocks render instantly
   * (and stay readable offline) before/without the network fetch.
   */
  hydrateCache(cache) {
    const fill = (map, list) => {
      for (const item of list) {
        if (!map.has(item.id)) map.set(item.id, item);
      }
    };
    fill(this.tasks, cache.tasks ?? []);
    fill(this.projects, cache.projects ?? []);
    fill(this.labels, cache.labels ?? []);
    fill(this.sections, cache.sections ?? []);
  }
  /** Build a snapshot of the current maps for persistence. */
  snapshot() {
    return {
      savedAt: Date.now(),
      tasks: [...this.tasks.values()],
      projects: [...this.projects.values()],
      labels: [...this.labels.values()],
      sections: [...this.sections.values()]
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
      } catch (e) {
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
  async initialLoad() {
    const [tasks, projects, labels, sections] = await Promise.all([
      this.api.getTasks(),
      this.api.getProjects(),
      this.api.getLabels(),
      this.api.getSections()
    ]);
    this.tasks.clear();
    for (const t2 of tasks) this.tasks.set(t2.id, t2);
    this.projects.clear();
    for (const p of projects) this.projects.set(p.id, p);
    this.labels.clear();
    for (const l of labels) this.labels.set(l.id, l);
    this.sections.clear();
    for (const s of sections) this.sections.set(s.id, s);
    this.notifyCacheChange();
    try {
      const resp = await this.api.sync({
        device: this.deviceId,
        cursor: this.cursor,
        ops: [],
        features: ["clock_skew"]
      });
      this.applyOps(resp.ops);
      this.cursor = resp.cursor;
      if (resp.generation) this.generation = resp.generation;
      let hasMore = resp.hasMore;
      while (hasMore) {
        const next = await this.api.sync({
          device: this.deviceId,
          cursor: this.cursor,
          ops: [],
          features: ["clock_skew"]
        });
        this.applyOps(next.ops);
        this.cursor = next.cursor;
        hasMore = next.hasMore;
      }
      this.persistSyncState();
    } catch (e) {
      console.warn("[opentodo-shortcodes] initial sync exchange failed:", e);
    }
    this.loaded = true;
    this.notifyListeners();
  }
  persistSyncState() {
    this.onSyncStateChange?.({ cursor: this.cursor, generation: this.generation });
  }
  /** Persisted device identity (to avoid creating a new server-side device entry on every plugin restart). */
  get persistentDeviceId() {
    return this.deviceId;
  }
  applyOps(ops) {
    for (const op of ops) {
      this.applyOp(op);
    }
  }
  applyOp(op) {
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
  applyEntityOp(map, op) {
    let entity = map.get(op.entityId);
    if (!entity) {
      entity = { id: op.entityId };
      map.set(op.entityId, entity);
    }
    entity[op.field] = op.value;
  }
  async doSyncExchange() {
    if (this.syncInFlight) return this.syncInFlight;
    this.syncInFlight = (async () => {
      try {
        const resp = await this.api.sync({
          device: this.deviceId,
          cursor: this.cursor,
          ops: [],
          features: ["clock_skew"]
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
              features: ["clock_skew"]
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
      } catch (e) {
        console.warn("[opentodo-shortcodes] sync exchange failed:", e);
      } finally {
        this.syncInFlight = null;
      }
    })();
    return this.syncInFlight;
  }
  connectSSE() {
    if (!this.api.configured) return;
    this.sseAbort?.abort();
    const abort = new AbortController();
    this.sseAbort = abort;
    const url = this.api.sseUrl(this.deviceId);
    void this.startSSE(url, abort.signal);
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
    this.stopped = false;
    try {
      await this.initialLoad();
      this.loadError = null;
      this.loadErrorFromStartup = false;
    } catch (e) {
      this.loadError = e instanceof Error ? e.message : String(e);
      this.notifyListeners();
      return;
    }
    if (this.stopped) return;
    this.connectSSE();
    this.schedulePoll();
  }
  async startSSE(url, signal) {
    if (this.stopped) return;
    try {
      const resp = await fetch(url, {
        headers: {
          Authorization: this.api.authHeader,
          Accept: "text/event-stream",
          "Cache-Control": "no-cache"
        },
        signal
      });
      if (!resp.ok || !resp.body) {
        this.sseConnected = false;
        this.scheduleSSERetry();
        return;
      }
      this.sseConnected = true;
      this.retryDelay = 1e3;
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
        this.sseConnected = false;
        this.scheduleSSERetry();
      }
    } catch {
      if (signal.aborted) return;
      this.sseConnected = false;
      this.scheduleSSERetry();
    }
  }
  scheduleSSERetry() {
    if (this.stopped) return;
    if (this.sseRetryTimer) window.clearTimeout(this.sseRetryTimer);
    const jitter = Math.random() * this.retryDelay * 0.5;
    const delay = this.retryDelay + jitter;
    this.retryDelay = Math.min(this.retryDelay * 2, this.maxRetryDelay);
    this.sseRetryTimer = window.setTimeout(() => {
      this.sseRetryTimer = null;
      if (this.stopped) return;
      if (!this.sseAbort) {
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
  scheduleSyncExchange() {
    if (this.syncDebounceTimer) return;
    this.syncDebounceTimer = window.setTimeout(() => {
      this.syncDebounceTimer = null;
      void this.doSyncExchange();
    }, 200);
  }
  schedulePoll() {
    if (this.pollTimer) window.clearTimeout(this.pollTimer);
    const interval = this.sseConnected ? this.pollIntervalConnected : this.pollIntervalDisconnected;
    this.pollTimer = window.setTimeout(() => {
      void this.doSyncExchange().then(() => this.schedulePoll());
    }, interval);
  }
  // --- Write operations ---
  async pushCreateTask(task) {
    const created = await this.api.createTask(task);
    this.tasks.set(created.id, created);
    this.notifyCacheChange();
    this.notifyListeners();
    return created;
  }
  async pushCompleteTask(id) {
    const task = this.tasks.get(id);
    if (!task) return;
    const now = Date.now();
    await this.api.updateTask(id, { completed_at: now });
    task.completed_at = now;
    this.notifyCacheChange();
    this.notifyListeners();
  }
  async pushReopenTask(id) {
    const task = this.tasks.get(id);
    if (!task) return;
    await this.api.updateTask(id, { completed_at: null });
    task.completed_at = null;
    this.notifyCacheChange();
    this.notifyListeners();
  }
  async pushUpdateTask(id, patch) {
    const updated = await this.api.updateTask(id, patch);
    this.tasks.set(updated.id, updated);
    this.notifyCacheChange();
    this.notifyListeners();
  }
  async pushDeleteTask(id) {
    await this.api.deleteTask(id);
    this.tasks.delete(id);
    this.notifyCacheChange();
    this.notifyListeners();
  }
  async pushCreateSubtask(parentId, title, defaults) {
    const payload = { title };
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
    let current = this.projects.get(projectId);
    while (current?.parent_id) {
      ids.push(current.parent_id);
      current = this.projects.get(current.parent_id);
    }
    return ids;
  }
  findProjectByName(name) {
    for (const p of this.projects.values()) {
      if (p.name.toLowerCase() === name.toLowerCase() && !p.deleted_at) return p;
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
var import_obsidian3 = require("obsidian");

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
    noinput
  };
}

// src/dates.ts
function localDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function todayStr() {
  return localDateStr(/* @__PURE__ */ new Date());
}
function addDays(dateStr, n) {
  const d = /* @__PURE__ */ new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + n);
  return localDateStr(d);
}

// src/localized-dates.ts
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
var SIMPLE_DATE_KEYWORDS = {
  "today": () => todayStr(),
  "aujourd'hui": () => todayStr(),
  "tomorrow": () => addDays(todayStr(), 1),
  "demain": () => addDays(todayStr(), 1),
  "yesterday": () => addDays(todayStr(), -1),
  "hier": () => addDays(todayStr(), -1),
  "apr\xE8s-demain": () => addDays(todayStr(), 2)
};
var PHRASE_RESOLVERS = [
  {
    // "day after tomorrow" → +2 days (multi-word, matched before the
    // single-token loop in quickadd can't see it)
    re: /^day\s+after\s+tomorrow(?![\p{L}\d])/iu,
    resolve: (m) => ({ date: addDays(todayStr(), 2), length: m[0].length })
  },
  {
    // "ce soir" / "this evening" → today
    re: /^(?:ce soir|this evening)(?![\p{L}\d])/iu,
    resolve: (m) => ({ date: todayStr(), length: m[0].length })
  },
  {
    // "dans N jours" / "in N days"
    re: /^(?:dans|in)\s+(\d+)\s+(?:jours?|days?)(?![\p{L}\d])/iu,
    resolve: (m) => ({ date: addDays(todayStr(), parseInt(m[1])), length: m[0].length })
  },
  {
    // "il y a N jours"
    re: /^(?:il y a)\s+(\d+)\s+jours?(?![\p{L}\d])/iu,
    resolve: (m) => ({ date: addDays(todayStr(), -parseInt(m[1])), length: m[0].length })
  },
  {
    // "N days ago"
    re: /^(\d+)\s+days?\s+ago(?![\p{L}\d])/iu,
    resolve: (m) => ({ date: addDays(todayStr(), -parseInt(m[1])), length: m[0].length })
  }
];
function matchDatePhrase(text) {
  const trimmed = text.replace(/^\s+/, "");
  const leading = trimmed.length - text.length;
  for (const { re, resolve } of PHRASE_RESOLVERS) {
    const m = trimmed.match(re);
    if (m) {
      const r = resolve(m);
      return { date: r.date, length: r.length + leading };
    }
  }
  return null;
}
function matchPeriodWords(text) {
  const trimmed = text.replace(/^\s+/, "");
  const leading = trimmed.length - text.length;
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
    const unit = m[1] === "semaine" ? "week" : m[1] === "mois" ? "month" : "quarter";
    return { prefix: "this", unit, length: m[0].length + leading };
  }
  m = trimmed.match(/^(?:la|le)\s+(semaine|mois|trimestre)\s+(dernière?|prochaine?)(?![\p{L}\d])/iu);
  if (m) {
    const unit = m[1] === "semaine" ? "week" : m[1] === "mois" ? "month" : "quarter";
    const prefix = m[2].startsWith("derni") ? "last" : "next";
    return { prefix, unit, length: m[0].length + leading };
  }
  return null;
}

// src/i18n/index.ts
var import_obsidian2 = require("obsidian");

// src/i18n/fr.ts
var strings = {
  "loading": "Chargement\u2026",
  "empty": "Aucune t\xE2che ne correspond \xE0 ce filtre.",
  "retry": "R\xE9essayer",
  "refresh": "Rafra\xEEchir",
  "edit-title": "Modifier le titre",
  "open-in-opentodo": "Ouvrir dans OpenTodo",
  "delete-task": "Supprimer la t\xE2che",
  "add-subtask": "Ajouter une sous-t\xE2che\u2026",
  "due-today": "Pour aujourd'hui",
  "due-tomorrow": "Pour demain",
  "due-next-week": "Dans une semaine",
  "clear-due": "Retirer la date",
  "priority": "Priorit\xE9",
  "subtask-created": "Sous-t\xE2che cr\xE9\xE9e : {title}",
  "task-deleted": "T\xE2che supprim\xE9e",
  "title-saved": "Titre modifi\xE9",
  "add-task": "Ajouter une t\xE2che\u2026",
  "settings.connected": "Connect\xE9",
  "settings.disconnect": "D\xE9connexion",
  "settings.disconnect-desc": "Le jeton, les projets et \xE9tiquettes en cache seront supprim\xE9s de cet appareil.",
  "settings.disconnect-btn": "D\xE9connecter",
  "settings.server-url": "Adresse du serveur",
  "settings.server-url-desc": "Votre serveur OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Jeton API",
  "settings.api-token-desc": "Jeton d'acc\xE8s complet depuis R\xE9glages \u2192 Int\xE9grations \u2192 Jetons API",
  "settings.connect": "Connexion",
  "settings.connect-desc": "Tester la connexion et lancer la synchronisation",
  "settings.connect-btn": "Connecter",
  "offline-create": "Hors ligne \u2014 impossible de cr\xE9er la t\xE2che. Reconnectez-vous et r\xE9essayez.",
  "cancel": "Annuler",
  "create": "Cr\xE9er",
  "subtask-of": "Sous-t\xE2che de \xAB {title} \xBB",
  "subtask-placeholder": "Titre\u2026 (@\xE9tiquette p1 demain accept\xE9s)",
  "command.refresh": "OpenTodo : rafra\xEEchir",
  "command.insert-block": "OpenTodo : ins\xE9rer un bloc",
  "command.not-configured": "OpenTodo Shortcodes : non connect\xE9 \u2014 r\xE9glages du plugin"
};
var templates = {
  "show-more": (n) => `Voir plus (${n})`,
  "parse-error": {
    "expected-name": "Nom attendu",
    "unterminated-quote": "Guillemet non ferm\xE9",
    "unexpected-text": (pos) => `Texte inattendu \xE0 la position ${pos}`,
    "expected-closing-paren": "Parenth\xE8se fermante attendue",
    "invalid-energy": (val) => `Niveau d'\xE9nergie invalide : ${val} (deep, medium ou low)`,
    "unknown-term": (pos) => `Terme inconnu \xE0 la position ${pos}`,
    "expected-date": (pos) => `Valeur de date attendue \xE0 la position ${pos}`
  },
  "task-count": (open, done) => {
    let s = `${open} t\xE2che${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} termin\xE9e${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Erreur de rendu : ${msg}`,
  "filter-error": (msg) => `Erreur de filtre : ${msg}`,
  "task-created": (title) => `T\xE2che cr\xE9\xE9e : ${title}`,
  "create-failed": (msg) => `\xC9chec de cr\xE9ation : ${msg}`,
  "update-failed": (msg) => `\xC9chec de mise \xE0 jour : ${msg}`,
  "delete-confirm": (title) => `Supprimer \xAB ${title} \xBB ?`,
  "connect-failed": (msg) => `\xC9chec de connexion : ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes : \xE9chec de connexion \u2014 ${msg}`,
  "load-error": (msg) => `Impossible de charger les t\xE2ches : ${msg}`,
  "connected": (version) => `Connect\xE9 \xE0 OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Connect\xE9 \xE0 ${url} en tant que ${user} \xB7 OpenTodo ${version}`,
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
  "retry": "Retry",
  "refresh": "Refresh",
  "edit-title": "Edit title",
  "open-in-opentodo": "Open in OpenTodo",
  "delete-task": "Delete task",
  "add-subtask": "Add a subtask\u2026",
  "due-today": "Due today",
  "due-tomorrow": "Due tomorrow",
  "due-next-week": "In one week",
  "clear-due": "Clear due date",
  "priority": "Priority",
  "subtask-created": "Subtask created",
  "task-deleted": "Task deleted",
  "title-saved": "Title updated",
  "add-task": "Add a task\u2026",
  "settings.connected": "Connected",
  "settings.disconnect": "Disconnect",
  "settings.disconnect-desc": "The token, cached projects and labels will be removed from this device.",
  "settings.disconnect-btn": "Disconnect",
  "settings.server-url": "Server address",
  "settings.server-url-desc": "Your OpenTodo server (e.g. todo.example.com)",
  "settings.api-token": "API token",
  "settings.api-token-desc": "Full-access token from Settings \u2192 Integrations \u2192 API tokens",
  "settings.connect": "Connection",
  "settings.connect-desc": "Test the connection and start syncing",
  "settings.connect-btn": "Connect",
  "offline-create": "Offline \u2014 the task cannot be created. Reconnect and try again.",
  "cancel": "Cancel",
  "create": "Create",
  "subtask-of": 'Subtask of "{title}"',
  "subtask-placeholder": "Title\u2026 (@label p1 tomorrow accepted)",
  "command.refresh": "OpenTodo: refresh",
  "command.insert-block": "OpenTodo: insert a block",
  "command.not-configured": "OpenTodo Shortcodes: not connected \u2014 plugin settings"
};
var templates2 = {
  "show-more": (n) => `Show more (${n})`,
  "parse-error": {
    "expected-name": "Expected a name",
    "unterminated-quote": "Unterminated quoted name",
    "unexpected-text": (pos) => `Unexpected text at position ${pos}`,
    "expected-closing-paren": "Expected closing parenthesis",
    "invalid-energy": (val) => `Invalid energy value: ${val} (deep, medium or low)`,
    "unknown-term": (pos) => `Unknown term at position ${pos}`,
    "expected-date": (pos) => `Expected a date value at position ${pos}`
  },
  "task-count": (open, done) => {
    let s = `${open} task${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} done`;
    return s;
  },
  "render-error": (msg) => `Render error: ${msg}`,
  "filter-error": (msg) => `Filter error: ${msg}`,
  "task-created": (title) => `Task created: ${title}`,
  "create-failed": (msg) => `Creation failed: ${msg}`,
  "update-failed": (msg) => `Update failed: ${msg}`,
  "delete-confirm": (title) => `Delete "${title}"?`,
  "connect-failed": (msg) => `Connection failed: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: connection failed \u2014 ${msg}`,
  "load-error": (msg) => `Could not load tasks: ${msg}`,
  "connected": (version) => `Connected to OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Connected to ${url} as ${user} \xB7 OpenTodo ${version}`,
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
  "retry": "Erneut versuchen",
  "refresh": "Aktualisieren",
  "edit-title": "Titel bearbeiten",
  "open-in-opentodo": "In OpenTodo \xF6ffnen",
  "delete-task": "Aufgabe l\xF6schen",
  "add-subtask": "Teilaufgabe hinzuf\xFCgen\u2026",
  "due-today": "Heute f\xE4llig",
  "due-tomorrow": "Morgen f\xE4llig",
  "due-next-week": "In einer Woche",
  "clear-due": "F\xE4lligkeitsdatum entfernen",
  "priority": "Priorit\xE4t",
  "subtask-created": "Teilaufgabe erstellt",
  "task-deleted": "Aufgabe gel\xF6scht",
  "title-saved": "Titel aktualisiert",
  "add-task": "Aufgabe hinzuf\xFCgen\u2026",
  "settings.connected": "Verbunden",
  "settings.disconnect": "Trennen",
  "settings.disconnect-desc": "Das Token, zwischengespeicherte Projekte und Labels werden von diesem Ger\xE4t entfernt.",
  "settings.disconnect-btn": "Trennen",
  "settings.server-url": "Serveradresse",
  "settings.server-url-desc": "Ihr OpenTodo-Server (z.\xA0B. todo.example.com)",
  "settings.api-token": "API-Token",
  "settings.api-token-desc": "Vollzugriffs-Token aus Einstellungen \u2192 Integrationen \u2192 API-Token",
  "settings.connect": "Verbindung",
  "settings.connect-desc": "Verbindung testen und Synchronisierung starten",
  "settings.connect-btn": "Verbinden",
  "offline-create": "Offline \u2014 die Aufgabe kann nicht erstellt werden. Verbindung wiederherstellen und erneut versuchen.",
  "cancel": "Abbrechen",
  "create": "Erstellen",
  "subtask-of": 'Teilaufgabe von "{title}"',
  "subtask-placeholder": "Titel\u2026 (@label p1 morgen m\xF6glich)",
  "command.refresh": "OpenTodo: aktualisieren",
  "command.insert-block": "OpenTodo: Block einf\xFCgen",
  "command.not-configured": "OpenTodo Shortcodes: nicht verbunden \u2014 Plugin-Einstellungen"
};
var templates3 = {
  "show-more": (n) => `Mehr anzeigen (${n})`,
  "parse-error": {
    "expected-name": "Name erwartet",
    "unterminated-quote": "Nicht geschlossener Name in Anf\xFChrungszeichen",
    "unexpected-text": (pos) => `Unerwarteter Text an Position ${pos}`,
    "expected-closing-paren": "Schlie\xDFende Klammer erwartet",
    "invalid-energy": (val) => `Ung\xFCltiger Energielevel: ${val} (deep, medium oder low)`,
    "unknown-term": (pos) => `Unbekannter Begriff an Position ${pos}`,
    "expected-date": (pos) => `Datumswert an Position ${pos} erwartet`
  },
  "task-count": (open, done) => {
    let s = `${open} Aufgabe${open !== 1 ? "n" : ""}`;
    if (done > 0) s += ` \xB7 ${done} erledigt`;
    return s;
  },
  "render-error": (msg) => `Darstellungsfehler: ${msg}`,
  "filter-error": (msg) => `Filterfehler: ${msg}`,
  "task-created": (title) => `Aufgabe erstellt: ${title}`,
  "create-failed": (msg) => `Erstellung fehlgeschlagen: ${msg}`,
  "update-failed": (msg) => `Aktualisierung fehlgeschlagen: ${msg}`,
  "delete-confirm": (title) => `"${title}" l\xF6schen?`,
  "connect-failed": (msg) => `Verbindung fehlgeschlagen: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: Verbindung fehlgeschlagen \u2014 ${msg}`,
  "load-error": (msg) => `Aufgaben konnten nicht geladen werden: ${msg}`,
  "connected": (version) => `Verbunden mit OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Verbunden mit ${url} als ${user} \xB7 OpenTodo ${version}`,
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
  "retry": "Reintentar",
  "refresh": "Actualizar",
  "edit-title": "Editar t\xEDtulo",
  "open-in-opentodo": "Abrir en OpenTodo",
  "delete-task": "Eliminar tarea",
  "add-subtask": "A\xF1adir subtarea\u2026",
  "due-today": "Para hoy",
  "due-tomorrow": "Para ma\xF1ana",
  "due-next-week": "En una semana",
  "clear-due": "Quitar fecha",
  "priority": "Prioridad",
  "subtask-created": "Subtarea creada",
  "task-deleted": "Tarea eliminada",
  "title-saved": "T\xEDtulo actualizado",
  "add-task": "A\xF1adir una tarea\u2026",
  "settings.connected": "Conectado",
  "settings.disconnect": "Desconectar",
  "settings.disconnect-desc": "El token, los proyectos y etiquetas en cach\xE9 se eliminar\xE1n de este dispositivo.",
  "settings.disconnect-btn": "Desconectar",
  "settings.server-url": "Direcci\xF3n del servidor",
  "settings.server-url-desc": "Tu servidor OpenTodo (ej. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acceso completo desde Ajustes \u2192 Integraciones \u2192 Tokens API",
  "settings.connect": "Conexi\xF3n",
  "settings.connect-desc": "Probar la conexi\xF3n e iniciar la sincronizaci\xF3n",
  "settings.connect-btn": "Conectar",
  "offline-create": "Sin conexi\xF3n \u2014 no se puede crear la tarea. Reconecta e int\xE9ntalo de nuevo.",
  "cancel": "Cancelar",
  "create": "Crear",
  "subtask-of": 'Subtarea de "{title}"',
  "subtask-placeholder": "T\xEDtulo\u2026 (@etiqueta p1 ma\xF1ana aceptados)",
  "command.refresh": "OpenTodo: actualizar",
  "command.insert-block": "OpenTodo: insertar un bloque",
  "command.not-configured": "OpenTodo Shortcodes: sin conexi\xF3n \u2014 ajustes del plugin"
};
var templates4 = {
  "show-more": (n) => `Ver m\xE1s (${n})`,
  "parse-error": {
    "expected-name": "Se esperaba un nombre",
    "unterminated-quote": "Nombre entre comillas sin cerrar",
    "unexpected-text": (pos) => `Texto inesperado en la posici\xF3n ${pos}`,
    "expected-closing-paren": "Se esperaba un par\xE9ntesis de cierre",
    "invalid-energy": (val) => `Nivel de energ\xEDa inv\xE1lido: ${val} (deep, medium o low)`,
    "unknown-term": (pos) => `T\xE9rmino desconocido en la posici\xF3n ${pos}`,
    "expected-date": (pos) => `Se esperaba una fecha en la posici\xF3n ${pos}`
  },
  "task-count": (open, done) => {
    let s = `${open} tarea${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} completada${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Error de renderizado: ${msg}`,
  "filter-error": (msg) => `Error de filtro: ${msg}`,
  "task-created": (title) => `Tarea creada: ${title}`,
  "create-failed": (msg) => `Error al crear: ${msg}`,
  "update-failed": (msg) => `Error al actualizar: ${msg}`,
  "delete-confirm": (title) => `\xBFEliminar "${title}"?`,
  "connect-failed": (msg) => `Error de conexi\xF3n: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: error de conexi\xF3n \u2014 ${msg}`,
  "load-error": (msg) => `No se pudieron cargar las tareas: ${msg}`,
  "connected": (version) => `Conectado a OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Conectado a ${url} como ${user} \xB7 OpenTodo ${version}`,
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
  "retry": "Riprova",
  "refresh": "Aggiorna",
  "edit-title": "Modifica titolo",
  "open-in-opentodo": "Apri in OpenTodo",
  "delete-task": "Elimina attivit\xE0",
  "add-subtask": "Aggiungi sottoattivit\xE0\u2026",
  "due-today": "Per oggi",
  "due-tomorrow": "Per domani",
  "due-next-week": "Tra una settimana",
  "clear-due": "Rimuovi data",
  "priority": "Priorit\xE0",
  "subtask-created": "Sottoattivit\xE0 creata",
  "task-deleted": "Attivit\xE0 eliminata",
  "title-saved": "Titolo aggiornato",
  "add-task": "Aggiungi un'attivit\xE0\u2026",
  "settings.connected": "Connesso",
  "settings.disconnect": "Disconnetti",
  "settings.disconnect-desc": "Il token, i progetti e le etichette nella cache verranno rimossi da questo dispositivo.",
  "settings.disconnect-btn": "Disconnetti",
  "settings.server-url": "Indirizzo del server",
  "settings.server-url-desc": "Il tuo server OpenTodo (es. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token di accesso completo da Impostazioni \u2192 Integrazioni \u2192 Token API",
  "settings.connect": "Connessione",
  "settings.connect-desc": "Testare la connessione e avviare la sincronizzazione",
  "settings.connect-btn": "Connetti",
  "offline-create": "Offline \u2014 impossibile creare l'attivit\xE0. Riconnettiti e riprova.",
  "cancel": "Annulla",
  "create": "Crea",
  "subtask-of": 'Sottocomito di "{title}"',
  "subtask-placeholder": "Titolo\u2026 (@etichetta p1 domani accettati)",
  "command.refresh": "OpenTodo: aggiorna",
  "command.insert-block": "OpenTodo: inserisci un blocco",
  "command.not-configured": "OpenTodo Shortcodes: non connesso \u2014 impostazioni del plugin"
};
var templates5 = {
  "show-more": (n) => `Mostra di pi\xF9 (${n})`,
  "parse-error": {
    "expected-name": "Nome previsto",
    "unterminated-quote": "Virgolette non chiuse",
    "unexpected-text": (pos) => `Testo imprevisto alla posizione ${pos}`,
    "expected-closing-paren": "Parentesi di chiusura prevista",
    "invalid-energy": (val) => `Livello di energia non valido: ${val} (deep, medium o low)`,
    "unknown-term": (pos) => `Termine sconosciuto alla posizione ${pos}`,
    "expected-date": (pos) => `Valore di data previsto alla posizione ${pos}`
  },
  "task-count": (open, done) => {
    let s = `${open} attivit\xE0`;
    if (done > 0) s += ` \xB7 ${done} completat${done !== 1 ? "e" : "a"}`;
    return s;
  },
  "render-error": (msg) => `Errore di rendering: ${msg}`,
  "filter-error": (msg) => `Errore di filtro: ${msg}`,
  "task-created": (title) => `Attivit\xE0 creata: ${title}`,
  "create-failed": (msg) => `Creazione fallita: ${msg}`,
  "update-failed": (msg) => `Aggiornamento non riuscito: ${msg}`,
  "delete-confirm": (title) => `Eliminare "${title}"?`,
  "connect-failed": (msg) => `Connessione fallita: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: connessione fallita \u2014 ${msg}`,
  "load-error": (msg) => `Impossibile caricare le attivit\xE0: ${msg}`,
  "connected": (version) => `Connesso a OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Connesso a ${url} come ${user} \xB7 OpenTodo ${version}`,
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
  "retry": "Opnieuw proberen",
  "refresh": "Vernieuwen",
  "edit-title": "Titel bewerken",
  "open-in-opentodo": "Openen in OpenTodo",
  "delete-task": "Taak verwijderen",
  "add-subtask": "Subtaak toevoegen\u2026",
  "due-today": "Vandaag",
  "due-tomorrow": "Morgen",
  "due-next-week": "Over een week",
  "clear-due": "Datum wissen",
  "priority": "Prioriteit",
  "subtask-created": "Subtaak aangemaakt",
  "task-deleted": "Taak verwijderd",
  "title-saved": "Titel bijgewerkt",
  "add-task": "Taak toevoegen\u2026",
  "settings.connected": "Verbonden",
  "settings.disconnect": "Verbinding verbreken",
  "settings.disconnect-desc": "Het token, projecten en labels in de cache worden van dit apparaat verwijderd.",
  "settings.disconnect-btn": "Verbreken",
  "settings.server-url": "Serveradres",
  "settings.server-url-desc": "Uw OpenTodo-server (bijv. todo.example.com)",
  "settings.api-token": "API-token",
  "settings.api-token-desc": "Volledige-toegangstoken uit Instellingen \u2192 Integraties \u2192 API-tokens",
  "settings.connect": "Verbinding",
  "settings.connect-desc": "Verbinding testen en synchronisatie starten",
  "settings.connect-btn": "Verbinden",
  "offline-create": "Offline \u2014 de taak kan niet worden aangemaakt. Maak opnieuw verbinding en probeer het opnieuw.",
  "cancel": "Annuleren",
  "create": "Aanmaken",
  "subtask-of": 'Subtaak van "{title}"',
  "subtask-placeholder": "Titel\u2026 (@label p1 morgen toegestaan)",
  "command.refresh": "OpenTodo: vernieuwen",
  "command.insert-block": "OpenTodo: blok invoegen",
  "command.not-configured": "OpenTodo Shortcodes: niet verbonden \u2014 plug-in instellingen"
};
var templates6 = {
  "show-more": (n) => `Meer tonen (${n})`,
  "parse-error": {
    "expected-name": "Naam verwacht",
    "unterminated-quote": "Aangehaalden naam niet afgesloten",
    "unexpected-text": (pos) => `Onverwachte tekst op positie ${pos}`,
    "expected-closing-paren": "Sluitend haakje verwacht",
    "invalid-energy": (val) => `Ongeldig energieniveau: ${val} (deep, medium of low)`,
    "unknown-term": (pos) => `Onbekende term op positie ${pos}`,
    "expected-date": (pos) => `Datumwaarde verwacht op positie ${pos}`
  },
  "task-count": (open, done) => {
    let s = `${open} ta${open !== 1 ? "ken" : "ak"}`;
    if (done > 0) s += ` \xB7 ${done} voltooid`;
    return s;
  },
  "render-error": (msg) => `Weergavefout: ${msg}`,
  "filter-error": (msg) => `Filterfout: ${msg}`,
  "task-created": (title) => `Taak aangemaakt: ${title}`,
  "create-failed": (msg) => `Aanmaken mislukt: ${msg}`,
  "update-failed": (msg) => `Bijwerken mislukt: ${msg}`,
  "delete-confirm": (title) => `"${title}" verwijderen?`,
  "connect-failed": (msg) => `Verbinding mislukt: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: verbinding mislukt \u2014 ${msg}`,
  "load-error": (msg) => `Kon taken niet laden: ${msg}`,
  "connected": (version) => `Verbonden met OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Verbonden met ${url} als ${user} \xB7 OpenTodo ${version}`,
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
  "retry": "Spr\xF3buj ponownie",
  "refresh": "Od\u015Bwie\u017C",
  "edit-title": "Edytuj tytu\u0142",
  "open-in-opentodo": "Otw\xF3rz w OpenTodo",
  "delete-task": "Usu\u0144 zadanie",
  "add-subtask": "Dodaj podzadanie\u2026",
  "due-today": "Na dzi\u015B",
  "due-tomorrow": "Na jutro",
  "due-next-week": "Za tydzie\u0144",
  "clear-due": "Usu\u0144 dat\u0119",
  "priority": "Priorytet",
  "subtask-created": "Podzadanie utworzone",
  "task-deleted": "Zadanie usuni\u0119te",
  "title-saved": "Tytu\u0142 zaktualizowany",
  "add-task": "Dodaj zadanie\u2026",
  "settings.connected": "Po\u0142\u0105czono",
  "settings.disconnect": "Roz\u0142\u0105cz",
  "settings.disconnect-desc": "Token, zapisane projekty i etykiety zostan\u0105 usuni\u0119te z tego urz\u0105dzenia.",
  "settings.disconnect-btn": "Roz\u0142\u0105cz",
  "settings.server-url": "Adres serwera",
  "settings.server-url-desc": "Tw\xF3j serwer OpenTodo (np. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token pe\u0142nego dost\u0119pu z Ustawienia \u2192 Integracje \u2192 Tokeny API",
  "settings.connect": "Po\u0142\u0105czenie",
  "settings.connect-desc": "Przetestuj po\u0142\u0105czenie i rozpocznij synchronizacj\u0119",
  "settings.connect-btn": "Po\u0142\u0105cz",
  "offline-create": "Offline \u2014 nie mo\u017Cna utworzy\u0107 zadania. Po\u0142\u0105cz si\u0119 ponownie i spr\xF3buj jeszcze raz.",
  "cancel": "Anuluj",
  "create": "Utw\xF3rz",
  "subtask-of": 'Podzadanie dla "{title}"',
  "subtask-placeholder": "Tytu\u0142\u2026 (@etykieta p1 jutro dozwolone)",
  "command.refresh": "OpenTodo: od\u015Bwie\u017C",
  "command.insert-block": "OpenTodo: wstaw blok",
  "command.not-configured": "OpenTodo Shortcodes: nie po\u0142\u0105czono \u2014 ustawienia wtyczki"
};
var templates7 = {
  "show-more": (n) => `Poka\u017C wi\u0119cej (${n})`,
  "parse-error": {
    "expected-name": "Oczekiwano nazwy",
    "unterminated-quote": "Niedomkni\u0119ty cudzys\u0142\xF3w",
    "unexpected-text": (pos) => `Nieoczekiwany tekst na pozycji ${pos}`,
    "expected-closing-paren": "Oczekiwano zamykaj\u0105cego nawiasu",
    "invalid-energy": (val) => `Nieprawid\u0142owy poziom energii: ${val} (deep, medium lub low)`,
    "unknown-term": (pos) => `Nieznany termin na pozycji ${pos}`,
    "expected-date": (pos) => `Oczekiwano warto\u015Bci daty na pozycji ${pos}`
  },
  "task-count": (open, done) => {
    let s = `${open} zadani${open === 1 ? "e" : "a"}`;
    if (done > 0) s += ` \xB7 ${done} uko\u0144czon${done === 1 ? "e" : "ych"}`;
    return s;
  },
  "render-error": (msg) => `B\u0142\u0105d renderowania: ${msg}`,
  "filter-error": (msg) => `B\u0142\u0105d filtra: ${msg}`,
  "task-created": (title) => `Zadanie utworzone: ${title}`,
  "create-failed": (msg) => `Tworzenie nie powiod\u0142o si\u0119: ${msg}`,
  "update-failed": (msg) => `Aktualizacja nie powiod\u0142a si\u0119: ${msg}`,
  "delete-confirm": (title) => `Usun\u0105\u0107 "${title}"?`,
  "connect-failed": (msg) => `Po\u0142\u0105czenie nie powiod\u0142o si\u0119: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: po\u0142\u0105czenie nie powiod\u0142o si\u0119 \u2014 ${msg}`,
  "load-error": (msg) => `Nie uda\u0142o si\u0119 za\u0142adowa\u0107 zada\u0144: ${msg}`,
  "connected": (version) => `Po\u0142\u0105czono z OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Po\u0142\u0105czono z ${url} jako ${user} \xB7 OpenTodo ${version}`,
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
  "retry": "Tentar novamente",
  "refresh": "Atualizar",
  "edit-title": "Editar t\xEDtulo",
  "open-in-opentodo": "Abrir no OpenTodo",
  "delete-task": "Excluir tarefa",
  "add-subtask": "Adicionar subtarefa\u2026",
  "due-today": "Para hoje",
  "due-tomorrow": "Para amanh\xE3",
  "due-next-week": "Em uma semana",
  "clear-due": "Remover data",
  "priority": "Prioridade",
  "subtask-created": "Subtarefa criada",
  "task-deleted": "Tarefa exclu\xEDda",
  "title-saved": "T\xEDtulo atualizado",
  "add-task": "Adicionar tarefa\u2026",
  "settings.connected": "Conectado",
  "settings.disconnect": "Desconectar",
  "settings.disconnect-desc": "O token, projetos e etiquetas em cache ser\xE3o removidos deste dispositivo.",
  "settings.disconnect-btn": "Desconectar",
  "settings.server-url": "Endere\xE7o do servidor",
  "settings.server-url-desc": "Seu servidor OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acesso completo em Configura\xE7\xF5es \u2192 Integra\xE7\xF5es \u2192 Tokens API",
  "settings.connect": "Conex\xE3o",
  "settings.connect-desc": "Testar a conex\xE3o e iniciar a sincroniza\xE7\xE3o",
  "settings.connect-btn": "Conectar",
  "offline-create": "Sem conex\xE3o \u2014 n\xE3o \xE9 poss\xEDvel criar a tarefa. Reconecte e tente novamente.",
  "cancel": "Cancelar",
  "create": "Criar",
  "subtask-of": 'Subtarefa de "{title}"',
  "subtask-placeholder": "T\xEDtulo\u2026 (@etiqueta p1 amanh\xE3 aceites)",
  "command.refresh": "OpenTodo: atualizar",
  "command.insert-block": "OpenTodo: inserir um bloco",
  "command.not-configured": "OpenTodo Shortcodes: n\xE3o conectado \u2014 configura\xE7\xF5es do plugin"
};
var templates8 = {
  "show-more": (n) => `Ver mais (${n})`,
  "parse-error": {
    "expected-name": "Nome esperado",
    "unterminated-quote": "Aspas n\xE3o fechadas",
    "unexpected-text": (pos) => `Texto inesperado na posi\xE7\xE3o ${pos}`,
    "expected-closing-paren": "Par\xEAntese de fecho esperado",
    "invalid-energy": (val) => `N\xEDvel de energia inv\xE1lido: ${val} (deep, medium ou low)`,
    "unknown-term": (pos) => `Termo desconhecido na posi\xE7\xE3o ${pos}`,
    "expected-date": (pos) => `Valor de data esperado na posi\xE7\xE3o ${pos}`
  },
  "task-count": (open, done) => {
    let s = `${open} tarefa${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} conclu\xEDda${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Erro de renderiza\xE7\xE3o: ${msg}`,
  "filter-error": (msg) => `Erro de filtro: ${msg}`,
  "task-created": (title) => `Tarefa criada: ${title}`,
  "create-failed": (msg) => `Falha ao criar: ${msg}`,
  "update-failed": (msg) => `Falha ao atualizar: ${msg}`,
  "delete-confirm": (title) => `Excluir "${title}"?`,
  "connect-failed": (msg) => `Falha na conex\xE3o: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: falha na conex\xE3o \u2014 ${msg}`,
  "load-error": (msg) => `N\xE3o foi poss\xEDvel carregar as tarefas: ${msg}`,
  "connected": (version) => `Conectado ao OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Conectado a ${url} como ${user} \xB7 OpenTodo ${version}`,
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
  "retry": "Tekrar dene",
  "refresh": "Yenile",
  "edit-title": "Ba\u015Fl\u0131\u011F\u0131 d\xFCzenle",
  "open-in-opentodo": "OpenTodo'da a\xE7",
  "delete-task": "G\xF6revi sil",
  "add-subtask": "Alt g\xF6rev ekle\u2026",
  "due-today": "Bug\xFCne",
  "due-tomorrow": "Yar\u0131na",
  "due-next-week": "Bir hafta sonra",
  "clear-due": "Tarihi kald\u0131r",
  "priority": "\xD6ncelik",
  "subtask-created": "Alt g\xF6rev olu\u015Fturuldu",
  "task-deleted": "G\xF6rev silindi",
  "title-saved": "Ba\u015Fl\u0131k g\xFCncellendi",
  "add-task": "G\xF6rev ekle\u2026",
  "settings.connected": "Ba\u011Fland\u0131",
  "settings.disconnect": "Ba\u011Flant\u0131y\u0131 kes",
  "settings.disconnect-desc": "Token, \xF6nbelle\u011Fe al\u0131nm\u0131\u015F projeler ve etiketler bu cihazdan kald\u0131r\u0131lacak.",
  "settings.disconnect-btn": "Ba\u011Flant\u0131y\u0131 kes",
  "settings.server-url": "Sunucu adresi",
  "settings.server-url-desc": "OpenTodo sunucunuz (\xF6r. todo.example.com)",
  "settings.api-token": "API anahtar\u0131",
  "settings.api-token-desc": "Ayarlar \u2192 Entegrasyonlar \u2192 API anahtarlar\u0131'ndan tam eri\u015Fim anahtar\u0131",
  "settings.connect": "Ba\u011Flant\u0131",
  "settings.connect-desc": "Ba\u011Flant\u0131y\u0131 test et ve senkronizasyonu ba\u015Flat",
  "settings.connect-btn": "Ba\u011Flan",
  "offline-create": "\xC7evrimd\u0131\u015F\u0131 \u2014 g\xF6rev olu\u015Fturulam\u0131yor. Yeniden ba\u011Flan\u0131n ve tekrar deneyin.",
  "cancel": "\u0130ptal",
  "create": "Olu\u015Ftur",
  "subtask-of": '"{title}" alt g\xF6revi',
  "subtask-placeholder": "Ba\u015Fl\u0131k\u2026 (@etiket p1 yar\u0131n kabul edilir)",
  "command.refresh": "OpenTodo: yenile",
  "command.insert-block": "OpenTodo: blok ekle",
  "command.not-configured": "OpenTodo Shortcodes: ba\u011Fl\u0131 de\u011Fil \u2014 eklenti ayarlar\u0131"
};
var templates9 = {
  "show-more": (n) => `Daha fazla g\xF6ster (${n})`,
  "parse-error": {
    "expected-name": "\u0130sim bekleniyor",
    "unterminated-quote": "Kapat\u0131lmam\u0131\u015F t\u0131rnak i\u015Fareti",
    "unexpected-text": (pos) => `${pos} konumunda beklenmeyen metin`,
    "expected-closing-paren": "Kapanan parantez bekleniyor",
    "invalid-energy": (val) => `Ge\xE7ersiz enerji d\xFCzeyi: ${val} (deep, medium veya low)`,
    "unknown-term": (pos) => `${pos} konumunda bilinmeyen terim`,
    "expected-date": (pos) => `${pos} konumunda tarih de\u011Feri bekleniyor`
  },
  "task-count": (open, done) => {
    let s = `${open} g\xF6rev`;
    if (done > 0) s += ` \xB7 ${done} tamamland\u0131`;
    return s;
  },
  "render-error": (msg) => `G\xF6r\xFCnt\xFCleme hatas\u0131: ${msg}`,
  "filter-error": (msg) => `Filtre hatas\u0131: ${msg}`,
  "task-created": (title) => `G\xF6rev olu\u015Fturuldu: ${title}`,
  "create-failed": (msg) => `Olu\u015Fturma ba\u015Far\u0131s\u0131z: ${msg}`,
  "update-failed": (msg) => `G\xFCncelleme ba\u015Far\u0131s\u0131z: ${msg}`,
  "delete-confirm": (title) => `"${title}" silinsin mi?`,
  "connect-failed": (msg) => `Ba\u011Flant\u0131 ba\u015Far\u0131s\u0131z: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: ba\u011Flant\u0131 ba\u015Far\u0131s\u0131z \u2014 ${msg}`,
  "load-error": (msg) => `G\xF6revler y\xFCklenemedi: ${msg}`,
  "connected": (version) => `OpenTodo ${version} ile ba\u011Fland\u0131`,
  "settings.connected-desc": (url, user, version) => `${url} adresine ${user} olarak ba\u011Fland\u0131 \xB7 OpenTodo ${version}`,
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
  "retry": "\u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C",
  "refresh": "\u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C",
  "edit-title": "\u0418\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u0435",
  "open-in-opentodo": "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u0432 OpenTodo",
  "delete-task": "\u0423\u0434\u0430\u043B\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443",
  "add-subtask": "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u043F\u043E\u0434\u0437\u0430\u0434\u0430\u0447\u0443\u2026",
  "due-today": "\u041D\u0430 \u0441\u0435\u0433\u043E\u0434\u043D\u044F",
  "due-tomorrow": "\u041D\u0430 \u0437\u0430\u0432\u0442\u0440\u0430",
  "due-next-week": "\u0427\u0435\u0440\u0435\u0437 \u043D\u0435\u0434\u0435\u043B\u044E",
  "clear-due": "\u0423\u0431\u0440\u0430\u0442\u044C \u0434\u0430\u0442\u0443",
  "priority": "\u041F\u0440\u0438\u043E\u0440\u0438\u0442\u0435\u0442",
  "subtask-created": "\u041F\u043E\u0434\u0437\u0430\u0434\u0430\u0447\u0430 \u0441\u043E\u0437\u0434\u0430\u043D\u0430",
  "task-deleted": "\u0417\u0430\u0434\u0430\u0447\u0430 \u0443\u0434\u0430\u043B\u0435\u043D\u0430",
  "title-saved": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u043E",
  "add-task": "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443\u2026",
  "settings.connected": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E",
  "settings.disconnect": "\u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F",
  "settings.disconnect-desc": "\u0422\u043E\u043A\u0435\u043D, \u043A\u044D\u0448\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0435 \u043F\u0440\u043E\u0435\u043A\u0442\u044B \u0438 \u043C\u0435\u0442\u043A\u0438 \u0431\u0443\u0434\u0443\u0442 \u0443\u0434\u0430\u043B\u0435\u043D\u044B \u0441 \u044D\u0442\u043E\u0433\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430.",
  "settings.disconnect-btn": "\u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C",
  "settings.server-url": "\u0410\u0434\u0440\u0435\u0441 \u0441\u0435\u0440\u0432\u0435\u0440\u0430",
  "settings.server-url-desc": "\u0412\u0430\u0448 \u0441\u0435\u0440\u0432\u0435\u0440 OpenTodo (\u043D\u0430\u043F\u0440. todo.example.com)",
  "settings.api-token": "API-\u0442\u043E\u043A\u0435\u043D",
  "settings.api-token-desc": "\u0422\u043E\u043A\u0435\u043D \u043F\u043E\u043B\u043D\u043E\u0433\u043E \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u0438\u0437 \u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u2192 \u0418\u043D\u0442\u0435\u0433\u0440\u0430\u0446\u0438\u0438 \u2192 API-\u0442\u043E\u043A\u0435\u043D\u044B",
  "settings.connect": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435",
  "settings.connect-desc": "\u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u0438 \u0437\u0430\u043F\u0443\u0441\u0442\u0438\u0442\u044C \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0430\u0446\u0438\u044E",
  "settings.connect-btn": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C",
  "offline-create": "\u041D\u0435\u0442 \u0441\u0435\u0442\u0438 \u2014 \u0437\u0430\u0434\u0430\u0447\u0430 \u043D\u0435 \u043C\u043E\u0436\u0435\u0442 \u0431\u044B\u0442\u044C \u0441\u043E\u0437\u0434\u0430\u043D\u0430. \u0412\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u0438\u0442\u0435 \u0441\u043E\u0435\u0434\u0438\u043D\u0435\u043D\u0438\u0435 \u0438 \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435 \u043F\u043E\u043F\u044B\u0442\u043A\u0443.",
  "cancel": "\u041E\u0442\u043C\u0435\u043D\u0430",
  "create": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C",
  "subtask-of": "\u041F\u043E\u0434\u0437\u0430\u0434\u0430\u0447\u0430 \u0434\u043B\u044F \xAB{title}\xBB",
  "subtask-placeholder": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435\u2026 (@\u043C\u0435\u0442\u043A\u0430 p1 \u0437\u0430\u0432\u0442\u0440\u0430 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u044E\u0442\u0441\u044F)",
  "command.refresh": "OpenTodo: \u043E\u0431\u043D\u043E\u0432\u0438\u0442\u044C",
  "command.insert-block": "OpenTodo: \u0432\u0441\u0442\u0430\u0432\u0438\u0442\u044C \u0431\u043B\u043E\u043A",
  "command.not-configured": "OpenTodo Shortcodes: \u043D\u0435 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E \u2014 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043F\u043B\u0430\u0433\u0438\u043D\u0430"
};
var templates10 = {
  "show-more": (n) => `\u041F\u043E\u043A\u0430\u0437\u0430\u0442\u044C \u0435\u0449\u0451 (${n})`,
  "parse-error": {
    "expected-name": "\u041E\u0436\u0438\u0434\u0430\u043B\u043E\u0441\u044C \u0438\u043C\u044F",
    "unterminated-quote": "\u041D\u0435\u0437\u0430\u043A\u0440\u044B\u0442\u044B\u0435 \u043A\u0430\u0432\u044B\u0447\u043A\u0438",
    "unexpected-text": (pos) => `\u041D\u0435\u043E\u0436\u0438\u0434\u0430\u043D\u043D\u044B\u0439 \u0442\u0435\u043A\u0441\u0442 \u043D\u0430 \u043F\u043E\u0437\u0438\u0446\u0438\u0438 ${pos}`,
    "expected-closing-paren": "\u041E\u0436\u0438\u0434\u0430\u043B\u0430\u0441\u044C \u0437\u0430\u043A\u0440\u044B\u0432\u0430\u044E\u0449\u0430\u044F \u0441\u043A\u043E\u0431\u043A\u0430",
    "invalid-energy": (val) => `\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u044B\u0439 \u0443\u0440\u043E\u0432\u0435\u043D\u044C \u044D\u043D\u0435\u0440\u0433\u0438\u0438: ${val} (deep, medium \u0438\u043B\u0438 low)`,
    "unknown-term": (pos) => `\u041D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0439 \u0442\u0435\u0440\u043C\u0438\u043D \u043D\u0430 \u043F\u043E\u0437\u0438\u0446\u0438\u0438 ${pos}`,
    "expected-date": (pos) => `\u041E\u0436\u0438\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u0435 \u0434\u0430\u0442\u044B \u043D\u0430 \u043F\u043E\u0437\u0438\u0446\u0438\u0438 ${pos}`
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
  "create-failed": (msg) => `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0441\u043E\u0437\u0434\u0430\u0442\u044C: ${msg}`,
  "update-failed": (msg) => `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0431\u043D\u043E\u0432\u0438\u0442\u044C: ${msg}`,
  "delete-confirm": (title) => `\u0423\u0434\u0430\u043B\u0438\u0442\u044C \xAB${title}\xBB?`,
  "connect-failed": (msg) => `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: \u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F \u2014 ${msg}`,
  "load-error": (msg) => `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0438: ${msg}`,
  "connected": (version) => `\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E \u043A OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E \u043A ${url} \u043A\u0430\u043A ${user} \xB7 OpenTodo ${version}`,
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
  "retry": "Re\xEEncearc\u0103",
  "refresh": "Re\xEEmprosp\u0103tare",
  "edit-title": "Modific\u0103 titlul",
  "open-in-opentodo": "Deschide \xEEn OpenTodo",
  "delete-task": "\u0218terge sarcina",
  "add-subtask": "Adaug\u0103 o subsarcin\u0103\u2026",
  "due-today": "Pentru azi",
  "due-tomorrow": "Pentru m\xE2ine",
  "due-next-week": "\xCEntr-o s\u0103pt\u0103m\xE2n\u0103",
  "clear-due": "Elimin\u0103 data",
  "priority": "Prioritate",
  "subtask-created": "Subsarcin\u0103 creat\u0103",
  "task-deleted": "Sarcin\u0103 \u0219tears\u0103",
  "title-saved": "Titlu actualizat",
  "add-task": "Adaug\u0103 o sarcin\u0103\u2026",
  "settings.connected": "Conectat",
  "settings.disconnect": "Deconectare",
  "settings.disconnect-desc": "Tokenul, proiectele \u0219i etichetele din cache vor fi \u0219terse de pe acest dispozitiv.",
  "settings.disconnect-btn": "Deconecteaz\u0103",
  "settings.server-url": "Adresa serverului",
  "settings.server-url-desc": "Serverul dumneavoastr\u0103 OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acces complet din Set\u0103ri \u2192 Integr\u0103ri \u2192 Tokenuri API",
  "settings.connect": "Conectare",
  "settings.connect-desc": "Testeaz\u0103 conexiunea \u0219i porne\u0219te sincronizarea",
  "settings.connect-btn": "Conecteaz\u0103",
  "offline-create": "F\u0103r\u0103 conexiune \u2014 sarcina nu poate fi creat\u0103. Reconecta\u021Bi-v\u0103 \u0219i \xEEncerca\u021Bi din nou.",
  "cancel": "Anulare",
  "create": "Creare",
  "subtask-of": "Subsarcin\u0103 a \u201E{title}\u201D",
  "subtask-placeholder": "Titlu\u2026 (@etichet\u0103 p1 m\xE2ine acceptate)",
  "command.refresh": "OpenTodo: re\xEEmprosp\u0103teaz\u0103",
  "command.insert-block": "OpenTodo: insereaz\u0103 un bloc",
  "command.not-configured": "OpenTodo Shortcodes: neconectat \u2014 set\u0103rile pluginului"
};
var templates11 = {
  "show-more": (n) => `Arat\u0103 mai multe (${n})`,
  "parse-error": {
    "expected-name": "Nume a\u0219teptat",
    "unterminated-quote": "Ghilimele \xEEnchise gre\u0219it",
    "unexpected-text": (pos) => `Text nea\u0219teptat la pozi\u021Bia ${pos}`,
    "expected-closing-paren": "Parantez\u0103 de \xEEnchidere a\u0219teptat\u0103",
    "invalid-energy": (val) => `Nivel de energie invalid: ${val} (deep, medium sau low)`,
    "unknown-term": (pos) => `Termen necunoscut la pozi\u021Bia ${pos}`,
    "expected-date": (pos) => `Valoare de dat\u0103 a\u0219teptat\u0103 la pozi\u021Bia ${pos}`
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
  "create-failed": (msg) => `Creare e\u0219uat\u0103: ${msg}`,
  "update-failed": (msg) => `Actualizare e\u0219uat\u0103: ${msg}`,
  "delete-confirm": (title) => `\u0218tergi "${title}"?`,
  "connect-failed": (msg) => `Conexiune e\u0219uat\u0103: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: conexiune e\u0219uat\u0103 \u2014 ${msg}`,
  "load-error": (msg) => `Nu s-au putut \xEEnc\u0103rca sarcinile: ${msg}`,
  "connected": (version) => `Conectat la OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Conectat la ${url} ca ${user} \xB7 OpenTodo ${version}`,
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
  "retry": "\u518D\u8A66\u884C",
  "refresh": "\u66F4\u65B0",
  "edit-title": "\u30BF\u30A4\u30C8\u30EB\u3092\u7DE8\u96C6",
  "open-in-opentodo": "OpenTodo\u3067\u958B\u304F",
  "delete-task": "\u30BF\u30B9\u30AF\u3092\u524A\u9664",
  "add-subtask": "\u30B5\u30D6\u30BF\u30B9\u30AF\u3092\u8FFD\u52A0\u2026",
  "due-today": "\u4ECA\u65E5\u306B",
  "due-tomorrow": "\u660E\u65E5\u306B",
  "due-next-week": "1\u9031\u9593\u5F8C",
  "clear-due": "\u65E5\u4ED8\u3092\u524A\u9664",
  "priority": "\u512A\u5148\u5EA6",
  "subtask-created": "\u30B5\u30D6\u30BF\u30B9\u30AF\u3092\u4F5C\u6210\u3057\u307E\u3057\u305F",
  "task-deleted": "\u30BF\u30B9\u30AF\u3092\u524A\u9664\u3057\u307E\u3057\u305F",
  "title-saved": "\u30BF\u30A4\u30C8\u30EB\u3092\u66F4\u65B0\u3057\u307E\u3057\u305F",
  "add-task": "\u30BF\u30B9\u30AF\u3092\u8FFD\u52A0\u2026",
  "settings.connected": "\u63A5\u7D9A\u6E08\u307F",
  "settings.disconnect": "\u5207\u65AD",
  "settings.disconnect-desc": "\u30C8\u30FC\u30AF\u30F3\u3001\u30AD\u30E3\u30C3\u30B7\u30E5\u3055\u308C\u305F\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3068\u30E9\u30D9\u30EB\u304C\u3053\u306E\u30C7\u30D0\u30A4\u30B9\u304B\u3089\u524A\u9664\u3055\u308C\u307E\u3059\u3002",
  "settings.disconnect-btn": "\u5207\u65AD\u3059\u308B",
  "settings.server-url": "\u30B5\u30FC\u30D0\u30FC\u30A2\u30C9\u30EC\u30B9",
  "settings.server-url-desc": "OpenTodo\u30B5\u30FC\u30D0\u30FC\uFF08\u4F8B\uFF1Atodo.example.com\uFF09",
  "settings.api-token": "API\u30C8\u30FC\u30AF\u30F3",
  "settings.api-token-desc": "\u8A2D\u5B9A \u2192 \u9023\u643A \u2192 API\u30C8\u30FC\u30AF\u30F3\u304B\u3089\u30D5\u30EB\u30A2\u30AF\u30BB\u30B9\u30C8\u30FC\u30AF\u30F3\u3092\u53D6\u5F97",
  "settings.connect": "\u63A5\u7D9A",
  "settings.connect-desc": "\u63A5\u7D9A\u3092\u30C6\u30B9\u30C8\u3057\u3066\u540C\u671F\u3092\u958B\u59CB\u3059\u308B",
  "settings.connect-btn": "\u63A5\u7D9A\u3059\u308B",
  "offline-create": "\u30AA\u30D5\u30E9\u30A4\u30F3 \u2014 \u30BF\u30B9\u30AF\u3092\u4F5C\u6210\u3067\u304D\u307E\u305B\u3093\u3002\u63A5\u7D9A\u3092\u56DE\u5FA9\u3057\u3066\u518D\u8A66\u884C\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
  "cancel": "\u30AD\u30E3\u30F3\u30BB\u30EB",
  "create": "\u4F5C\u6210",
  "subtask-of": "\u300C{title}\u300D\u306E\u30B5\u30D6\u30BF\u30B9\u30AF",
  "subtask-placeholder": "\u30BF\u30A4\u30C8\u30EB\u2026\uFF08@\u30E9\u30D9\u30EB p1 \u660E\u65E5 \u304C\u4F7F\u3048\u307E\u3059\uFF09",
  "command.refresh": "OpenTodo: \u66F4\u65B0",
  "command.insert-block": "OpenTodo: \u30D6\u30ED\u30C3\u30AF\u3092\u633F\u5165",
  "command.not-configured": "OpenTodo Shortcodes: \u672A\u63A5\u7D9A \u2014 \u30D7\u30E9\u30B0\u30A4\u30F3\u306E\u8A2D\u5B9A"
};
var templates12 = {
  "show-more": (n) => `\u3055\u3089\u306B\u8868\u793A\uFF08${n}\uFF09`,
  "parse-error": {
    "expected-name": "\u540D\u524D\u304C\u5FC5\u8981\u3067\u3059",
    "unterminated-quote": "\u5F15\u7528\u7B26\u304C\u9589\u3058\u3089\u308C\u3066\u3044\u307E\u305B\u3093",
    "unexpected-text": (pos) => `${pos} \u6587\u5B57\u76EE\u306B\u4E88\u671F\u3057\u306A\u3044\u30C6\u30AD\u30B9\u30C8`,
    "expected-closing-paren": "\u9589\u3058\u62EC\u5F27\u304C\u5FC5\u8981\u3067\u3059",
    "invalid-energy": (val) => `\u7121\u52B9\u306A\u30A8\u30CD\u30EB\u30AE\u30FC\u30EC\u30D9\u30EB: ${val}\uFF08deep\u3001medium\u3001low\uFF09`,
    "unknown-term": (pos) => `${pos} \u6587\u5B57\u76EE\u306B\u4E0D\u660E\u306A\u7528\u8A9E`,
    "expected-date": (pos) => `${pos} \u6587\u5B57\u76EE\u306B\u65E5\u4ED8\u304C\u5FC5\u8981\u3067\u3059`
  },
  "task-count": (open, done) => {
    let s = `${open}\u4EF6\u306E\u30BF\u30B9\u30AF`;
    if (done > 0) s += ` \xB7 ${done}\u4EF6\u5B8C\u4E86`;
    return s;
  },
  "render-error": (msg) => `\u8868\u793A\u30A8\u30E9\u30FC\uFF1A${msg}`,
  "filter-error": (msg) => `\u30D5\u30A3\u30EB\u30BF\u30FC\u30A8\u30E9\u30FC\uFF1A${msg}`,
  "task-created": (title) => `\u30BF\u30B9\u30AF\u3092\u4F5C\u6210\u3057\u307E\u3057\u305F\uFF1A${title}`,
  "create-failed": (msg) => `\u4F5C\u6210\u306B\u5931\u6557\u3057\u307E\u3057\u305F\uFF1A${msg}`,
  "update-failed": (msg) => `\u66F4\u65B0\u306B\u5931\u6557\u3057\u307E\u3057\u305F\uFF1A${msg}`,
  "delete-confirm": (title) => `\u300C${title}\u300D\u3092\u524A\u9664\u3057\u307E\u3059\u304B\uFF1F`,
  "connect-failed": (msg) => `\u63A5\u7D9A\u306B\u5931\u6557\u3057\u307E\u3057\u305F\uFF1A${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes\uFF1A\u63A5\u7D9A\u306B\u5931\u6557\u3057\u307E\u3057\u305F \u2014 ${msg}`,
  "load-error": (msg) => `\u30BF\u30B9\u30AF\u3092\u8AAD\u307F\u8FBC\u3081\u307E\u305B\u3093\u3067\u3057\u305F\uFF1A${msg}`,
  "connected": (version) => `OpenTodo ${version} \u306B\u63A5\u7D9A\u3057\u307E\u3057\u305F`,
  "settings.connected-desc": (url, user, version) => `${url} \u306B ${user} \u3068\u3057\u3066\u63A5\u7D9A\u6E08\u307F \xB7 OpenTodo ${version}`,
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
  "retry": "\u91CD\u8A66",
  "refresh": "\u91CD\u65B0\u6574\u7406",
  "edit-title": "\u7DE8\u8F2F\u6A19\u984C",
  "open-in-opentodo": "\u5728 OpenTodo \u958B\u555F",
  "delete-task": "\u522A\u9664\u4EFB\u52D9",
  "add-subtask": "\u65B0\u589E\u5B50\u4EFB\u52D9\u2026",
  "due-today": "\u8A2D\u70BA\u4ECA\u5929",
  "due-tomorrow": "\u8A2D\u70BA\u660E\u5929",
  "due-next-week": "\u4E00\u9031\u5F8C",
  "clear-due": "\u79FB\u9664\u65E5\u671F",
  "priority": "\u512A\u5148\u9806\u5E8F",
  "subtask-created": "\u5DF2\u5EFA\u7ACB\u5B50\u4EFB\u52D9",
  "task-deleted": "\u5DF2\u522A\u9664\u4EFB\u52D9",
  "title-saved": "\u5DF2\u66F4\u65B0\u6A19\u984C",
  "add-task": "\u65B0\u589E\u4EFB\u52D9\u2026",
  "settings.connected": "\u5DF2\u9023\u7DDA",
  "settings.disconnect": "\u4E2D\u65B7\u9023\u7DDA",
  "settings.disconnect-desc": "\u6B0A\u6756\u3001\u5FEB\u53D6\u7684\u5C08\u6848\u548C\u6A19\u7C64\u5C07\u5F9E\u6B64\u88DD\u7F6E\u4E2D\u79FB\u9664\u3002",
  "settings.disconnect-btn": "\u4E2D\u65B7\u9023\u7DDA",
  "settings.server-url": "\u4F3A\u670D\u5668\u4F4D\u5740",
  "settings.server-url-desc": "\u60A8\u7684 OpenTodo \u4F3A\u670D\u5668\uFF08\u4F8B\u5982 todo.example.com\uFF09",
  "settings.api-token": "API \u6B0A\u6756",
  "settings.api-token-desc": "\u5F9E\u8A2D\u5B9A \u2192 \u6574\u5408 \u2192 API \u6B0A\u6756\u53D6\u5F97\u5B8C\u6574\u5B58\u53D6\u6B0A\u6756",
  "settings.connect": "\u9023\u7DDA",
  "settings.connect-desc": "\u6E2C\u8A66\u9023\u7DDA\u4E26\u958B\u59CB\u540C\u6B65",
  "settings.connect-btn": "\u9023\u7DDA",
  "offline-create": "\u96E2\u7DDA \u2014 \u7121\u6CD5\u5EFA\u7ACB\u4EFB\u52D9\u3002\u8ACB\u91CD\u65B0\u9023\u7DDA\u5F8C\u518D\u8A66\u4E00\u6B21\u3002",
  "cancel": "\u53D6\u6D88",
  "create": "\u5EFA\u7ACB",
  "subtask-of": "\u300C{title}\u300D\u7684\u5B50\u4EFB\u52D9",
  "subtask-placeholder": "\u6A19\u984C\u2026\uFF08\u53EF\u7528 @\u6A19\u7C64 p1 \u660E\u5929\uFF09",
  "command.refresh": "OpenTodo\uFF1A\u91CD\u65B0\u6574\u7406",
  "command.insert-block": "OpenTodo\uFF1A\u63D2\u5165\u5340\u584A",
  "command.not-configured": "OpenTodo Shortcodes\uFF1A\u672A\u9023\u7DDA \u2014 \u5916\u639B\u8A2D\u5B9A"
};
var templates13 = {
  "show-more": (n) => `\u986F\u793A\u66F4\u591A\uFF08${n}\uFF09`,
  "parse-error": {
    "expected-name": "\u9810\u671F\u540D\u7A31",
    "unterminated-quote": "\u5F15\u865F\u672A\u9589\u5408",
    "unexpected-text": (pos) => `\u4F4D\u7F6E ${pos} \u6709\u975E\u9810\u671F\u7684\u6587\u5B57`,
    "expected-closing-paren": "\u9810\u671F\u53F3\u62EC\u865F",
    "invalid-energy": (val) => `\u7121\u6548\u7684\u7CBE\u529B\u7B49\u7D1A\uFF1A${val}\uFF08deep\u3001medium\u3001low\uFF09`,
    "unknown-term": (pos) => `\u4F4D\u7F6E ${pos} \u6709\u672A\u77E5\u8A5E\u5F59`,
    "expected-date": (pos) => `\u4F4D\u7F6E ${pos} \u9810\u671F\u65E5\u671F\u503C`
  },
  "task-count": (open, done) => {
    let s = `${open} \u500B\u4EFB\u52D9`;
    if (done > 0) s += ` \xB7 ${done} \u500B\u5DF2\u5B8C\u6210`;
    return s;
  },
  "render-error": (msg) => `\u986F\u793A\u932F\u8AA4\uFF1A${msg}`,
  "filter-error": (msg) => `\u7BE9\u9078\u932F\u8AA4\uFF1A${msg}`,
  "task-created": (title) => `\u5DF2\u5EFA\u7ACB\u4EFB\u52D9\uFF1A${title}`,
  "create-failed": (msg) => `\u5EFA\u7ACB\u5931\u6557\uFF1A${msg}`,
  "update-failed": (msg) => `\u66F4\u65B0\u5931\u6557\uFF1A${msg}`,
  "delete-confirm": (title) => `\u522A\u9664\u300C${title}\u300D\uFF1F`,
  "connect-failed": (msg) => `\u9023\u7DDA\u5931\u6557\uFF1A${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes\uFF1A\u9023\u7DDA\u5931\u6557 \u2014 ${msg}`,
  "load-error": (msg) => `\u7121\u6CD5\u8F09\u5165\u4EFB\u52D9\uFF1A${msg}`,
  "connected": (version) => `\u5DF2\u9023\u7DDA\u81F3 OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `\u5DF2\u9023\u7DDA\u81F3 ${url}\uFF0C\u4F7F\u7528\u8005 ${user} \xB7 OpenTodo ${version}`,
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
  zh: { strings: strings13, templates: templates13 }
};
var loc = locales.en;
function detectLang() {
  return import_obsidian2.moment.locale().slice(0, 2);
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
var KEYWORDS = /* @__PURE__ */ new Set([
  // English
  "overdue",
  "today",
  "tomorrow",
  "no date",
  "no time",
  "no deadline",
  "no start",
  "no project",
  "no labels",
  "someday",
  "deferred",
  "evening",
  "morning",
  "afternoon",
  "blocked",
  "unblocked",
  "available",
  "habit",
  "recurring",
  "subtask",
  "completed",
  "open",
  // French
  "en retard",
  "aujourd'hui",
  "demain",
  "sans date",
  "sans heure",
  "sans \xE9ch\xE9ance",
  "un jour",
  "sans projet",
  "sans \xE9tiquette",
  "un de ces jours",
  "report\xE9",
  "soir",
  "matin",
  "apr\xE8s-midi",
  "bloqu\xE9",
  "d\xE9bloqu\xE9",
  "disponible",
  "habitude",
  "r\xE9current",
  "sous-t\xE2che",
  "termin\xE9",
  "ouvert"
]);
var KEYWORD_ALIASES = {
  "en retard": "overdue",
  "aujourd'hui": "today",
  "demain": "tomorrow",
  "sans date": "date",
  // noField below
  "sans heure": "time",
  "sans \xE9ch\xE9ance": "deadline",
  "un jour": "someday",
  "sans projet": "project",
  "sans \xE9tiquette": "labels",
  "un de ces jours": "someday",
  "report\xE9": "deferred",
  "soir": "evening",
  "matin": "morning",
  "apr\xE8s-midi": "afternoon",
  "bloqu\xE9": "blocked",
  "d\xE9bloqu\xE9": "unblocked",
  "disponible": "available",
  "habitude": "habit",
  "r\xE9current": "recurring",
  "sous-t\xE2che": "subtask",
  "termin\xE9": "completed",
  "ouvert": "open"
};
var COMPARE_FIELDS = /* @__PURE__ */ new Set(["due", "created", "deadline", "start", "completed"]);
var WEEKDAYS = /* @__PURE__ */ new Set([
  // English
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  // French
  "lundi",
  "mardi",
  "mercredi",
  "jeudi",
  "vendredi",
  "samedi",
  "dimanche"
]);
var DATE_WORD_ALIASES = {
  "aujourd'hui": "today",
  "demain": "tomorrow",
  "hier": "yesterday",
  "apr\xE8s-demain": "day after tomorrow",
  "lundi": "monday",
  "mardi": "tuesday",
  "mercredi": "wednesday",
  "jeudi": "thursday",
  "vendredi": "friday",
  "samedi": "saturday",
  "dimanche": "sunday"
};
var ParseError = class extends Error {
  constructor(message, position) {
    super(message);
    this.position = position;
    this.name = "ParseError";
  }
};
var TokenStream = class {
  constructor(input) {
    this.input = input;
  }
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
    while (this.pos < this.input.length && !/[&|!()=<>]/.test(this.input[this.pos])) {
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
  atEnd() {
    this.skipWhitespace();
    return this.pos >= this.input.length;
  }
  remaining() {
    return this.input.substring(this.pos);
  }
};
function parseFilter(input) {
  const stream = new TokenStream(input.trim());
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
  while (s.match("&")) {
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
  const multiWordKeywords = [...KEYWORDS].filter((kw) => kw.includes(" ")).sort((a, b) => b.length - a.length);
  for (const kw of multiWordKeywords) {
    if (s.matchWord(kw)) {
      const english = KEYWORD_ALIASES[kw] ?? kw;
      if (kw.startsWith("no ") || kw.startsWith("sans ")) {
        const field = kw.startsWith("no ") ? kw.substring(3) : english;
        return { type: "noField", field };
      }
      return { type: "keyword", name: english };
    }
  }
  for (const field of COMPARE_FIELDS) {
    const savedPos = s.pos;
    if (s.matchWord(field)) {
      s.skipWhitespace();
      const op = tryReadOp(s);
      if (op) {
        const value = readDateValue(s);
        return { type: "comparison", field, op, value };
      }
      s.pos = savedPos;
    }
  }
  const singleWordKeywords = [...KEYWORDS].filter((kw) => !kw.includes(" "));
  for (const kw of singleWordKeywords) {
    if (s.matchWord(kw)) {
      return { type: "keyword", name: KEYWORD_ALIASES[kw] ?? kw };
    }
  }
  if (s.match("search:")) {
    const text = s.readMultiWordName();
    return { type: "search", field: "both", text };
  }
  if (s.match("notes:")) {
    const text = s.readMultiWordName();
    return { type: "search", field: "notes", text };
  }
  if (s.match("energy:")) {
    const val = s.readName().toLowerCase();
    if (val === "deep" || val === "medium" || val === "low") {
      return { type: "energy", value: val };
    }
    throw new ParseError(tp("invalid-energy")(val), s.pos + 1);
  }
  if (s.match("section:")) {
    const name = s.readMultiWordName();
    return { type: "section", name };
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
  throw new ParseError(tp("unknown-term")(s.pos + 1), s.pos + 1);
}
function tryReadOp(s) {
  s.skipWhitespace();
  if (s.match("<=")) return "<=";
  if (s.match(">=")) return ">=";
  if (s.match("<")) return "<";
  if (s.match(">")) return ">";
  if (s.match("=")) return "=";
  if (s.matchWord("before")) return "before";
  if (s.matchWord("after")) return "after";
  return null;
}
function readDateValue(s) {
  s.skipWhitespace();
  const simpleKeywords = [
    "today",
    "tomorrow",
    "yesterday",
    "day after tomorrow",
    "aujourd'hui",
    "demain",
    "hier",
    "apr\xE8s-demain"
  ].sort((a, b) => b.length - a.length);
  for (const kw of simpleKeywords) {
    if (s.matchWord(kw)) {
      const english = DATE_WORD_ALIASES[kw] ?? kw;
      if (english === "day after tomorrow") {
        return { kind: "offset", days: 2, direction: "future" };
      }
      return { kind: "relative", name: english };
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
    return { kind: "absolute", date: phrase.date };
  }
  const period = matchPeriodWords(s.remaining());
  if (period) {
    s.pos += period.length;
    return { kind: "period", name: `${period.prefix} ${period.unit}` };
  }
  const dmy = s.remaining().match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (dmy) {
    s.pos += dmy[0].length;
    return { kind: "absolute", date: `${dmy[3]}-${dmy[2]}-${dmy[1]}` };
  }
  const dateMatch = s.remaining().match(/^(\d{4}-\d{2}-\d{2})/);
  if (dateMatch) {
    s.pos += dateMatch[1].length;
    return { kind: "absolute", date: dateMatch[1] };
  }
  for (const day of WEEKDAYS) {
    if (s.matchWord(day)) {
      return { kind: "relative", name: DATE_WORD_ALIASES[day] ?? day };
    }
  }
  const weekMatch = s.remaining().match(/^(\d{4}-W\d{2})/i);
  if (weekMatch) {
    s.pos += weekMatch[1].length;
    return { kind: "period", name: weekMatch[1] };
  }
  const monthMatch = s.remaining().match(/^(\d{4}-\d{2})(?!\d)/);
  if (monthMatch) {
    s.pos += monthMatch[1].length;
    return { kind: "period", name: monthMatch[1] };
  }
  throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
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
  return tasks.filter((task) => {
    if (task.deleted_at) return false;
    if (!includeCompleted && task.completed_at) return false;
    const proj = engine.projects.get(task.project_id ?? "");
    if (proj?.archived) return false;
    return evalNode(filter, task, engine);
  });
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
function evalNode(node, task, engine) {
  switch (node.type) {
    case "and":
      return evalNode(node.left, task, engine) && evalNode(node.right, task, engine);
    case "or":
      return evalNode(node.left, task, engine) || evalNode(node.right, task, engine);
    case "not":
      return !evalNode(node.child, task, engine);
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
      return evalKeyword(node.name, task);
    case "noField":
      return evalNoField(node.field, task);
    case "search":
      return evalSearch(node.field, node.text, task);
    case "section": {
      if (!task.section_id) return false;
      const sec = engine.sections.get(task.section_id);
      return sec ? matchWildcard(node.name, sec.name) : false;
    }
    case "energy":
      return task.energy === node.value;
    default:
      return false;
  }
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
function msToDate(ms) {
  return localDateStr(new Date(ms));
}
function resolveDateValue(value) {
  switch (value.kind) {
    case "relative": {
      const today = todayStr();
      if (value.name === "today") return { type: "single", date: today };
      if (value.name === "tomorrow") return { type: "single", date: addDays(today, 1) };
      if (value.name === "yesterday") return { type: "single", date: addDays(today, -1) };
      const dayIndex = weekdayIndex(value.name);
      if (dayIndex >= 0) {
        const now = /* @__PURE__ */ new Date();
        const currentDay = now.getDay();
        const normalizedCurrent = currentDay === 0 ? 7 : currentDay;
        const normalizedTarget = dayIndex === 0 ? 7 : dayIndex;
        let diff = normalizedTarget - normalizedCurrent;
        if (diff < 0) diff += 7;
        return { type: "single", date: addDays(today, diff) };
      }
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
      return resolvePeriod(value.name);
  }
}
function resolvePeriod(name) {
  const now = /* @__PURE__ */ new Date();
  const lower = name.toLowerCase();
  if (lower.startsWith("this ") || lower.startsWith("last ") || lower.startsWith("next ")) {
    const [prefix, unit] = lower.split(" ");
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
    if (unit === "quarter") {
      const currentQuarter = Math.floor(now.getMonth() / 3);
      const targetQuarter = currentQuarter + offset;
      const year = now.getFullYear();
      const startMonth = targetQuarter * 3;
      const start = new Date(year, startMonth, 1);
      const end = new Date(year, startMonth + 3, 0);
      return { type: "range", start: msToDate(start.getTime()), end: msToDate(end.getTime()) };
    }
  }
  return null;
}
function weekdayIndex(name) {
  const days = {
    sunday: 0,
    monday: 1,
    tuesday: 2,
    wednesday: 3,
    thursday: 4,
    friday: 5,
    saturday: 6
  };
  return days[name.toLowerCase()] ?? -1;
}
function compareDates(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
function evalKeyword(name, task) {
  const today = todayStr();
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
      return (task.blocked_by?.length ?? 0) > 0;
    case "unblocked":
    case "available":
      return (task.blocked_by?.length ?? 0) === 0;
    case "habit":
      return task.habit === true;
    case "recurring":
      return task.recurrence !== null && task.recurrence !== void 0;
    case "subtask":
      return task.parent_id !== null && task.parent_id !== void 0;
    case "completed":
      return task.completed_at !== null;
    case "open":
      return task.completed_at === null;
  }
  return false;
}
function evalNoField(field, task) {
  switch (field) {
    case "date":
      return task.due === null;
    case "time":
      return task.due === null || !task.due.time;
    case "deadline":
      return !task.deadline;
    case "start":
      return task.start === null || task.start === void 0;
    case "project":
      return task.project_id === null;
    case "labels":
      return !task.labels || task.labels.length === 0;
  }
  return false;
}
function evalSearch(field, text, task) {
  const lower = text.toLowerCase();
  if (field === "title" || field === "both") {
    if (task.title.toLowerCase().includes(lower)) return true;
  }
  if (field === "notes" || field === "both") {
    if (task.description?.toLowerCase().includes(lower)) return true;
  }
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
        const resolved = resolveDateValueToDue(node.value);
        if (resolved) out.due = resolved;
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
function resolveDateValueToDue(value) {
  switch (value.kind) {
    case "relative": {
      const today = todayStr();
      if (value.name === "today") return { date: today };
      if (value.name === "tomorrow") return { date: addDays(today, 1) };
      if (value.name === "yesterday") return { date: addDays(today, -1) };
      const dayIdx = weekdayIndex2(value.name);
      if (dayIdx >= 0) {
        const now = /* @__PURE__ */ new Date();
        const cur = now.getDay() === 0 ? 7 : now.getDay();
        const tgt = dayIdx === 0 ? 7 : dayIdx;
        let diff = tgt - cur;
        if (diff < 0) diff += 7;
        return { date: addDays(today, diff) };
      }
      return null;
    }
    case "absolute":
      return { date: value.date };
    case "offset": {
      const days = value.direction === "past" ? -value.days : value.days;
      return { date: addDays(todayStr(), days) };
    }
    default:
      return null;
  }
}
function weekdayIndex2(name) {
  const days = {
    sunday: 0,
    monday: 1,
    tuesday: 2,
    wednesday: 3,
    thursday: 4,
    friday: 5,
    saturday: 6
  };
  return days[name.toLowerCase()] ?? -1;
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
  const today = /* @__PURE__ */ new Date();
  let rest = input;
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
          result.labels.push(label.id);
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
        result.due = { date: phrase.date };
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
        result.labels.push(label.id);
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
        result.time = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
        continue;
      }
    }
    const dmyMatch = token.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (dmyMatch) {
      if (!result.due) result.due = { date: `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}` };
      continue;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(token)) {
      if (!result.due) result.due = { date: token };
      continue;
    }
    const lower = token.toLowerCase();
    if (lower in SIMPLE_DATE_KEYWORDS) {
      if (!result.due) result.due = { date: SIMPLE_DATE_KEYWORDS[lower]() };
      else parts.push(token);
      continue;
    }
    if (lower in WEEKDAY_WORDS) {
      if (!result.due) {
        const dayIndex = WEEKDAY_WORDS[lower];
        let diff = dayIndex - today.getDay();
        if (diff <= 0) diff += 7;
        result.due = { date: addDays(todayStr(), diff) };
      } else {
        parts.push(token);
      }
      continue;
    }
    parts.push(token);
  }
  result.title = parts.join(" ").replace(/\s+/g, " ").trim();
  if (result.due && result.time) {
    result.due.time = result.time;
  }
  return result;
}

// src/renderer.ts
var PRIORITY_CSS_VARS = {
  1: "var(--ot-p1)",
  2: "var(--ot-p2)",
  3: "var(--ot-p3)",
  4: "var(--ot-p4)"
};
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
function formatDueLabel(dateStr) {
  const today = todayStr();
  const tomorrowStr = addDays(today, 1);
  const yesterdayStr = addDays(today, -1);
  const lang = import_obsidian3.moment.locale() || "fr-FR";
  if (dateStr === today) {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(0, "day");
  }
  if (dateStr === tomorrowStr) {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(1, "day");
  }
  if (dateStr === yesterdayStr) {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-1, "day");
  }
  const d = /* @__PURE__ */ new Date(dateStr + "T00:00:00");
  const todayDate = /* @__PURE__ */ new Date(today + "T00:00:00");
  const diffDays = Math.round((d.getTime() - todayDate.getTime()) / 864e5);
  if (diffDays > 0 && diffDays <= 6) {
    return d.toLocaleDateString(lang, { weekday: "long" });
  }
  return d.toLocaleDateString(lang, { day: "numeric", month: "short" });
}
var ShortcodeRenderer = class extends import_obsidian3.MarkdownRenderChild {
  constructor(containerEl, source, engine, serverUrl, onCreateTask, sourcePath, vaultName) {
    super(containerEl);
    this.source = source;
    this.engine = engine;
    this.serverUrl = serverUrl;
    this.onCreateTask = onCreateTask;
    this.sourcePath = sourcePath;
    this.vaultName = vaultName;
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
      this.visibleCount = this.more ?? 0;
      this.filter = parseFilter(opts.filterSource);
    } catch (e) {
      this.parseError = e instanceof Error ? e.message : String(e);
    }
  }
  filter = null;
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
  visibleCount = 0;
  sectionVisibleCounts = /* @__PURE__ */ new Map();
  onload() {
    this.render();
    const cb = () => this.render();
    this.engine.addListener(cb);
    this.unsubscribe = () => this.engine.removeListener(cb);
  }
  onunload() {
    this.unsubscribe?.();
  }
  render() {
    const el = this.containerEl;
    el.empty();
    el.addClass("opentodo-shortcode");
    try {
      this.renderInner(el);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      el.createDiv({ cls: "opentodo-error", text: tf("render-error")(msg) });
    }
  }
  renderInner(el) {
    if (this.parseError) {
      el.createDiv({ cls: "opentodo-error", text: tf("filter-error")(this.parseError) });
      return;
    }
    if (!this.filter) return;
    if (!this.engine.loaded) {
      const hasHydratedData = this.engine.tasks.size > 0;
      if (!hasHydratedData || this.engine.loadError) {
        if (this.engine.loadError) {
          const errEl = el.createDiv({ cls: "opentodo-error" });
          errEl.createSpan({ text: tf("load-error")(this.engine.loadError) });
          const retryBtn = errEl.createEl("button", {
            cls: "ot-more-btn ot-retry-btn",
            text: t("retry")
          });
          retryBtn.addEventListener("click", () => {
            retryBtn.setAttribute("disabled", "true");
            retryBtn.setText(t("loading"));
            void this.engine.retry();
          });
          if (hasHydratedData) {
            this.renderTaskData(el);
          }
          return;
        }
        el.createDiv({ cls: "ot-loading", text: t("loading") });
        return;
      }
    }
    const allTasks = Array.from(this.engine.tasks.values());
    const matched = this.filterTasks(allTasks);
    const header = el.createDiv({ cls: "ot-header" });
    const openCount = matched.filter((t2) => !t2.completed_at).length;
    const doneCount = matched.filter((t2) => t2.completed_at).length;
    const countEl = header.createSpan({ cls: "ot-count" });
    countEl.setText(tf("task-count")(openCount, doneCount));
    header.createSpan({ cls: "ot-header-sep", text: "\xB7" });
    const refreshBtn = header.createEl("button", { cls: "ot-refresh-btn" });
    (0, import_obsidian3.setIcon)(refreshBtn, "refresh-cw");
    refreshBtn.setAttribute("aria-label", t("refresh"));
    refreshBtn.addEventListener("click", () => {
      refreshBtn.setAttribute("disabled", "true");
      this.engine.refresh().catch(() => {
      }).finally(() => this.render());
    });
    if (!this.noinput) {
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
  /** Shared by the loaded path and the hydrated-cache path. */
  renderTaskData(el) {
    const allTasks = Array.from(this.engine.tasks.values());
    const matched = this.filterTasks(allTasks);
    const header = el.createDiv({ cls: "ot-header" });
    const openCount = matched.filter((t2) => !t2.completed_at).length;
    const doneCount = matched.filter((t2) => t2.completed_at).length;
    const countEl = header.createSpan({ cls: "ot-count" });
    countEl.setText(tf("task-count")(openCount, doneCount));
    if (matched.length === 0) {
      el.createDiv({ cls: "ot-empty", text: t("empty") });
    } else if (this.showSections) {
      this.renderWithSections(el, matched);
    } else {
      this.renderTaskList(el, matched);
    }
  }
  /** Filter + subtask expansion + sort, shared by both render paths. */
  filterTasks(allTasks) {
    let matched = evaluateFilter(this.filter, allTasks, this.engine, {
      includeCompleted: this.showCompleted
    });
    if (!filterMentionsSubtasks(this.filter)) {
      matched = matched.filter((t2) => !t2.parent_id);
    }
    if (this.showSubtasks) {
      const matchedIds = new Set(matched.map((t2) => t2.id));
      const subtasks = allTasks.filter(
        (t2) => t2.parent_id && matchedIds.has(t2.parent_id) && !t2.deleted_at
      );
      matched = [...matched, ...subtasks];
    }
    matched.sort((a, b) => {
      if (a.completed_at && !b.completed_at) return 1;
      if (!a.completed_at && b.completed_at) return -1;
      let cmp = 0;
      switch (this.sortMode) {
        case "due":
          if (a.due && b.due) cmp = a.due.date.localeCompare(b.due.date);
          else if (a.due && !b.due) cmp = -1;
          else if (!a.due && b.due) cmp = 1;
          break;
        case "created":
          cmp = a.created_at - b.created_at;
          break;
        case "title":
          cmp = a.title.localeCompare(b.title);
          break;
        case "priority":
        default:
          if ((a.priority ?? 4) !== (b.priority ?? 4)) {
            cmp = (a.priority ?? 4) - (b.priority ?? 4);
          } else if (a.due && b.due) {
            cmp = a.due.date.localeCompare(b.due.date);
          } else if (a.due && !b.due) {
            cmp = -1;
          } else if (!a.due && b.due) {
            cmp = 1;
          }
          break;
      }
      return this.sortDesc ? -cmp : cmp;
    });
    return matched;
  }
  renderTaskList(el, tasks) {
    let displayTasks;
    let showMoreBtn = false;
    if (this.limit !== null) {
      displayTasks = tasks.slice(0, this.limit);
    } else if (this.more !== null) {
      if (this.visibleCount <= 0) this.visibleCount = this.more;
      displayTasks = tasks.slice(0, this.visibleCount);
      showMoreBtn = this.visibleCount < tasks.length;
    } else {
      displayTasks = tasks;
    }
    const listEl = el.createDiv({ cls: "ot-task-list" });
    this.renderTaskItems(listEl, displayTasks);
    if (showMoreBtn) {
      const remaining = tasks.length - this.visibleCount;
      const btn = el.createEl("button", {
        cls: "ot-more-btn",
        text: tf("show-more")(remaining)
      });
      btn.addEventListener("click", () => {
        this.visibleCount += this.more;
        this.render();
      });
    }
  }
  renderWithSections(el, tasks) {
    const sectionMap = /* @__PURE__ */ new Map();
    const noSection = [];
    const sectionOrder = [];
    for (const task of tasks) {
      if (task.parent_id) continue;
      const sid = task.section_id ?? "";
      if (!sid) {
        noSection.push(task);
      } else {
        if (!sectionMap.has(sid)) {
          sectionMap.set(sid, []);
          sectionOrder.push(sid);
        }
        sectionMap.get(sid).push(task);
      }
    }
    const subtasksByParent = /* @__PURE__ */ new Map();
    if (this.showSubtasks) {
      for (const task of tasks) {
        if (!task.parent_id) continue;
        const list = subtasksByParent.get(task.parent_id) ?? [];
        list.push(task);
        subtasksByParent.set(task.parent_id, list);
      }
    }
    if (noSection.length > 0) {
      this.renderSectionBlock(el, null, noSection, subtasksByParent);
    }
    for (const sid of sectionOrder) {
      const sectionTasks = sectionMap.get(sid);
      this.renderSectionBlock(el, sid, sectionTasks, subtasksByParent);
    }
  }
  renderSectionBlock(el, sectionId, tasks, subtasksByParent) {
    const sectionKey = sectionId ?? "__none__";
    const sectionName = sectionId ? this.engine.getSectionName(sectionId) ?? sectionId : null;
    const wrapper = el.createDiv({ cls: "ot-section" });
    if (sectionName) {
      wrapper.createDiv({ cls: "ot-section-header", text: sectionName });
    }
    let displayTasks;
    let showMoreBtn = false;
    if (this.limit !== null) {
      displayTasks = tasks.slice(0, this.limit);
    } else if (this.more !== null) {
      const visible = this.sectionVisibleCounts.get(sectionKey) ?? this.more;
      displayTasks = tasks.slice(0, visible);
      showMoreBtn = visible < tasks.length;
    } else {
      displayTasks = tasks;
    }
    const listEl = wrapper.createDiv({ cls: "ot-task-list" });
    if (this.showSubtasks) {
      for (const task of displayTasks) {
        const children = subtasksByParent.get(task.id);
        this.renderTask(listEl, task, 0, children);
        if (children) {
          const subList = listEl.createDiv({ cls: "ot-subtask-group" });
          for (const child of children) {
            this.renderTask(subList, child, 1);
          }
        }
      }
    } else {
      for (const task of displayTasks) {
        this.renderTask(listEl, task, 0);
      }
    }
    if (showMoreBtn) {
      const visible = this.sectionVisibleCounts.get(sectionKey) ?? this.more;
      const remaining = tasks.length - visible;
      const btn = wrapper.createEl("button", {
        cls: "ot-more-btn",
        text: tf("show-more")(remaining)
      });
      btn.addEventListener("click", () => {
        const cur = this.sectionVisibleCounts.get(sectionKey) ?? this.more;
        this.sectionVisibleCounts.set(sectionKey, cur + this.more);
        this.render();
      });
    }
  }
  renderTaskItems(listEl, displayTasks) {
    if (this.showSubtasks) {
      const parentIds = new Set(displayTasks.filter((t2) => !t2.parent_id).map((t2) => t2.id));
      const childrenOf = /* @__PURE__ */ new Map();
      const roots = [];
      for (const task of displayTasks) {
        if (task.parent_id && parentIds.has(task.parent_id)) {
          const list = childrenOf.get(task.parent_id) ?? [];
          list.push(task);
          childrenOf.set(task.parent_id, list);
        } else if (!task.parent_id) {
          roots.push(task);
        } else {
          roots.push(task);
        }
      }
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
    } else {
      for (const task of displayTasks) {
        this.renderTask(listEl, task, 0);
      }
    }
  }
  renderTask(listEl, task, depth = 0, children, isLastChild = false) {
    const row = listEl.createDiv({ cls: "ot-task" });
    row.setAttribute("data-task-id", task.id);
    if (depth > 0) {
      row.addClass("ot-task--subtask");
    }
    if (children && children.length > 0) {
      row.addClass("ot-task--has-subtasks");
    }
    if (task.completed_at) row.addClass("ot-task--done");
    if (task.due && !task.completed_at) {
      const today = todayStr();
      if (task.due.date < today) {
        row.addClass("ot-task--overdue");
      } else if (task.due.date === today) {
        row.addClass("ot-task--due-today");
      }
    }
    const prio = task.priority ?? 4;
    const color = PRIORITY_CSS_VARS[prio] ?? PRIORITY_CSS_VARS[4];
    const checkWrap = row.createDiv({ cls: "ot-check-wrap" });
    const checkBtn = checkWrap.createEl("button", { cls: "ot-check" });
    checkBtn.style.setProperty("--ot-prio-color", color);
    if (task.completed_at) {
      checkBtn.addClass("ot-check--done");
      (0, import_obsidian3.setIcon)(checkBtn, "check");
    }
    checkBtn.addEventListener("click", () => {
      checkBtn.setAttribute("disabled", "true");
      const toggle = task.completed_at ? this.engine.pushReopenTask(task.id) : this.engine.pushCompleteTask(task.id);
      toggle.catch((e) => {
        const msg = e instanceof Error ? e.message : String(e);
        this.noticeForError(msg, tf("update-failed")(msg));
        checkBtn.removeAttribute("disabled");
      });
    });
    const body = row.createDiv({ cls: "ot-task-body" });
    const titleRow = body.createDiv({ cls: "ot-title-row" });
    const titleEl = titleRow.createSpan({ cls: "ot-title", text: task.title });
    titleEl.setAttribute("role", "button");
    titleEl.setAttribute("tabindex", "0");
    const openBtn = titleRow.createEl("a", {
      cls: "ot-open-btn",
      href: `${this.serverUrl}/?task=${encodeURIComponent(task.id)}`
    });
    (0, import_obsidian3.setIcon)(openBtn, "external-link");
    openBtn.setAttribute("target", "_blank");
    openBtn.setAttribute("rel", "noopener");
    openBtn.setAttribute("aria-label", t("open-in-opentodo"));
    const openTaskInApp = () => {
      window.open(
        `${this.serverUrl}/?task=${encodeURIComponent(task.id)}`,
        "_blank",
        "noopener"
      );
    };
    titleEl.addEventListener("click", (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        openTaskInApp();
        return;
      }
      e.preventDefault();
      this.editTaskTitle(task);
    });
    titleEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this.editTaskTitle(task);
      }
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.openTaskMenu(e, task);
    });
    const hasChildren = children && children.length > 0;
    const hasMeta = task.due || prio < 4 || task.project_id || (task.labels ?? []).length > 0 || hasChildren;
    if (hasMeta) {
      const meta = body.createDiv({ cls: "ot-meta" });
      if (task.due) {
        const dueEl = meta.createSpan({ cls: "ot-due" });
        const today = todayStr();
        if (task.due.date < today && !task.completed_at) {
          dueEl.addClass("ot-due--overdue");
        }
        const icon = dueEl.createSpan({ cls: "ot-due-icon" });
        (0, import_obsidian3.setIcon)(icon, "calendar");
        const label = formatDueLabel(task.due.date);
        dueEl.createSpan({ text: task.due.time ? `${label} ${task.due.time}` : label });
      }
      if (prio < 4) {
        const prioEl = meta.createSpan({ cls: `ot-prio ot-prio--${prio}` });
        const prioIcon = prioEl.createSpan({ cls: "ot-prio-icon" });
        (0, import_obsidian3.setIcon)(prioIcon, "bar-chart-2");
        prioEl.createSpan({ text: `P${prio}` });
      }
      if (task.project_id) {
        const projName = this.engine.getProjectName(task.project_id);
        if (projName) {
          const projEl = meta.createSpan({ cls: "ot-project" });
          const projIcon = projEl.createSpan({ cls: "ot-project-icon" });
          (0, import_obsidian3.setIcon)(projIcon, "folder");
          projEl.createSpan({ text: projName });
        }
      }
      if (hasChildren) {
        const done = children.filter((c) => c.completed_at).length;
        const total = children.length;
        const subEl = meta.createSpan({ cls: "ot-subtask-count" });
        const subIcon = subEl.createSpan({ cls: "ot-subtask-icon" });
        (0, import_obsidian3.setIcon)(subIcon, "git-merge");
        subEl.createSpan({ text: `${done}/${total}` });
      }
      for (const lid of task.labels ?? []) {
        const lname = this.engine.getLabelName(lid);
        if (lname) {
          meta.createSpan({ cls: "ot-label", text: lname });
        }
      }
    }
  }
  /** Context menu: quick date/priority edits, title, subtask, delete. */
  openTaskMenu(evt, task) {
    const menu = new import_obsidian3.Menu();
    menu.addItem(
      (item) => item.setTitle(t("due-today")).setIcon("calendar-check").onClick(async () => {
        await this.updateTaskSafe(task.id, { due: { date: todayStr() } });
      })
    );
    menu.addItem(
      (item) => item.setTitle(t("due-tomorrow")).setIcon("calendar-plus").onClick(async () => {
        await this.updateTaskSafe(task.id, { due: { date: addDays(todayStr(), 1) } });
      })
    );
    menu.addItem(
      (item) => item.setTitle(t("due-next-week")).setIcon("calendar-clock").onClick(async () => {
        await this.updateTaskSafe(task.id, { due: { date: addDays(todayStr(), 7) } });
      })
    );
    if (task.due) {
      menu.addItem(
        (item) => item.setTitle(t("clear-due")).setIcon("calendar-x").onClick(async () => {
          await this.updateTaskSafe(task.id, { due: null });
        })
      );
    }
    menu.addSeparator();
    for (const p of [1, 2, 3, 4]) {
      menu.addItem(
        (item) => item.setTitle(`${t("priority")} P${p}`).onClick(async () => {
          await this.updateTaskSafe(task.id, { priority: p });
        })
      );
    }
    menu.addSeparator();
    const allLabels = [...this.engine.labels.values()].filter((l) => !l.deleted_at);
    if (allLabels.length > 0) {
      const taskLabels = new Set(task.labels ?? []);
      for (const label of allLabels) {
        const has = taskLabels.has(label.id);
        menu.addItem(
          (item) => item.setTitle(`${has ? "\u2713 " : ""}${label.name}`).setIcon(has ? "check" : "tag").onClick(async () => {
            const next = has ? (task.labels ?? []).filter((id) => id !== label.id) : [...task.labels ?? [], label.id];
            await this.updateTaskSafe(task.id, { labels: next });
          })
        );
      }
      menu.addSeparator();
    }
    menu.addItem(
      (item) => item.setTitle(t("edit-title")).setIcon("pencil").onClick(() => {
        this.editTaskTitle(task);
      })
    );
    menu.addItem(
      (item) => item.setTitle(t("add-subtask")).setIcon("git-branch").onClick(() => {
        this.addSubtaskTo(task);
      })
    );
    menu.addItem(
      (item) => item.setTitle(t("delete-task")).setIcon("trash-2").onClick(async () => {
        const confirmMenu = new import_obsidian3.Menu();
        confirmMenu.addItem(
          (cItem) => cItem.setTitle(t("delete-task")).setIcon("trash-2").onClick(async () => {
            try {
              await this.engine.pushDeleteTask(task.id);
              new import_obsidian3.Notice(t("task-deleted"));
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              this.noticeForError(msg, tf("update-failed")(msg));
            }
          })
        );
        confirmMenu.addItem(
          (cItem) => cItem.setTitle(t("cancel")).setIcon("x").onClick(() => {
          })
        );
        confirmMenu.showAtMouseEvent(evt);
      })
    );
    menu.showAtMouseEvent(evt);
  }
  /**
   * Network-level failures (offline, DNS, timeout) get a dedicated,
   * clearer message than the raw browser error string.
   */
  noticeForError(msg, fallback) {
    if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_(REFUSED|TIMED_OUT|RESET)|NetworkError|Failed to fetch|Load failed/i.test(msg)) {
      new import_obsidian3.Notice(t("offline-create"));
    } else {
      new import_obsidian3.Notice(fallback);
    }
  }
  /** PATCH wrapper with error notice. */
  async updateTaskSafe(id, patch) {
    try {
      await this.engine.pushUpdateTask(id, patch);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.noticeForError(msg, tf("update-failed")(msg));
    }
  }
  /** Inline title edit: replaces the row with an input, Enter saves. */
  editTaskTitle(task) {
    const titleEl = this.containerEl.querySelector(
      `[data-task-id="${CSS.escape(task.id)}"] .ot-title`
    );
    if (!titleEl) return;
    const input = this.containerEl.ownerDocument.body.createEl("input", {
      type: "text",
      cls: "ot-title-input"
    });
    input.value = task.title;
    titleEl.replaceWith(input);
    input.focus();
    input.select();
    let settled = false;
    const save = async () => {
      if (settled) return;
      settled = true;
      const raw = input.value.trim();
      if (raw && raw !== task.title) {
        const qa = parseQuickAdd(raw, this.engine);
        const patch = { title: qa.title };
        if (qa.due) patch.due = qa.due;
        if (qa.priority != null) patch.priority = qa.priority;
        if (qa.labels.length > 0) patch.labels = qa.labels;
        if (qa.projectId) patch.project_id = qa.projectId;
        await this.updateTaskSafe(task.id, patch);
        new import_obsidian3.Notice(t("title-saved"));
      } else {
        this.render();
      }
    };
    const cancel = () => {
      settled = true;
      this.render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        input.disabled = true;
        void save();
      } else if (e.key === "Escape") {
        cancel();
      }
    });
    input.addEventListener("blur", () => {
      if (!settled) void save();
    });
  }
  /**
   * Modal asking for a subtask title, creating it under `parent`.
   * Replaces window.prompt, which is broken in Obsidian mobile webviews.
   */
  addSubtaskTo(parent) {
    const doc = this.containerEl.ownerDocument;
    const overlay = doc.body.createDiv({ cls: "ot-modal-overlay" });
    const box = overlay.createDiv({ cls: "ot-modal-box" });
    box.createDiv({ cls: "ot-modal-label", text: t("subtask-of").replace("{title}", parent.title) });
    const input = box.createEl("input", {
      type: "text",
      cls: "ot-modal-input",
      placeholder: t("subtask-placeholder")
    });
    const btns = box.createDiv({ cls: "ot-modal-btns" });
    const cancelBtn = btns.createEl("button", { cls: "mod-muted", text: t("cancel") });
    const okBtn = btns.createEl("button", { cls: "mod-cta", text: t("create") });
    const close = () => overlay.remove();
    const create = async () => {
      const raw = input.value.trim();
      if (!raw) return close();
      const qa = parseQuickAdd(raw, this.engine);
      if (!qa.title) return close();
      okBtn.setAttribute("disabled", "true");
      try {
        await this.engine.pushCreateSubtask(parent.id, qa.title, {
          projectId: qa.projectId ?? parent.project_id,
          // Inherit the parent's due date so the subtask stays visible in
          // date-filtered blocks (e.g. "due = today")
          due: qa.due ?? parent.due
        });
        new import_obsidian3.Notice(tf("task-created")(qa.title));
        close();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.noticeForError(msg, tf("create-failed")(msg));
        okBtn.removeAttribute("disabled");
      }
    };
    okBtn.addEventListener("click", () => void create());
    cancelBtn.addEventListener("click", close);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void create();
      if (e.key === "Escape") close();
    });
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) close();
    });
    input.focus();
  }
  renderNewTaskInput(el) {
    const row = el.createDiv({ cls: "ot-new-task" });
    const plusIcon = row.createSpan({ cls: "ot-new-plus" });
    (0, import_obsidian3.setIcon)(plusIcon, "plus");
    const input = row.createEl("input", {
      type: "text",
      cls: "ot-new-input",
      placeholder: t("add-task")
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && input.value.trim()) {
        input.disabled = true;
        const qa = parseQuickAdd(input.value.trim(), this.engine);
        const filterDefaults = this.filter ? extractDefaults(this.filter, this.engine) : { projectId: null, due: null };
        const merged = {
          projectId: qa.projectId ?? filterDefaults.projectId,
          due: qa.due ?? filterDefaults.due
        };
        this.onCreateTask(qa.title, merged, qa.labels, qa.priority).then((created) => {
          if (created) {
            input.value = "";
          }
          input.disabled = false;
          input.focus();
        }).catch(() => {
          input.disabled = false;
          input.focus();
        });
      }
    });
  }
};

// src/main.ts
var OpenTodoShortcodesPlugin = class extends import_obsidian4.Plugin {
  settings = { ...DEFAULT_SETTINGS };
  api;
  sync;
  started = false;
  async onload() {
    await this.loadSettings();
    setLocale();
    this.api = new OpenTodoAPI(this.settings.serverUrl, this.settings.apiToken);
    this.sync = this.createSyncEngine();
    this.registerMarkdownCodeBlockProcessor("opentodo", (source, el, ctx) => {
      const renderer = new ShortcodeRenderer(
        el,
        source,
        this.sync,
        this.serverBaseUrl(),
        (title, defaults, labels, priority) => this.createTask(title, { ...defaults, sourcePath: ctx.sourcePath }, labels, priority),
        ctx.sourcePath,
        this.app.vault.getName()
      );
      ctx.addChild(renderer);
    });
    this.addSettingTab(new OpenTodoSettingsTab(this.app, this));
    this.addCommand({
      id: "refresh",
      name: t("command.refresh"),
      callback: async () => {
        if (!this.api.configured) {
          new import_obsidian4.Notice(t("command.not-configured"));
          return;
        }
        try {
          await this.sync.refresh();
        } catch {
        }
      }
    });
    this.addCommand({
      id: "insert-block",
      name: t("command.insert-block"),
      editorCheckCallback: (checking, editor) => {
        if (checking) return true;
        const snippet = "```opentodo\ndue = today\n```\n";
        editor.replaceSelection(snippet);
      }
    });
    if (this.api.configured) {
      void this.startSync();
      this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
        if (!this.started && this.api.configured && this.sync.loadErrorFromStartup) {
          void this.startSync();
        } else if (!this.started && this.sync.loaded && !this.sync.loadError) {
          this.started = true;
        }
      }));
    }
  }
  onunload() {
    this.sync.stop();
    this.started = false;
  }
  async startSync() {
    if (this.started) return;
    this.started = true;
    try {
      await this.sync.start();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      new import_obsidian4.Notice(tf("sync-failed")(msg));
      this.started = false;
    }
    if (this.sync.loadError) {
      this.started = false;
    }
  }
  /**
   * Builds a SyncEngine wired to the persisted cursor/generation/deviceId
   * and persisting sync-state changes back to settings (debounced).
   */
  createSyncEngine() {
    const engine = new SyncEngine(this.api, {
      pollIntervalConnected: this.settings.pollIntervalConnected,
      pollIntervalDisconnected: this.settings.pollIntervalDisconnected,
      initialCursor: this.settings.syncCursor,
      initialGeneration: this.settings.syncGeneration,
      deviceId: this.settings.deviceId,
      initialCache: this.settings.cache ?? null,
      onSyncStateChange: (state) => {
        this.settings.syncCursor = state.cursor;
        this.settings.syncGeneration = state.generation;
        this.settings.deviceId = engine.persistentDeviceId;
        this.saveSettingsDebounced();
      },
      onCacheChange: () => {
        if (!this.cacheSaveTimer) this.cacheSaveTimer = window.setTimeout(() => {
          this.cacheSaveTimer = null;
          const snap = engine.snapshot();
          const hasData = snap.tasks.length > 0 || snap.projects.length > 0;
          const hadData = (this.settings.cache?.tasks.length ?? 0) > 0 || (this.settings.cache?.projects.length ?? 0) > 0;
          if (!hasData && hadData) return;
          this.settings.cache = snap;
          this.saveSettingsDebounced();
        }, 2e3);
      }
    });
    return engine;
  }
  async restartSync() {
    this.sync.stop();
    this.started = false;
    this.api.updateCredentials(this.settings.serverUrl, this.settings.apiToken);
    this.sync = this.createSyncEngine();
    if (this.api.configured) {
      await this.startSync();
    }
  }
  async disconnect() {
    this.sync.stop();
    this.started = false;
    this.settings.serverUrl = "";
    this.settings.apiToken = "";
    this.settings.connectedUser = null;
    this.settings.connectedVersion = null;
    this.settings.syncCursor = 0;
    this.settings.syncGeneration = null;
    this.settings.deviceId = null;
    this.settings.cache = null;
    await this.saveSettings();
    this.api.updateCredentials("", "");
  }
  serverBaseUrl() {
    let url = this.settings.serverUrl.trim();
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      url = "https://" + url;
    }
    return url.replace(/\/+$/, "");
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
      new import_obsidian4.Notice(tf("task-created")(task.title));
      return task;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_(REFUSED|TIMED_OUT|RESET)|NetworkError|Failed to fetch|Load failed/i.test(msg)) {
        new import_obsidian4.Notice(t("offline-create"));
      } else {
        new import_obsidian4.Notice(tf("create-failed")(msg));
      }
      return null;
    }
  }
  async loadSettings() {
    const saved = await this.loadData();
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
  }
  /**
   * Debounced save for text inputs: onChange fires on every keystroke, and
   * writing data.json to disk per character is wasteful. Coalesces bursts
   * of edits into a single write. The timer is flushed by saveSettings()
   * (used by all non-debounced paths: connect, disconnect…).
   */
  settingsSaveTimer = null;
  /** Debounced cache-snapshot timer (see createSyncEngine's onCacheChange). */
  cacheSaveTimer = null;
  saveSettingsDebounced() {
    if (this.settingsSaveTimer) window.clearTimeout(this.settingsSaveTimer);
    this.settingsSaveTimer = window.setTimeout(() => {
      this.settingsSaveTimer = null;
      void this.saveSettings();
    }, 400);
  }
  async saveSettings() {
    if (this.cacheSaveTimer) {
      window.clearTimeout(this.cacheSaveTimer);
      this.cacheSaveTimer = null;
      const snap = this.sync?.snapshot?.();
      if (snap && this.api.configured) {
        const hasData = snap.tasks.length > 0 || snap.projects.length > 0;
        const hadData = (this.settings.cache?.tasks.length ?? 0) > 0 || (this.settings.cache?.projects.length ?? 0) > 0;
        if (hasData || !hadData) this.settings.cache = snap;
      }
    }
    await this.saveData(this.settings);
  }
};
var OpenTodoSettingsTab = class extends import_obsidian4.PluginSettingTab {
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
   * wait until after that pass — hence the deferred timeout. Any previous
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
    this.plugin.settings[key] = value;
    this.plugin.saveSettingsDebounced();
  }
  /** Test the credentials and start syncing (Connect button). */
  async connect() {
    this.plugin.api.updateCredentials(
      this.plugin.settings.serverUrl,
      this.plugin.settings.apiToken
    );
    try {
      const [health, me] = await Promise.all([
        this.plugin.api.healthz(),
        this.plugin.api.me()
      ]);
      const meUser = me.user;
      const userName = meUser?.name ?? meUser?.email ?? "?";
      this.plugin.settings.connectedUser = userName;
      const rawVersion = String(health.version);
      this.plugin.settings.connectedVersion = rawVersion.startsWith("v") ? rawVersion : `v${rawVersion}`;
      await this.plugin.saveSettings();
      new import_obsidian4.Notice(tf("connected")(health.version));
      await this.plugin.restartSync();
      this.update();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      new import_obsidian4.Notice(tf("connect-failed")(msg));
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
    line1.appendChild(link("https://github.com/gestaltfabrik/obsidian-opentodo-shortcodes", "OpenTodo Shortcodes"));
    line1.appendText(tf("credits.made-by")());
    line1.appendChild(link("https://github.com/gestaltfabrik", "Andrei Bocan"));
    const line2 = info.createDiv({ cls: "opentodo-credits-line" });
    const bug = tf("credits.report-bug")();
    line2.appendText(bug.before);
    line2.appendChild(link("https://github.com/gestaltfabrik/obsidian-opentodo-shortcodes/issues", bug.linkText));
    line2.appendText(bug.after);
    const feat = tf("credits.request-feature")();
    line2.appendText(feat.before);
    line2.appendChild(link("mailto:code@bocan.work", feat.linkText, false));
    line2.appendText(feat.after);
    const coffee = info.createDiv({ cls: "opentodo-credits-coffee" });
    const coffeeLink = link("https://buymeacoffee.com/gstltfbrk", "");
    coffeeLink.createEl("img", {
      attr: {
        src: "https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=flat&logo=buy-me-a-coffee&logoColor=black",
        alt: "Buy Me A Coffee"
      }
    });
    coffee.appendChild(coffeeLink);
  }
};
