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
var import_obsidian3 = require("obsidian");

// src/types.ts
var DEFAULT_SETTINGS = {
  serverUrl: "",
  apiToken: "",
  pollIntervalConnected: 3e5,
  pollIntervalDisconnected: 3e4,
  defaultProjectId: null,
  connectedUser: null,
  connectedVersion: null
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
      const msg = resp.json?.error?.message ?? resp.text ?? `HTTP ${resp.status}`;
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
  constructor(api, opts) {
    this.api = api;
    this.deviceId = `obsidian-shortcodes:${crypto.randomUUID()}`;
    this.pollIntervalConnected = opts.pollIntervalConnected;
    this.pollIntervalDisconnected = opts.pollIntervalDisconnected;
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
  async initialLoad() {
    const [tasks, projects, labels, sections] = await Promise.all([
      this.api.getTasks(),
      this.api.getProjects(),
      this.api.getLabels(),
      this.api.getSections()
    ]);
    this.tasks.clear();
    for (const t of tasks) this.tasks.set(t.id, t);
    this.projects.clear();
    for (const p of projects) this.projects.set(p.id, p);
    this.labels.clear();
    for (const l of labels) this.labels.set(l.id, l);
    this.sections.clear();
    for (const s of sections) this.sections.set(s.id, s);
    try {
      const resp = await this.api.sync({
        device: this.deviceId,
        cursor: 0,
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
    } catch {
    }
    this.loaded = true;
    this.notifyListeners();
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
        this.notifyListeners();
      } else {
        this.cursor = resp.cursor;
      }
    } catch {
    }
  }
  connectSSE() {
    if (!this.api.configured) return;
    this.sseAbort?.abort();
    const abort = new AbortController();
    this.sseAbort = abort;
    const url = this.api.sseUrl(this.deviceId);
    this.startSSE(url, abort.signal);
  }
  async startSSE(url, signal) {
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
        this.scheduleSSERetry(signal);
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
  scheduleSSERetry(signal) {
    const jitter = Math.random() * this.retryDelay * 0.5;
    const delay = this.retryDelay + jitter;
    this.retryDelay = Math.min(this.retryDelay * 2, this.maxRetryDelay);
    setTimeout(() => {
      if (!signal.aborted) {
        this.startSSE(this.api.sseUrl(this.deviceId), signal);
      }
    }, delay);
  }
  schedulePoll() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    const interval = this.sseConnected ? this.pollIntervalConnected : this.pollIntervalDisconnected;
    this.pollTimer = setTimeout(async () => {
      await this.doSyncExchange();
      this.schedulePoll();
    }, interval);
  }
  // --- Write operations ---
  async pushCreateTask(task) {
    const created = await this.api.createTask(task);
    this.tasks.set(created.id, created);
    this.notifyListeners();
    return created;
  }
  async pushCompleteTask(id) {
    const task = this.tasks.get(id);
    if (!task) return;
    const now = Date.now();
    await this.api.updateTask(id, { completed_at: now });
    task.completed_at = now;
    this.notifyListeners();
  }
  async pushReopenTask(id) {
    const task = this.tasks.get(id);
    if (!task) return;
    await this.api.updateTask(id, { completed_at: null });
    task.completed_at = null;
    this.notifyListeners();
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
var import_obsidian2 = require("obsidian");

// src/filter/parser.ts
var KEYWORDS = /* @__PURE__ */ new Set([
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
  "open"
]);
var COMPARE_FIELDS = /* @__PURE__ */ new Set(["due", "created", "deadline", "start", "completed"]);
var WEEKDAYS = /* @__PURE__ */ new Set([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday"
]);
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
      throw new ParseError("Expected a name", this.pos + 1);
    }
    return this.input.substring(start, this.pos);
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
    throw new ParseError("Unterminated quoted name", this.pos + 1);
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
    throw new ParseError(`Unexpected text at position ${stream.pos + 1}`, stream.pos + 1);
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
      throw new ParseError("Expected closing parenthesis", s.pos + 1);
    }
    return node;
  }
  return parseAtom(s);
}
function parseAtom(s) {
  s.skipWhitespace();
  for (const kw of KEYWORDS) {
    if (kw.includes(" ") && s.matchWord(kw)) {
      if (kw.startsWith("no ")) {
        return { type: "noField", field: kw.substring(3) };
      }
      return { type: "keyword", name: kw };
    }
  }
  for (const kw of KEYWORDS) {
    if (!kw.includes(" ") && s.matchWord(kw)) {
      return { type: "keyword", name: kw };
    }
  }
  if (s.matchWord("search:")) {
    const text = s.readName();
    return { type: "search", field: "both", text };
  }
  if (s.matchWord("notes:")) {
    const text = s.readName();
    return { type: "search", field: "notes", text };
  }
  if (s.matchWord("energy:")) {
    const val = s.readName().toLowerCase();
    if (val === "deep" || val === "medium" || val === "low") {
      return { type: "energy", value: val };
    }
    throw new ParseError(`Invalid energy value: ${val}`, s.pos + 1);
  }
  if (s.matchWord("section:")) {
    const name = s.readName();
    return { type: "section", name };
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
  throw new ParseError(`Unknown term at position ${s.pos + 1}`, s.pos + 1);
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
  if (s.matchWord("today")) return { kind: "relative", name: "today" };
  if (s.matchWord("tomorrow")) return { kind: "relative", name: "tomorrow" };
  if (s.matchWord("yesterday")) return { kind: "relative", name: "yesterday" };
  for (const prefix of ["this", "last", "next"]) {
    if (s.matchWord(prefix)) {
      s.skipWhitespace();
      for (const unit of ["week", "month", "quarter"]) {
        if (s.matchWord(unit)) {
          return { kind: "period", name: `${prefix} ${unit}` };
        }
      }
      throw new ParseError(`Expected week, month, or quarter after "${prefix}"`, s.pos + 1);
    }
  }
  const savedPos = s.pos;
  const numStr = readNumber(s);
  if (numStr !== null) {
    s.skipWhitespace();
    if (s.matchWord("days")) {
      s.skipWhitespace();
      if (s.matchWord("ago")) {
        return { kind: "offset", days: parseInt(numStr), direction: "past" };
      }
      return { kind: "offset", days: parseInt(numStr), direction: "future" };
    }
    s.pos = savedPos;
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
      return { kind: "relative", name: day };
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
  throw new ParseError(`Expected a date value at position ${s.pos + 1}`, s.pos + 1);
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
function evaluateFilter(filter, tasks, engine) {
  const includeCompleted = filterMentionsCompleted(filter);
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
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function todayStr() {
  return msToDate(Date.now());
}
function addDays(dateStr, n) {
  const d = /* @__PURE__ */ new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + n);
  return msToDate(d.getTime());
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
        out.due = { date: todayStr2() };
      } else if (node.name === "tomorrow" && !out.due) {
        out.due = { date: addDays2(todayStr2(), 1) };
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
      const today = todayStr2();
      if (value.name === "today") return { date: today };
      if (value.name === "tomorrow") return { date: addDays2(today, 1) };
      if (value.name === "yesterday") return { date: addDays2(today, -1) };
      const dayIdx = weekdayIndex2(value.name);
      if (dayIdx >= 0) {
        const now = /* @__PURE__ */ new Date();
        const cur = now.getDay() === 0 ? 7 : now.getDay();
        const tgt = dayIdx === 0 ? 7 : dayIdx;
        let diff = tgt - cur;
        if (diff < 0) diff += 7;
        return { date: addDays2(today, diff) };
      }
      return null;
    }
    case "absolute":
      return { date: value.date };
    case "offset": {
      const days = value.direction === "past" ? -value.days : value.days;
      return { date: addDays2(todayStr2(), days) };
    }
    default:
      return null;
  }
}
function todayStr2() {
  const d = /* @__PURE__ */ new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addDays2(dateStr, n) {
  const d = /* @__PURE__ */ new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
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
var DATE_KEYWORDS = {
  "aujourd'hui": (d) => fmt(d),
  "today": (d) => fmt(d),
  "demain": (d) => fmt(addD(d, 1)),
  "tomorrow": (d) => fmt(addD(d, 1)),
  "apr\xE8s-demain": (d) => fmt(addD(d, 2)),
  "lundi": (d) => fmt(nextWeekday(d, 1)),
  "mardi": (d) => fmt(nextWeekday(d, 2)),
  "mercredi": (d) => fmt(nextWeekday(d, 3)),
  "jeudi": (d) => fmt(nextWeekday(d, 4)),
  "vendredi": (d) => fmt(nextWeekday(d, 5)),
  "samedi": (d) => fmt(nextWeekday(d, 6)),
  "dimanche": (d) => fmt(nextWeekday(d, 0)),
  "monday": (d) => fmt(nextWeekday(d, 1)),
  "tuesday": (d) => fmt(nextWeekday(d, 2)),
  "wednesday": (d) => fmt(nextWeekday(d, 3)),
  "thursday": (d) => fmt(nextWeekday(d, 4)),
  "friday": (d) => fmt(nextWeekday(d, 5)),
  "saturday": (d) => fmt(nextWeekday(d, 6)),
  "sunday": (d) => fmt(nextWeekday(d, 0))
};
function parseQuickAdd(input, engine) {
  const result = {
    title: "",
    projectId: null,
    labels: [],
    priority: null,
    due: null
  };
  const parts = [];
  const tokens = tokenize(input);
  const today = /* @__PURE__ */ new Date();
  for (const token of tokens) {
    if (token.startsWith("#")) {
      const name = token.slice(1);
      if (name) {
        const proj = engine.findProjectByName(name);
        if (proj) {
          result.projectId = proj.id;
          continue;
        }
      }
    }
    if (token.startsWith("@")) {
      const name = token.slice(1);
      if (name) {
        const label = engine.findLabelByName(name);
        if (label) {
          result.labels.push(label.id);
          continue;
        }
      }
    }
    if (/^p[1-3]$/i.test(token)) {
      result.priority = parseInt(token[1]);
      continue;
    }
    const dmyMatch = token.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (dmyMatch) {
      result.due = { date: `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}` };
      continue;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(token)) {
      result.due = { date: token };
      continue;
    }
    const lower = token.toLowerCase();
    if (lower in DATE_KEYWORDS) {
      result.due = { date: DATE_KEYWORDS[lower](today) };
      continue;
    }
    parts.push(token);
  }
  result.title = parts.join(" ").trim();
  return result;
}
function tokenize(input) {
  const tokens = [];
  let i = 0;
  while (i < input.length) {
    while (i < input.length && input[i] === " ") i++;
    if (i >= input.length) break;
    if ((input[i] === "#" || input[i] === "@") && i + 1 < input.length && input[i + 1] === '"') {
      const prefix = input[i];
      i += 2;
      let name = "";
      while (i < input.length && input[i] !== '"') {
        name += input[i];
        i++;
      }
      if (i < input.length) i++;
      tokens.push(prefix + name);
    } else if (input[i] === '"') {
      i++;
      let word = "";
      while (i < input.length && input[i] !== '"') {
        word += input[i];
        i++;
      }
      if (i < input.length) i++;
      tokens.push(word);
    } else {
      let word = "";
      while (i < input.length && input[i] !== " ") {
        word += input[i];
        i++;
      }
      tokens.push(word);
    }
  }
  return tokens;
}
function fmt(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addD(d, n) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}
function nextWeekday(from, day) {
  const current = from.getDay();
  let diff = day - current;
  if (diff <= 0) diff += 7;
  return addD(from, diff);
}

// src/renderer.ts
function parseBlockOptions(source) {
  const lines = source.split("\n");
  let sortMode = null;
  let limit = null;
  let more = null;
  let subtasks = false;
  let sections = false;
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
    const sortMatch = line.trim().match(/^sort:\s*(.+)$/i);
    if (sortMatch) {
      const val = sortMatch[1].trim().toLowerCase();
      if (val === "priority" || val === "due" || val === "created" || val === "title") {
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
  return { filterSource: filterLines.join("\n").trim(), sortMode, limit, more, subtasks, sections };
}
var PRIORITY_COLORS = {
  1: "#ef4444",
  // red
  2: "#f97316",
  // orange
  3: "#3b82f6",
  // blue
  4: "#6b7280"
  // gray (default)
};
function formatDueLabel(dateStr) {
  const today = /* @__PURE__ */ new Date();
  const todayStr3 = today.toISOString().slice(0, 10);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = tomorrow.toISOString().slice(0, 10);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = yesterday.toISOString().slice(0, 10);
  const lang = navigator.language ?? "fr-FR";
  if (dateStr === todayStr3) {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(0, "day");
  }
  if (dateStr === tomorrowStr) {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(1, "day");
  }
  if (dateStr === yesterdayStr) {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-1, "day");
  }
  const d = /* @__PURE__ */ new Date(dateStr + "T00:00:00");
  const diffDays = Math.round((d.getTime() - today.getTime()) / 864e5);
  if (diffDays > 0 && diffDays <= 6) {
    return d.toLocaleDateString(lang, { weekday: "long" });
  }
  return d.toLocaleDateString(lang, { day: "numeric", month: "short" });
}
var ShortcodeRenderer = class extends import_obsidian2.MarkdownRenderChild {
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
      this.limit = opts.limit;
      this.more = opts.more;
      this.showSubtasks = opts.subtasks;
      this.showSections = opts.sections;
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
  limit = null;
  more = null;
  showSubtasks = false;
  showSections = false;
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
      el.createDiv({ cls: "opentodo-error", text: `Erreur de rendu : ${msg}` });
    }
  }
  renderInner(el) {
    if (this.parseError) {
      el.createDiv({ cls: "opentodo-error", text: `Erreur de filtre : ${this.parseError}` });
      return;
    }
    if (!this.filter) return;
    if (!this.engine.loaded) {
      el.createDiv({ cls: "opentodo-loading", text: "Chargement\u2026" });
      return;
    }
    const allTasks = Array.from(this.engine.tasks.values());
    let matched = evaluateFilter(this.filter, allTasks, this.engine);
    matched = matched.filter((t) => !t.parent_id);
    if (this.showSubtasks) {
      const matchedIds = new Set(matched.map((t) => t.id));
      const subtasks = allTasks.filter(
        (t) => t.parent_id && matchedIds.has(t.parent_id) && !t.deleted_at
      );
      matched = [...matched, ...subtasks];
    }
    matched.sort((a, b) => {
      if (a.completed_at && !b.completed_at) return 1;
      if (!a.completed_at && b.completed_at) return -1;
      switch (this.sortMode) {
        case "due":
          if (a.due && b.due) return a.due.date.localeCompare(b.due.date);
          if (a.due && !b.due) return -1;
          if (!a.due && b.due) return 1;
          return 0;
        case "created":
          return a.created_at - b.created_at;
        case "title":
          return a.title.localeCompare(b.title, "fr");
        case "priority":
        default:
          if ((a.priority ?? 4) !== (b.priority ?? 4)) return (a.priority ?? 4) - (b.priority ?? 4);
          if (a.due && b.due) return a.due.date.localeCompare(b.due.date);
          if (a.due && !b.due) return -1;
          if (!a.due && b.due) return 1;
          return 0;
      }
    });
    const header = el.createDiv({ cls: "ot-header" });
    const openCount = matched.filter((t) => !t.completed_at).length;
    const doneCount = matched.filter((t) => t.completed_at).length;
    const countEl = header.createSpan({ cls: "ot-count" });
    let countText = `${openCount} t\xE2che${openCount !== 1 ? "s" : ""}`;
    if (doneCount > 0) countText += ` \xB7 ${doneCount} termin\xE9e${doneCount !== 1 ? "s" : ""}`;
    countEl.setText(countText);
    const sep = header.createSpan({ cls: "ot-header-sep", text: "\xB7" });
    const refreshBtn = header.createEl("button", { cls: "ot-refresh-btn" });
    (0, import_obsidian2.setIcon)(refreshBtn, "refresh-cw");
    refreshBtn.setAttribute("aria-label", "Rafra\xEEchir");
    refreshBtn.addEventListener("click", () => this.render());
    this.renderNewTaskInput(el);
    if (matched.length === 0) {
      el.createDiv({ cls: "ot-empty", text: "Aucune t\xE2che ne correspond \xE0 ce filtre." });
    } else if (this.showSections) {
      this.renderWithSections(el, matched);
    } else {
      this.renderTaskList(el, matched);
    }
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
        text: `Voir plus (${remaining})`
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
        text: `Voir plus (${remaining})`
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
      const parentIds = new Set(displayTasks.filter((t) => !t.parent_id).map((t) => t.id));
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
    if (depth > 0) {
      row.addClass("ot-task--subtask");
    }
    if (children && children.length > 0) {
      row.addClass("ot-task--has-subtasks");
    }
    if (task.completed_at) row.addClass("ot-task--done");
    const prio = task.priority ?? 4;
    const color = PRIORITY_COLORS[prio] ?? PRIORITY_COLORS[4];
    const checkWrap = row.createDiv({ cls: "ot-check-wrap" });
    const checkBtn = checkWrap.createEl("button", { cls: "ot-check" });
    checkBtn.style.setProperty("--ot-prio-color", color);
    if (task.completed_at) {
      checkBtn.addClass("ot-check--done");
      (0, import_obsidian2.setIcon)(checkBtn, "check");
    }
    checkBtn.addEventListener("click", async () => {
      checkBtn.setAttribute("disabled", "true");
      try {
        if (task.completed_at) {
          await this.engine.pushReopenTask(task.id);
        } else {
          await this.engine.pushCompleteTask(task.id);
        }
      } catch {
      }
    });
    const body = row.createDiv({ cls: "ot-task-body" });
    const titleEl = body.createEl("a", {
      cls: "ot-title",
      text: task.title,
      href: `${this.serverUrl}/?task=${encodeURIComponent(task.id)}`
    });
    titleEl.setAttribute("target", "_blank");
    titleEl.setAttribute("rel", "noopener");
    const hasChildren = children && children.length > 0;
    const hasMeta = task.due || prio < 4 || task.project_id || (task.labels ?? []).length > 0 || hasChildren;
    if (hasMeta) {
      const meta = body.createDiv({ cls: "ot-meta" });
      if (task.due) {
        const dueEl = meta.createSpan({ cls: "ot-due" });
        const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
        if (task.due.date < today && !task.completed_at) {
          dueEl.addClass("ot-due--overdue");
        } else if (task.due.date === today) {
          dueEl.addClass("ot-due--today");
        }
        const icon = dueEl.createSpan({ cls: "ot-due-icon" });
        (0, import_obsidian2.setIcon)(icon, "calendar");
        const label = formatDueLabel(task.due.date);
        dueEl.createSpan({ text: task.due.time ? `${label} ${task.due.time}` : label });
      }
      if (prio < 4) {
        const prioEl = meta.createSpan({ cls: `ot-prio ot-prio--${prio}` });
        const prioIcon = prioEl.createSpan({ cls: "ot-prio-icon" });
        (0, import_obsidian2.setIcon)(prioIcon, "bar-chart-2");
        prioEl.createSpan({ text: `P${prio}` });
      }
      if (task.project_id) {
        const projName = this.engine.getProjectName(task.project_id);
        if (projName) {
          const projEl = meta.createSpan({ cls: "ot-project" });
          const projIcon = projEl.createSpan({ cls: "ot-project-icon" });
          (0, import_obsidian2.setIcon)(projIcon, "folder");
          projEl.createSpan({ text: projName });
        }
      }
      if (hasChildren) {
        const done = children.filter((c) => c.completed_at).length;
        const total = children.length;
        const subEl = meta.createSpan({ cls: "ot-subtask-count" });
        const subIcon = subEl.createSpan({ cls: "ot-subtask-icon" });
        (0, import_obsidian2.setIcon)(subIcon, "git-merge");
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
  renderNewTaskInput(el) {
    const row = el.createDiv({ cls: "ot-new-task" });
    const plusIcon = row.createSpan({ cls: "ot-new-plus" });
    (0, import_obsidian2.setIcon)(plusIcon, "plus");
    const input = row.createEl("input", {
      type: "text",
      cls: "ot-new-input",
      placeholder: "Ajouter une t\xE2che\u2026"
    });
    input.addEventListener("keydown", async (e) => {
      if (e.key === "Enter" && input.value.trim()) {
        input.disabled = true;
        const qa = parseQuickAdd(input.value.trim(), this.engine);
        const filterDefaults = this.filter ? extractDefaults(this.filter, this.engine) : { projectId: null, due: null };
        const merged = {
          projectId: qa.projectId ?? filterDefaults.projectId,
          due: qa.due ?? filterDefaults.due
        };
        const created = await this.onCreateTask(
          qa.title,
          merged,
          qa.labels,
          qa.priority
        );
        if (created) {
          input.value = "";
        }
        input.disabled = false;
        input.focus();
      }
    });
  }
};

// src/main.ts
var OpenTodoShortcodesPlugin = class extends import_obsidian3.Plugin {
  settings = { ...DEFAULT_SETTINGS };
  api;
  sync;
  started = false;
  async onload() {
    await this.loadSettings();
    this.api = new OpenTodoAPI(this.settings.serverUrl, this.settings.apiToken);
    this.sync = new SyncEngine(this.api, {
      pollIntervalConnected: this.settings.pollIntervalConnected,
      pollIntervalDisconnected: this.settings.pollIntervalDisconnected
    });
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
    if (this.api.configured) {
      this.startSync();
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
      new import_obsidian3.Notice(`OpenTodo Shortcodes : \xE9chec de connexion \u2014 ${msg}`);
      this.started = false;
    }
  }
  async restartSync() {
    this.sync.stop();
    this.started = false;
    this.api.updateCredentials(this.settings.serverUrl, this.settings.apiToken);
    this.sync = new SyncEngine(this.api, {
      pollIntervalConnected: this.settings.pollIntervalConnected,
      pollIntervalDisconnected: this.settings.pollIntervalDisconnected
    });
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
      new import_obsidian3.Notice(`T\xE2che cr\xE9\xE9e : ${task.title}`);
      return task;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      new import_obsidian3.Notice(`\xC9chec de cr\xE9ation : ${msg}`);
      return null;
    }
  }
  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }
  async saveSettings() {
    await this.saveData(this.settings);
  }
};
var OpenTodoSettingsTab = class extends import_obsidian3.PluginSettingTab {
  plugin;
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    const isConnected = this.plugin.api.configured && this.plugin.settings.connectedUser;
    if (isConnected) {
      this.displayConnectedState(containerEl);
    } else {
      this.displayLoginForm(containerEl);
    }
  }
  displayConnectedState(containerEl) {
    const serverUrl = this.plugin.serverBaseUrl();
    const user = this.plugin.settings.connectedUser ?? "";
    const version = this.plugin.settings.connectedVersion ?? "";
    const statusSetting = new import_obsidian3.Setting(containerEl).setName("Connect\xE9").setDesc(
      `Connect\xE9 \xE0 ${serverUrl} en tant que ${user} \xB7 OpenTodo ${version}`
    );
    statusSetting.descEl.addClass("opentodo-connected-status");
    new import_obsidian3.Setting(containerEl).setName("D\xE9connexion").setDesc("Le jeton, les projets et \xE9tiquettes en cache seront supprim\xE9s de cet appareil.").addButton(
      (btn) => btn.setButtonText("D\xE9connecter").setWarning().onClick(async () => {
        await this.plugin.disconnect();
        this.display();
      })
    );
    new import_obsidian3.Setting(containerEl).setName("Projet par d\xE9faut").setDesc("Projet pour les t\xE2ches cr\xE9\xE9es sans filtre de projet (vide = Inbox)").addText(
      (text) => text.setPlaceholder("Inbox").setValue(this.plugin.settings.defaultProjectId ?? "").onChange(async (value) => {
        this.plugin.settings.defaultProjectId = value || null;
        await this.plugin.saveSettings();
      })
    );
  }
  displayLoginForm(containerEl) {
    new import_obsidian3.Setting(containerEl).setName("Adresse du serveur").setDesc("Votre serveur OpenTodo (ex. todo.example.com)").addText(
      (text) => text.setPlaceholder("todo.example.com").setValue(this.plugin.settings.serverUrl).onChange(async (value) => {
        this.plugin.settings.serverUrl = value;
        await this.plugin.saveSettings();
      })
    );
    new import_obsidian3.Setting(containerEl).setName("Jeton API").setDesc("Jeton d'acc\xE8s complet depuis R\xE9glages \u2192 Int\xE9grations \u2192 Jetons API").addText((text) => {
      text.setPlaceholder("ot_\u2026").setValue(this.plugin.settings.apiToken).onChange(async (value) => {
        this.plugin.settings.apiToken = value;
        await this.plugin.saveSettings();
      });
      text.inputEl.type = "password";
    });
    new import_obsidian3.Setting(containerEl).setName("Connexion").setDesc("Tester la connexion et lancer la synchronisation").addButton(
      (btn) => btn.setButtonText("Connecter").onClick(async () => {
        this.plugin.api.updateCredentials(
          this.plugin.settings.serverUrl,
          this.plugin.settings.apiToken
        );
        try {
          const [health, me] = await Promise.all([
            this.plugin.api.healthz(),
            this.plugin.api.me()
          ]);
          const userName = me.user?.name ?? me.user?.email ?? "Inconnu";
          this.plugin.settings.connectedUser = userName;
          this.plugin.settings.connectedVersion = `v${health.version}`;
          await this.plugin.saveSettings();
          new import_obsidian3.Notice(`Connect\xE9 \xE0 OpenTodo ${health.version}`);
          await this.plugin.restartSync();
          this.display();
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          new import_obsidian3.Notice(`\xC9chec de connexion : ${msg}`);
        }
      })
    );
  }
};
