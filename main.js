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
var PRIORITY_CSS_VARS = {
  1: "var(--ot-p1)",
  2: "var(--ot-p2)",
  3: "var(--ot-p3)",
  4: "var(--ot-p4)"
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
    const color = PRIORITY_CSS_VARS[prio] ?? PRIORITY_CSS_VARS[4];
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL21haW4udHMiLCAic3JjL3R5cGVzLnRzIiwgInNyYy9hcGkudHMiLCAic3JjL3N5bmMudHMiLCAic3JjL3JlbmRlcmVyLnRzIiwgInNyYy9maWx0ZXIvcGFyc2VyLnRzIiwgInNyYy9maWx0ZXIvZXZhbHVhdG9yLnRzIiwgInNyYy9maWx0ZXIvZGVmYXVsdHMudHMiLCAic3JjL3F1aWNrYWRkLnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJpbXBvcnQgeyBQbHVnaW4sIFBsdWdpblNldHRpbmdUYWIsIFNldHRpbmcsIE5vdGljZSwgQXBwIH0gZnJvbSBcIm9ic2lkaWFuXCI7XG5pbXBvcnQgdHlwZSB7IFBsdWdpblNldHRpbmdzLCBUYXNrLCBEdWVEYXRlIH0gZnJvbSBcIi4vdHlwZXNcIjtcbmltcG9ydCB7IERFRkFVTFRfU0VUVElOR1MgfSBmcm9tIFwiLi90eXBlc1wiO1xuaW1wb3J0IHsgT3BlblRvZG9BUEkgfSBmcm9tIFwiLi9hcGlcIjtcbmltcG9ydCB7IFN5bmNFbmdpbmUgfSBmcm9tIFwiLi9zeW5jXCI7XG5pbXBvcnQgeyBTaG9ydGNvZGVSZW5kZXJlciB9IGZyb20gXCIuL3JlbmRlcmVyXCI7XG5pbXBvcnQgeyBleHRyYWN0RGVmYXVsdHMgfSBmcm9tIFwiLi9maWx0ZXIvZGVmYXVsdHNcIjtcblxuZXhwb3J0IGRlZmF1bHQgY2xhc3MgT3BlblRvZG9TaG9ydGNvZGVzUGx1Z2luIGV4dGVuZHMgUGx1Z2luIHtcbiAgc2V0dGluZ3M6IFBsdWdpblNldHRpbmdzID0geyAuLi5ERUZBVUxUX1NFVFRJTkdTIH07XG4gIGFwaSE6IE9wZW5Ub2RvQVBJO1xuICBzeW5jITogU3luY0VuZ2luZTtcbiAgcHJpdmF0ZSBzdGFydGVkID0gZmFsc2U7XG5cbiAgYXN5bmMgb25sb2FkKCkge1xuICAgIGF3YWl0IHRoaXMubG9hZFNldHRpbmdzKCk7XG5cbiAgICB0aGlzLmFwaSA9IG5ldyBPcGVuVG9kb0FQSSh0aGlzLnNldHRpbmdzLnNlcnZlclVybCwgdGhpcy5zZXR0aW5ncy5hcGlUb2tlbik7XG4gICAgdGhpcy5zeW5jID0gbmV3IFN5bmNFbmdpbmUodGhpcy5hcGksIHtcbiAgICAgIHBvbGxJbnRlcnZhbENvbm5lY3RlZDogdGhpcy5zZXR0aW5ncy5wb2xsSW50ZXJ2YWxDb25uZWN0ZWQsXG4gICAgICBwb2xsSW50ZXJ2YWxEaXNjb25uZWN0ZWQ6IHRoaXMuc2V0dGluZ3MucG9sbEludGVydmFsRGlzY29ubmVjdGVkLFxuICAgIH0pO1xuXG4gICAgdGhpcy5yZWdpc3Rlck1hcmtkb3duQ29kZUJsb2NrUHJvY2Vzc29yKFwib3BlbnRvZG9cIiwgKHNvdXJjZSwgZWwsIGN0eCkgPT4ge1xuICAgICAgY29uc3QgcmVuZGVyZXIgPSBuZXcgU2hvcnRjb2RlUmVuZGVyZXIoXG4gICAgICAgIGVsLFxuICAgICAgICBzb3VyY2UsXG4gICAgICAgIHRoaXMuc3luYyxcbiAgICAgICAgdGhpcy5zZXJ2ZXJCYXNlVXJsKCksXG4gICAgICAgICh0aXRsZSwgZGVmYXVsdHMsIGxhYmVscywgcHJpb3JpdHkpID0+IHRoaXMuY3JlYXRlVGFzayh0aXRsZSwgeyAuLi5kZWZhdWx0cywgc291cmNlUGF0aDogY3R4LnNvdXJjZVBhdGggfSwgbGFiZWxzLCBwcmlvcml0eSksXG4gICAgICAgIGN0eC5zb3VyY2VQYXRoLFxuICAgICAgICB0aGlzLmFwcC52YXVsdC5nZXROYW1lKCksXG4gICAgICApO1xuICAgICAgY3R4LmFkZENoaWxkKHJlbmRlcmVyKTtcbiAgICB9KTtcblxuICAgIHRoaXMuYWRkU2V0dGluZ1RhYihuZXcgT3BlblRvZG9TZXR0aW5nc1RhYih0aGlzLmFwcCwgdGhpcykpO1xuXG4gICAgaWYgKHRoaXMuYXBpLmNvbmZpZ3VyZWQpIHtcbiAgICAgIHRoaXMuc3RhcnRTeW5jKCk7XG4gICAgfVxuICB9XG5cbiAgb251bmxvYWQoKSB7XG4gICAgdGhpcy5zeW5jLnN0b3AoKTtcbiAgICB0aGlzLnN0YXJ0ZWQgPSBmYWxzZTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgc3RhcnRTeW5jKCkge1xuICAgIGlmICh0aGlzLnN0YXJ0ZWQpIHJldHVybjtcbiAgICB0aGlzLnN0YXJ0ZWQgPSB0cnVlO1xuICAgIHRyeSB7XG4gICAgICBhd2FpdCB0aGlzLnN5bmMuc3RhcnQoKTtcbiAgICB9IGNhdGNoIChlOiB1bmtub3duKSB7XG4gICAgICBjb25zdCBtc2cgPSBlIGluc3RhbmNlb2YgRXJyb3IgPyBlLm1lc3NhZ2UgOiBTdHJpbmcoZSk7XG4gICAgICBuZXcgTm90aWNlKGBPcGVuVG9kbyBTaG9ydGNvZGVzIDogXHUwMEU5Y2hlYyBkZSBjb25uZXhpb24gXHUyMDE0ICR7bXNnfWApO1xuICAgICAgdGhpcy5zdGFydGVkID0gZmFsc2U7XG4gICAgfVxuICB9XG5cbiAgYXN5bmMgcmVzdGFydFN5bmMoKSB7XG4gICAgdGhpcy5zeW5jLnN0b3AoKTtcbiAgICB0aGlzLnN0YXJ0ZWQgPSBmYWxzZTtcbiAgICB0aGlzLmFwaS51cGRhdGVDcmVkZW50aWFscyh0aGlzLnNldHRpbmdzLnNlcnZlclVybCwgdGhpcy5zZXR0aW5ncy5hcGlUb2tlbik7XG4gICAgdGhpcy5zeW5jID0gbmV3IFN5bmNFbmdpbmUodGhpcy5hcGksIHtcbiAgICAgIHBvbGxJbnRlcnZhbENvbm5lY3RlZDogdGhpcy5zZXR0aW5ncy5wb2xsSW50ZXJ2YWxDb25uZWN0ZWQsXG4gICAgICBwb2xsSW50ZXJ2YWxEaXNjb25uZWN0ZWQ6IHRoaXMuc2V0dGluZ3MucG9sbEludGVydmFsRGlzY29ubmVjdGVkLFxuICAgIH0pO1xuICAgIGlmICh0aGlzLmFwaS5jb25maWd1cmVkKSB7XG4gICAgICBhd2FpdCB0aGlzLnN0YXJ0U3luYygpO1xuICAgIH1cbiAgfVxuXG4gIGFzeW5jIGRpc2Nvbm5lY3QoKSB7XG4gICAgdGhpcy5zeW5jLnN0b3AoKTtcbiAgICB0aGlzLnN0YXJ0ZWQgPSBmYWxzZTtcbiAgICB0aGlzLnNldHRpbmdzLnNlcnZlclVybCA9IFwiXCI7XG4gICAgdGhpcy5zZXR0aW5ncy5hcGlUb2tlbiA9IFwiXCI7XG4gICAgdGhpcy5zZXR0aW5ncy5jb25uZWN0ZWRVc2VyID0gbnVsbDtcbiAgICB0aGlzLnNldHRpbmdzLmNvbm5lY3RlZFZlcnNpb24gPSBudWxsO1xuICAgIGF3YWl0IHRoaXMuc2F2ZVNldHRpbmdzKCk7XG4gICAgdGhpcy5hcGkudXBkYXRlQ3JlZGVudGlhbHMoXCJcIiwgXCJcIik7XG4gIH1cblxuICBzZXJ2ZXJCYXNlVXJsKCk6IHN0cmluZyB7XG4gICAgbGV0IHVybCA9IHRoaXMuc2V0dGluZ3Muc2VydmVyVXJsLnRyaW0oKTtcbiAgICBpZiAoIXVybC5zdGFydHNXaXRoKFwiaHR0cDovL1wiKSAmJiAhdXJsLnN0YXJ0c1dpdGgoXCJodHRwczovL1wiKSkge1xuICAgICAgdXJsID0gXCJodHRwczovL1wiICsgdXJsO1xuICAgIH1cbiAgICByZXR1cm4gdXJsLnJlcGxhY2UoL1xcLyskLywgXCJcIik7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGNyZWF0ZVRhc2soXG4gICAgdGl0bGU6IHN0cmluZyxcbiAgICBkZWZhdWx0czogeyBwcm9qZWN0SWQ6IHN0cmluZyB8IG51bGw7IGR1ZTogRHVlRGF0ZSB8IG51bGw7IHNvdXJjZVBhdGg/OiBzdHJpbmcgfSxcbiAgICBsYWJlbHM/OiBzdHJpbmdbXSxcbiAgICBwcmlvcml0eT86IG51bWJlciB8IG51bGwsXG4gICk6IFByb21pc2U8VGFzayB8IG51bGw+IHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgcGF5bG9hZDogUGFydGlhbDxUYXNrPiAmIHsgdGl0bGU6IHN0cmluZyB9ID0geyB0aXRsZSB9O1xuICAgICAgaWYgKGRlZmF1bHRzLnByb2plY3RJZCkgcGF5bG9hZC5wcm9qZWN0X2lkID0gZGVmYXVsdHMucHJvamVjdElkO1xuICAgICAgaWYgKGRlZmF1bHRzLmR1ZSkgcGF5bG9hZC5kdWUgPSBkZWZhdWx0cy5kdWU7XG4gICAgICBpZiAobGFiZWxzICYmIGxhYmVscy5sZW5ndGggPiAwKSBwYXlsb2FkLmxhYmVscyA9IGxhYmVscztcbiAgICAgIGlmIChwcmlvcml0eSAhPSBudWxsKSBwYXlsb2FkLnByaW9yaXR5ID0gcHJpb3JpdHk7XG4gICAgICBpZiAoZGVmYXVsdHMuc291cmNlUGF0aCkge1xuICAgICAgICBjb25zdCB2YXVsdE5hbWUgPSB0aGlzLmFwcC52YXVsdC5nZXROYW1lKCk7XG4gICAgICAgIHBheWxvYWQub3JpZ2luID0ge1xuICAgICAgICAgIGtpbmQ6IFwib2JzaWRpYW5cIixcbiAgICAgICAgICBpZDogZGVmYXVsdHMuc291cmNlUGF0aCxcbiAgICAgICAgICB1cmw6IGBvYnNpZGlhbjovL29wZW4/dmF1bHQ9JHtlbmNvZGVVUklDb21wb25lbnQodmF1bHROYW1lKX0mZmlsZT0ke2VuY29kZVVSSUNvbXBvbmVudChkZWZhdWx0cy5zb3VyY2VQYXRoKX1gLFxuICAgICAgICB9O1xuICAgICAgfVxuICAgICAgY29uc3QgdGFzayA9IGF3YWl0IHRoaXMuc3luYy5wdXNoQ3JlYXRlVGFzayhwYXlsb2FkKTtcbiAgICAgIG5ldyBOb3RpY2UoYFRcdTAwRTJjaGUgY3JcdTAwRTlcdTAwRTllIDogJHt0YXNrLnRpdGxlfWApO1xuICAgICAgcmV0dXJuIHRhc2s7XG4gICAgfSBjYXRjaCAoZTogdW5rbm93bikge1xuICAgICAgY29uc3QgbXNnID0gZSBpbnN0YW5jZW9mIEVycm9yID8gZS5tZXNzYWdlIDogU3RyaW5nKGUpO1xuICAgICAgbmV3IE5vdGljZShgXHUwMEM5Y2hlYyBkZSBjclx1MDBFOWF0aW9uIDogJHttc2d9YCk7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG4gIH1cblxuICBhc3luYyBsb2FkU2V0dGluZ3MoKSB7XG4gICAgdGhpcy5zZXR0aW5ncyA9IE9iamVjdC5hc3NpZ24oe30sIERFRkFVTFRfU0VUVElOR1MsIGF3YWl0IHRoaXMubG9hZERhdGEoKSk7XG4gIH1cblxuICBhc3luYyBzYXZlU2V0dGluZ3MoKSB7XG4gICAgYXdhaXQgdGhpcy5zYXZlRGF0YSh0aGlzLnNldHRpbmdzKTtcbiAgfVxufVxuXG5jbGFzcyBPcGVuVG9kb1NldHRpbmdzVGFiIGV4dGVuZHMgUGx1Z2luU2V0dGluZ1RhYiB7XG4gIHBsdWdpbjogT3BlblRvZG9TaG9ydGNvZGVzUGx1Z2luO1xuXG4gIGNvbnN0cnVjdG9yKGFwcDogQXBwLCBwbHVnaW46IE9wZW5Ub2RvU2hvcnRjb2Rlc1BsdWdpbikge1xuICAgIHN1cGVyKGFwcCwgcGx1Z2luKTtcbiAgICB0aGlzLnBsdWdpbiA9IHBsdWdpbjtcbiAgfVxuXG4gIGRpc3BsYXkoKTogdm9pZCB7XG4gICAgY29uc3QgeyBjb250YWluZXJFbCB9ID0gdGhpcztcbiAgICBjb250YWluZXJFbC5lbXB0eSgpO1xuXG4gICAgY29uc3QgaXNDb25uZWN0ZWQgPSB0aGlzLnBsdWdpbi5hcGkuY29uZmlndXJlZCAmJiB0aGlzLnBsdWdpbi5zZXR0aW5ncy5jb25uZWN0ZWRVc2VyO1xuXG4gICAgaWYgKGlzQ29ubmVjdGVkKSB7XG4gICAgICB0aGlzLmRpc3BsYXlDb25uZWN0ZWRTdGF0ZShjb250YWluZXJFbCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMuZGlzcGxheUxvZ2luRm9ybShjb250YWluZXJFbCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBkaXNwbGF5Q29ubmVjdGVkU3RhdGUoY29udGFpbmVyRWw6IEhUTUxFbGVtZW50KSB7XG4gICAgY29uc3Qgc2VydmVyVXJsID0gdGhpcy5wbHVnaW4uc2VydmVyQmFzZVVybCgpO1xuICAgIGNvbnN0IHVzZXIgPSB0aGlzLnBsdWdpbi5zZXR0aW5ncy5jb25uZWN0ZWRVc2VyID8/IFwiXCI7XG4gICAgY29uc3QgdmVyc2lvbiA9IHRoaXMucGx1Z2luLnNldHRpbmdzLmNvbm5lY3RlZFZlcnNpb24gPz8gXCJcIjtcblxuICAgIGNvbnN0IHN0YXR1c1NldHRpbmcgPSBuZXcgU2V0dGluZyhjb250YWluZXJFbClcbiAgICAgIC5zZXROYW1lKFwiQ29ubmVjdFx1MDBFOVwiKVxuICAgICAgLnNldERlc2MoXG4gICAgICAgIGBDb25uZWN0XHUwMEU5IFx1MDBFMCAke3NlcnZlclVybH0gZW4gdGFudCBxdWUgJHt1c2VyfSBcdTAwQjcgT3BlblRvZG8gJHt2ZXJzaW9ufWAsXG4gICAgICApO1xuICAgIHN0YXR1c1NldHRpbmcuZGVzY0VsLmFkZENsYXNzKFwib3BlbnRvZG8tY29ubmVjdGVkLXN0YXR1c1wiKTtcblxuICAgIG5ldyBTZXR0aW5nKGNvbnRhaW5lckVsKVxuICAgICAgLnNldE5hbWUoXCJEXHUwMEU5Y29ubmV4aW9uXCIpXG4gICAgICAuc2V0RGVzYyhcIkxlIGpldG9uLCBsZXMgcHJvamV0cyBldCBcdTAwRTl0aXF1ZXR0ZXMgZW4gY2FjaGUgc2Vyb250IHN1cHByaW1cdTAwRTlzIGRlIGNldCBhcHBhcmVpbC5cIilcbiAgICAgIC5hZGRCdXR0b24oKGJ0bikgPT5cbiAgICAgICAgYnRuXG4gICAgICAgICAgLnNldEJ1dHRvblRleHQoXCJEXHUwMEU5Y29ubmVjdGVyXCIpXG4gICAgICAgICAgLnNldFdhcm5pbmcoKVxuICAgICAgICAgIC5vbkNsaWNrKGFzeW5jICgpID0+IHtcbiAgICAgICAgICAgIGF3YWl0IHRoaXMucGx1Z2luLmRpc2Nvbm5lY3QoKTtcbiAgICAgICAgICAgIHRoaXMuZGlzcGxheSgpO1xuICAgICAgICAgIH0pLFxuICAgICAgKTtcblxuICAgIG5ldyBTZXR0aW5nKGNvbnRhaW5lckVsKVxuICAgICAgLnNldE5hbWUoXCJQcm9qZXQgcGFyIGRcdTAwRTlmYXV0XCIpXG4gICAgICAuc2V0RGVzYyhcIlByb2pldCBwb3VyIGxlcyB0XHUwMEUyY2hlcyBjclx1MDBFOVx1MDBFOWVzIHNhbnMgZmlsdHJlIGRlIHByb2pldCAodmlkZSA9IEluYm94KVwiKVxuICAgICAgLmFkZFRleHQoKHRleHQpID0+XG4gICAgICAgIHRleHRcbiAgICAgICAgICAuc2V0UGxhY2Vob2xkZXIoXCJJbmJveFwiKVxuICAgICAgICAgIC5zZXRWYWx1ZSh0aGlzLnBsdWdpbi5zZXR0aW5ncy5kZWZhdWx0UHJvamVjdElkID8/IFwiXCIpXG4gICAgICAgICAgLm9uQ2hhbmdlKGFzeW5jICh2YWx1ZSkgPT4ge1xuICAgICAgICAgICAgdGhpcy5wbHVnaW4uc2V0dGluZ3MuZGVmYXVsdFByb2plY3RJZCA9IHZhbHVlIHx8IG51bGw7XG4gICAgICAgICAgICBhd2FpdCB0aGlzLnBsdWdpbi5zYXZlU2V0dGluZ3MoKTtcbiAgICAgICAgICB9KSxcbiAgICAgICk7XG4gIH1cblxuICBwcml2YXRlIGRpc3BsYXlMb2dpbkZvcm0oY29udGFpbmVyRWw6IEhUTUxFbGVtZW50KSB7XG4gICAgbmV3IFNldHRpbmcoY29udGFpbmVyRWwpXG4gICAgICAuc2V0TmFtZShcIkFkcmVzc2UgZHUgc2VydmV1clwiKVxuICAgICAgLnNldERlc2MoXCJWb3RyZSBzZXJ2ZXVyIE9wZW5Ub2RvIChleC4gdG9kby5leGFtcGxlLmNvbSlcIilcbiAgICAgIC5hZGRUZXh0KCh0ZXh0KSA9PlxuICAgICAgICB0ZXh0XG4gICAgICAgICAgLnNldFBsYWNlaG9sZGVyKFwidG9kby5leGFtcGxlLmNvbVwiKVxuICAgICAgICAgIC5zZXRWYWx1ZSh0aGlzLnBsdWdpbi5zZXR0aW5ncy5zZXJ2ZXJVcmwpXG4gICAgICAgICAgLm9uQ2hhbmdlKGFzeW5jICh2YWx1ZSkgPT4ge1xuICAgICAgICAgICAgdGhpcy5wbHVnaW4uc2V0dGluZ3Muc2VydmVyVXJsID0gdmFsdWU7XG4gICAgICAgICAgICBhd2FpdCB0aGlzLnBsdWdpbi5zYXZlU2V0dGluZ3MoKTtcbiAgICAgICAgICB9KSxcbiAgICAgICk7XG5cbiAgICBuZXcgU2V0dGluZyhjb250YWluZXJFbClcbiAgICAgIC5zZXROYW1lKFwiSmV0b24gQVBJXCIpXG4gICAgICAuc2V0RGVzYyhcIkpldG9uIGQnYWNjXHUwMEU4cyBjb21wbGV0IGRlcHVpcyBSXHUwMEU5Z2xhZ2VzIFx1MjE5MiBJbnRcdTAwRTlncmF0aW9ucyBcdTIxOTIgSmV0b25zIEFQSVwiKVxuICAgICAgLmFkZFRleHQoKHRleHQpID0+IHtcbiAgICAgICAgdGV4dFxuICAgICAgICAgIC5zZXRQbGFjZWhvbGRlcihcIm90X1x1MjAyNlwiKVxuICAgICAgICAgIC5zZXRWYWx1ZSh0aGlzLnBsdWdpbi5zZXR0aW5ncy5hcGlUb2tlbilcbiAgICAgICAgICAub25DaGFuZ2UoYXN5bmMgKHZhbHVlKSA9PiB7XG4gICAgICAgICAgICB0aGlzLnBsdWdpbi5zZXR0aW5ncy5hcGlUb2tlbiA9IHZhbHVlO1xuICAgICAgICAgICAgYXdhaXQgdGhpcy5wbHVnaW4uc2F2ZVNldHRpbmdzKCk7XG4gICAgICAgICAgfSk7XG4gICAgICAgIHRleHQuaW5wdXRFbC50eXBlID0gXCJwYXNzd29yZFwiO1xuICAgICAgfSk7XG5cbiAgICBuZXcgU2V0dGluZyhjb250YWluZXJFbClcbiAgICAgIC5zZXROYW1lKFwiQ29ubmV4aW9uXCIpXG4gICAgICAuc2V0RGVzYyhcIlRlc3RlciBsYSBjb25uZXhpb24gZXQgbGFuY2VyIGxhIHN5bmNocm9uaXNhdGlvblwiKVxuICAgICAgLmFkZEJ1dHRvbigoYnRuKSA9PlxuICAgICAgICBidG4uc2V0QnV0dG9uVGV4dChcIkNvbm5lY3RlclwiKS5vbkNsaWNrKGFzeW5jICgpID0+IHtcbiAgICAgICAgICB0aGlzLnBsdWdpbi5hcGkudXBkYXRlQ3JlZGVudGlhbHMoXG4gICAgICAgICAgICB0aGlzLnBsdWdpbi5zZXR0aW5ncy5zZXJ2ZXJVcmwsXG4gICAgICAgICAgICB0aGlzLnBsdWdpbi5zZXR0aW5ncy5hcGlUb2tlbixcbiAgICAgICAgICApO1xuICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICBjb25zdCBbaGVhbHRoLCBtZV0gPSBhd2FpdCBQcm9taXNlLmFsbChbXG4gICAgICAgICAgICAgIHRoaXMucGx1Z2luLmFwaS5oZWFsdGh6KCksXG4gICAgICAgICAgICAgIHRoaXMucGx1Z2luLmFwaS5tZSgpLFxuICAgICAgICAgICAgXSk7XG4gICAgICAgICAgICBjb25zdCB1c2VyTmFtZSA9IChtZS51c2VyIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KT8ubmFtZSBhcyBzdHJpbmdcbiAgICAgICAgICAgICAgPz8gKG1lLnVzZXIgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pPy5lbWFpbCBhcyBzdHJpbmdcbiAgICAgICAgICAgICAgPz8gXCJJbmNvbm51XCI7XG4gICAgICAgICAgICB0aGlzLnBsdWdpbi5zZXR0aW5ncy5jb25uZWN0ZWRVc2VyID0gdXNlck5hbWU7XG4gICAgICAgICAgICB0aGlzLnBsdWdpbi5zZXR0aW5ncy5jb25uZWN0ZWRWZXJzaW9uID0gYHYke2hlYWx0aC52ZXJzaW9ufWA7XG4gICAgICAgICAgICBhd2FpdCB0aGlzLnBsdWdpbi5zYXZlU2V0dGluZ3MoKTtcblxuICAgICAgICAgICAgbmV3IE5vdGljZShgQ29ubmVjdFx1MDBFOSBcdTAwRTAgT3BlblRvZG8gJHtoZWFsdGgudmVyc2lvbn1gKTtcbiAgICAgICAgICAgIGF3YWl0IHRoaXMucGx1Z2luLnJlc3RhcnRTeW5jKCk7XG4gICAgICAgICAgICB0aGlzLmRpc3BsYXkoKTtcbiAgICAgICAgICB9IGNhdGNoIChlOiB1bmtub3duKSB7XG4gICAgICAgICAgICBjb25zdCBtc2cgPSBlIGluc3RhbmNlb2YgRXJyb3IgPyBlLm1lc3NhZ2UgOiBTdHJpbmcoZSk7XG4gICAgICAgICAgICBuZXcgTm90aWNlKGBcdTAwQzljaGVjIGRlIGNvbm5leGlvbiA6ICR7bXNnfWApO1xuICAgICAgICAgIH1cbiAgICAgICAgfSksXG4gICAgICApO1xuICB9XG59XG4iLCAiZXhwb3J0IGludGVyZmFjZSBEdWVEYXRlIHtcbiAgZGF0ZTogc3RyaW5nOyAvLyBZWVlZLU1NLUREXG4gIHRpbWU/OiBzdHJpbmc7IC8vIEhIOk1NXG4gIHR6Pzogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFRhc2tPcmlnaW4ge1xuICBraW5kOiBcInVybFwiIHwgXCJlbWFpbFwiIHwgXCJpc3N1ZVwiIHwgXCJpbXBvcnRcIiB8IFwib2JzaWRpYW5cIjtcbiAgaWQ/OiBzdHJpbmc7XG4gIHVybD86IHN0cmluZztcbn1cblxuZXhwb3J0IGludGVyZmFjZSBUYXNrIHtcbiAgaWQ6IHN0cmluZztcbiAgdGl0bGU6IHN0cmluZztcbiAgZGVzY3JpcHRpb24/OiBzdHJpbmc7XG4gIHByb2plY3RfaWQ6IHN0cmluZyB8IG51bGw7XG4gIHBhcmVudF9pZD86IHN0cmluZyB8IG51bGw7XG4gIHNlY3Rpb25faWQ/OiBzdHJpbmcgfCBudWxsO1xuICBwcmlvcml0eTogbnVtYmVyOyAvLyAxLTQsIDE9aGlnaGVzdCwgND1kZWZhdWx0XG4gIGR1ZTogRHVlRGF0ZSB8IG51bGw7XG4gIGxhYmVsczogc3RyaW5nW107XG4gIGVzdGltYXRlX21pbnV0ZXM/OiBudW1iZXIgfCBudWxsO1xuICBkZWFkbGluZT86IHN0cmluZyB8IG51bGw7IC8vIFlZWVktTU0tRERcbiAgc3RhcnQ/OiBzdHJpbmcgfCBudWxsOyAvLyBcInNvbWVkYXlcIiwgWVlZWS1NTS1ERCwgb3IgbnVsbFxuICBldmVuaW5nPzogYm9vbGVhbjtcbiAgZGF5X3BhcnQ/OiBcIm1vcm5pbmdcIiB8IFwiYWZ0ZXJub29uXCIgfCBudWxsO1xuICBlbmVyZ3k/OiBcImRlZXBcIiB8IFwibWVkaXVtXCIgfCBcImxvd1wiIHwgbnVsbDtcbiAgYmxvY2tlZF9ieT86IHN0cmluZ1tdO1xuICByZWN1cnJlbmNlPzogc3RyaW5nIHwgbnVsbDtcbiAgaGFiaXQ/OiBib29sZWFuO1xuICBhc3NpZ25lZV9pZD86IHN0cmluZyB8IG51bGw7XG4gIG9yaWdpbj86IFRhc2tPcmlnaW4gfCBudWxsO1xuICBmaWVsZHM/OiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPjtcbiAgY29tcGxldGVkX2F0OiBudW1iZXIgfCBudWxsOyAvLyB1bml4IG1zXG4gIGRlbGV0ZWRfYXQ6IG51bWJlciB8IG51bGw7IC8vIHVuaXggbXNcbiAgY3JlYXRlZF9hdDogbnVtYmVyOyAvLyB1bml4IG1zXG4gIHBvc2l0aW9uPzogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFByb2plY3Qge1xuICBpZDogc3RyaW5nO1xuICBuYW1lOiBzdHJpbmc7XG4gIHBhcmVudF9pZDogc3RyaW5nIHwgbnVsbDtcbiAgYXJjaGl2ZWQ/OiBib29sZWFuO1xuICBkZWxldGVkX2F0OiBudW1iZXIgfCBudWxsO1xuICBwb3NpdGlvbj86IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBMYWJlbCB7XG4gIGlkOiBzdHJpbmc7XG4gIG5hbWU6IHN0cmluZztcbiAgY29sb3I/OiBzdHJpbmc7XG4gIGRlbGV0ZWRfYXQ6IG51bWJlciB8IG51bGw7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgU2VjdGlvbiB7XG4gIGlkOiBzdHJpbmc7XG4gIG5hbWU6IHN0cmluZztcbiAgcHJvamVjdF9pZDogc3RyaW5nO1xuICBkZWxldGVkX2F0OiBudW1iZXIgfCBudWxsO1xuICBwb3NpdGlvbj86IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBTeW5jT3Age1xuICBpZDogc3RyaW5nO1xuICBlbnRpdHk6IHN0cmluZztcbiAgZW50aXR5SWQ6IHN0cmluZztcbiAgZmllbGQ6IHN0cmluZztcbiAgdmFsdWU6IHVua25vd247XG4gIHRzOiBudW1iZXI7XG4gIGRldmljZTogc3RyaW5nO1xuICBhY3Rvcj86IHN0cmluZztcbn1cblxuZXhwb3J0IGludGVyZmFjZSBTeW5jUmVxdWVzdCB7XG4gIGRldmljZTogc3RyaW5nO1xuICBjdXJzb3I6IG51bWJlcjtcbiAgb3BzOiBTeW5jT3BbXTtcbiAgZmVhdHVyZXM/OiBzdHJpbmdbXTtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBTeW5jUmVzcG9uc2Uge1xuICBhcHBsaWVkOiBudW1iZXI7XG4gIGR1cGxpY2F0ZXM6IG51bWJlcjtcbiAgb3BzOiBTeW5jT3BbXTtcbiAgY3Vyc29yOiBudW1iZXI7XG4gIGhhc01vcmU6IGJvb2xlYW47XG4gIHNlcnZlclRpbWU6IG51bWJlcjtcbiAgZ2VuZXJhdGlvbj86IHN0cmluZztcbiAgcmVqZWN0ZWQ/OiBBcnJheTx7IG9wOiBzdHJpbmc7IHJlYXNvbjogc3RyaW5nIH0+O1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFBsdWdpblNldHRpbmdzIHtcbiAgc2VydmVyVXJsOiBzdHJpbmc7XG4gIGFwaVRva2VuOiBzdHJpbmc7XG4gIHBvbGxJbnRlcnZhbENvbm5lY3RlZDogbnVtYmVyO1xuICBwb2xsSW50ZXJ2YWxEaXNjb25uZWN0ZWQ6IG51bWJlcjtcbiAgZGVmYXVsdFByb2plY3RJZDogc3RyaW5nIHwgbnVsbDtcbiAgY29ubmVjdGVkVXNlcjogc3RyaW5nIHwgbnVsbDtcbiAgY29ubmVjdGVkVmVyc2lvbjogc3RyaW5nIHwgbnVsbDtcbn1cblxuZXhwb3J0IGNvbnN0IERFRkFVTFRfU0VUVElOR1M6IFBsdWdpblNldHRpbmdzID0ge1xuICBzZXJ2ZXJVcmw6IFwiXCIsXG4gIGFwaVRva2VuOiBcIlwiLFxuICBwb2xsSW50ZXJ2YWxDb25uZWN0ZWQ6IDMwMF8wMDAsXG4gIHBvbGxJbnRlcnZhbERpc2Nvbm5lY3RlZDogMzBfMDAwLFxuICBkZWZhdWx0UHJvamVjdElkOiBudWxsLFxuICBjb25uZWN0ZWRVc2VyOiBudWxsLFxuICBjb25uZWN0ZWRWZXJzaW9uOiBudWxsLFxufTtcbiIsICJpbXBvcnQgeyByZXF1ZXN0VXJsLCBSZXF1ZXN0VXJsUGFyYW0gfSBmcm9tIFwib2JzaWRpYW5cIjtcbmltcG9ydCB0eXBlIHsgVGFzaywgUHJvamVjdCwgTGFiZWwsIFNlY3Rpb24sIFN5bmNSZXF1ZXN0LCBTeW5jUmVzcG9uc2UgfSBmcm9tIFwiLi90eXBlc1wiO1xuXG5leHBvcnQgY2xhc3MgT3BlblRvZG9BUEkge1xuICBjb25zdHJ1Y3RvcihcbiAgICBwcml2YXRlIHNlcnZlclVybDogc3RyaW5nLFxuICAgIHByaXZhdGUgdG9rZW46IHN0cmluZyxcbiAgKSB7fVxuXG4gIHVwZGF0ZUNyZWRlbnRpYWxzKHNlcnZlclVybDogc3RyaW5nLCB0b2tlbjogc3RyaW5nKSB7XG4gICAgdGhpcy5zZXJ2ZXJVcmwgPSBzZXJ2ZXJVcmw7XG4gICAgdGhpcy50b2tlbiA9IHRva2VuO1xuICB9XG5cbiAgZ2V0IGNvbmZpZ3VyZWQoKTogYm9vbGVhbiB7XG4gICAgcmV0dXJuIHRoaXMuc2VydmVyVXJsLmxlbmd0aCA+IDAgJiYgdGhpcy50b2tlbi5sZW5ndGggPiAwO1xuICB9XG5cbiAgcHJpdmF0ZSBiYXNlVXJsKCk6IHN0cmluZyB7XG4gICAgbGV0IHVybCA9IHRoaXMuc2VydmVyVXJsLnRyaW0oKTtcbiAgICBpZiAoIXVybC5zdGFydHNXaXRoKFwiaHR0cDovL1wiKSAmJiAhdXJsLnN0YXJ0c1dpdGgoXCJodHRwczovL1wiKSkge1xuICAgICAgdXJsID0gXCJodHRwczovL1wiICsgdXJsO1xuICAgIH1cbiAgICByZXR1cm4gdXJsLnJlcGxhY2UoL1xcLyskLywgXCJcIik7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIHJlcXVlc3Q8VD4ocGF0aDogc3RyaW5nLCBvcHRpb25zOiBQYXJ0aWFsPFJlcXVlc3RVcmxQYXJhbT4gPSB7fSk6IFByb21pc2U8VD4ge1xuICAgIGNvbnN0IHVybCA9IHRoaXMuYmFzZVVybCgpICsgcGF0aDtcbiAgICBjb25zdCByZXNwID0gYXdhaXQgcmVxdWVzdFVybCh7XG4gICAgICB1cmwsXG4gICAgICBtZXRob2Q6IG9wdGlvbnMubWV0aG9kID8/IFwiR0VUXCIsXG4gICAgICBoZWFkZXJzOiB7XG4gICAgICAgIEF1dGhvcml6YXRpb246IGBCZWFyZXIgJHt0aGlzLnRva2VufWAsXG4gICAgICAgIFwiQ29udGVudC1UeXBlXCI6IFwiYXBwbGljYXRpb24vanNvblwiLFxuICAgICAgICAuLi5vcHRpb25zLmhlYWRlcnMsXG4gICAgICB9LFxuICAgICAgYm9keTogb3B0aW9ucy5ib2R5LFxuICAgICAgdGhyb3c6IGZhbHNlLFxuICAgIH0pO1xuICAgIGlmIChyZXNwLnN0YXR1cyA+PSA0MDApIHtcbiAgICAgIGNvbnN0IG1zZyA9IHJlc3AuanNvbj8uZXJyb3I/Lm1lc3NhZ2UgPz8gcmVzcC50ZXh0ID8/IGBIVFRQICR7cmVzcC5zdGF0dXN9YDtcbiAgICAgIHRocm93IG5ldyBFcnJvcihgT3BlblRvZG8gQVBJICR7cmVzcC5zdGF0dXN9OiAke21zZ31gKTtcbiAgICB9XG4gICAgcmV0dXJuIHJlc3AuanNvbiBhcyBUO1xuICB9XG5cbiAgYXN5bmMgaGVhbHRoeigpOiBQcm9taXNlPHsgdmVyc2lvbjogc3RyaW5nIH0+IHtcbiAgICByZXR1cm4gdGhpcy5yZXF1ZXN0KFwiL2hlYWx0aHpcIik7XG4gIH1cblxuICBhc3luYyBtZSgpOiBQcm9taXNlPFJlY29yZDxzdHJpbmcsIHVua25vd24+PiB7XG4gICAgcmV0dXJuIHRoaXMucmVxdWVzdChcIi9hcGkvdjEvbWVcIik7XG4gIH1cblxuICBhc3luYyBnZXRUYXNrcyhwYXJhbXM/OiB7IGNvbXBsZXRlZF9hZnRlcj86IHN0cmluZzsgY29tcGxldGVkX2JlZm9yZT86IHN0cmluZyB9KTogUHJvbWlzZTxUYXNrW10+IHtcbiAgICBsZXQgcXMgPSBcIlwiO1xuICAgIGlmIChwYXJhbXMpIHtcbiAgICAgIGNvbnN0IHBhcnRzOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgaWYgKHBhcmFtcy5jb21wbGV0ZWRfYWZ0ZXIpIHBhcnRzLnB1c2goYGNvbXBsZXRlZF9hZnRlcj0ke2VuY29kZVVSSUNvbXBvbmVudChwYXJhbXMuY29tcGxldGVkX2FmdGVyKX1gKTtcbiAgICAgIGlmIChwYXJhbXMuY29tcGxldGVkX2JlZm9yZSkgcGFydHMucHVzaChgY29tcGxldGVkX2JlZm9yZT0ke2VuY29kZVVSSUNvbXBvbmVudChwYXJhbXMuY29tcGxldGVkX2JlZm9yZSl9YCk7XG4gICAgICBpZiAocGFydHMubGVuZ3RoKSBxcyA9IFwiP1wiICsgcGFydHMuam9pbihcIiZcIik7XG4gICAgfVxuICAgIGNvbnN0IHJlc3AgPSBhd2FpdCB0aGlzLnJlcXVlc3Q8eyB0YXNrczogVGFza1tdIH0+KGAvYXBpL3YxL3Rhc2tzJHtxc31gKTtcbiAgICByZXR1cm4gcmVzcC50YXNrcztcbiAgfVxuXG4gIGFzeW5jIGdldFByb2plY3RzKCk6IFByb21pc2U8UHJvamVjdFtdPiB7XG4gICAgY29uc3QgcmVzcCA9IGF3YWl0IHRoaXMucmVxdWVzdDx7IHByb2plY3RzOiBQcm9qZWN0W10gfT4oXCIvYXBpL3YxL3Byb2plY3RzXCIpO1xuICAgIHJldHVybiByZXNwLnByb2plY3RzO1xuICB9XG5cbiAgYXN5bmMgZ2V0TGFiZWxzKCk6IFByb21pc2U8TGFiZWxbXT4ge1xuICAgIGNvbnN0IHJlc3AgPSBhd2FpdCB0aGlzLnJlcXVlc3Q8eyBsYWJlbHM6IExhYmVsW10gfT4oXCIvYXBpL3YxL2xhYmVsc1wiKTtcbiAgICByZXR1cm4gcmVzcC5sYWJlbHM7XG4gIH1cblxuICBhc3luYyBnZXRTZWN0aW9ucygpOiBQcm9taXNlPFNlY3Rpb25bXT4ge1xuICAgIGNvbnN0IHJlc3AgPSBhd2FpdCB0aGlzLnJlcXVlc3Q8eyBzZWN0aW9uczogU2VjdGlvbltdIH0+KFwiL2FwaS92MS9zZWN0aW9uc1wiKTtcbiAgICByZXR1cm4gcmVzcC5zZWN0aW9ucztcbiAgfVxuXG4gIGFzeW5jIGNyZWF0ZVRhc2sodGFzazogUGFydGlhbDxUYXNrPiAmIHsgdGl0bGU6IHN0cmluZyB9KTogUHJvbWlzZTxUYXNrPiB7XG4gICAgcmV0dXJuIHRoaXMucmVxdWVzdDxUYXNrPihcIi9hcGkvdjEvdGFza3NcIiwge1xuICAgICAgbWV0aG9kOiBcIlBPU1RcIixcbiAgICAgIGJvZHk6IEpTT04uc3RyaW5naWZ5KHRhc2spLFxuICAgIH0pO1xuICB9XG5cbiAgYXN5bmMgdXBkYXRlVGFzayhpZDogc3RyaW5nLCBwYXRjaDogUGFydGlhbDxUYXNrPik6IFByb21pc2U8VGFzaz4ge1xuICAgIHJldHVybiB0aGlzLnJlcXVlc3Q8VGFzaz4oYC9hcGkvdjEvdGFza3MvJHtlbmNvZGVVUklDb21wb25lbnQoaWQpfWAsIHtcbiAgICAgIG1ldGhvZDogXCJQQVRDSFwiLFxuICAgICAgYm9keTogSlNPTi5zdHJpbmdpZnkocGF0Y2gpLFxuICAgIH0pO1xuICB9XG5cbiAgYXN5bmMgc3luYyhyZXE6IFN5bmNSZXF1ZXN0KTogUHJvbWlzZTxTeW5jUmVzcG9uc2U+IHtcbiAgICByZXR1cm4gdGhpcy5yZXF1ZXN0PFN5bmNSZXNwb25zZT4oXCIvYXBpL3YxL3N5bmNcIiwge1xuICAgICAgbWV0aG9kOiBcIlBPU1RcIixcbiAgICAgIGJvZHk6IEpTT04uc3RyaW5naWZ5KHJlcSksXG4gICAgfSk7XG4gIH1cblxuICBzc2VVcmwoZGV2aWNlSWQ6IHN0cmluZyk6IHN0cmluZyB7XG4gICAgcmV0dXJuIGAke3RoaXMuYmFzZVVybCgpfS9hcGkvdjEvc3luYy9ldmVudHM/ZGV2aWNlPSR7ZW5jb2RlVVJJQ29tcG9uZW50KGRldmljZUlkKX1gO1xuICB9XG5cbiAgZ2V0IGF1dGhIZWFkZXIoKTogc3RyaW5nIHtcbiAgICByZXR1cm4gYEJlYXJlciAke3RoaXMudG9rZW59YDtcbiAgfVxufVxuIiwgImltcG9ydCB0eXBlIHsgT3BlblRvZG9BUEkgfSBmcm9tIFwiLi9hcGlcIjtcbmltcG9ydCB0eXBlIHsgVGFzaywgUHJvamVjdCwgTGFiZWwsIFNlY3Rpb24sIFN5bmNPcCB9IGZyb20gXCIuL3R5cGVzXCI7XG5cbnR5cGUgRW50aXR5ID0gVGFzayB8IFByb2plY3QgfCBMYWJlbCB8IFNlY3Rpb247XG5cbmV4cG9ydCBjbGFzcyBTeW5jRW5naW5lIHtcbiAgcHJpdmF0ZSBjdXJzb3IgPSAwO1xuICBwcml2YXRlIGdlbmVyYXRpb246IHN0cmluZyB8IG51bGwgPSBudWxsO1xuICByZWFkb25seSBkZXZpY2VJZDogc3RyaW5nO1xuICBwcml2YXRlIHNzZUFib3J0OiBBYm9ydENvbnRyb2xsZXIgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBwb2xsVGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgc3NlQ29ubmVjdGVkID0gZmFsc2U7XG4gIHByaXZhdGUgcmV0cnlEZWxheSA9IDEwMDA7XG4gIHByaXZhdGUgbWF4UmV0cnlEZWxheSA9IDMwXzAwMDtcblxuICBsb2FkZWQgPSBmYWxzZTtcbiAgdGFza3M6IE1hcDxzdHJpbmcsIFRhc2s+ID0gbmV3IE1hcCgpO1xuICBwcm9qZWN0czogTWFwPHN0cmluZywgUHJvamVjdD4gPSBuZXcgTWFwKCk7XG4gIGxhYmVsczogTWFwPHN0cmluZywgTGFiZWw+ID0gbmV3IE1hcCgpO1xuICBzZWN0aW9uczogTWFwPHN0cmluZywgU2VjdGlvbj4gPSBuZXcgTWFwKCk7XG5cbiAgcHJpdmF0ZSBsaXN0ZW5lcnM6IFNldDwoKSA9PiB2b2lkPiA9IG5ldyBTZXQoKTtcbiAgcHJpdmF0ZSBhcGk6IE9wZW5Ub2RvQVBJO1xuICBwcml2YXRlIHBvbGxJbnRlcnZhbENvbm5lY3RlZDogbnVtYmVyO1xuICBwcml2YXRlIHBvbGxJbnRlcnZhbERpc2Nvbm5lY3RlZDogbnVtYmVyO1xuXG4gIGNvbnN0cnVjdG9yKFxuICAgIGFwaTogT3BlblRvZG9BUEksXG4gICAgb3B0czogeyBwb2xsSW50ZXJ2YWxDb25uZWN0ZWQ6IG51bWJlcjsgcG9sbEludGVydmFsRGlzY29ubmVjdGVkOiBudW1iZXIgfSxcbiAgKSB7XG4gICAgdGhpcy5hcGkgPSBhcGk7XG4gICAgdGhpcy5kZXZpY2VJZCA9IGBvYnNpZGlhbi1zaG9ydGNvZGVzOiR7Y3J5cHRvLnJhbmRvbVVVSUQoKX1gO1xuICAgIHRoaXMucG9sbEludGVydmFsQ29ubmVjdGVkID0gb3B0cy5wb2xsSW50ZXJ2YWxDb25uZWN0ZWQ7XG4gICAgdGhpcy5wb2xsSW50ZXJ2YWxEaXNjb25uZWN0ZWQgPSBvcHRzLnBvbGxJbnRlcnZhbERpc2Nvbm5lY3RlZDtcbiAgfVxuXG4gIGFkZExpc3RlbmVyKGNiOiAoKSA9PiB2b2lkKSB7XG4gICAgdGhpcy5saXN0ZW5lcnMuYWRkKGNiKTtcbiAgfVxuXG4gIHJlbW92ZUxpc3RlbmVyKGNiOiAoKSA9PiB2b2lkKSB7XG4gICAgdGhpcy5saXN0ZW5lcnMuZGVsZXRlKGNiKTtcbiAgfVxuXG4gIHByaXZhdGUgbm90aWZ5TGlzdGVuZXJzKCkge1xuICAgIGZvciAoY29uc3QgY2Igb2YgdGhpcy5saXN0ZW5lcnMpIGNiKCk7XG4gIH1cblxuICBhc3luYyBzdGFydCgpIHtcbiAgICBhd2FpdCB0aGlzLmluaXRpYWxMb2FkKCk7XG4gICAgdGhpcy5jb25uZWN0U1NFKCk7XG4gICAgdGhpcy5zY2hlZHVsZVBvbGwoKTtcbiAgfVxuXG4gIHN0b3AoKSB7XG4gICAgdGhpcy5zc2VBYm9ydD8uYWJvcnQoKTtcbiAgICB0aGlzLnNzZUFib3J0ID0gbnVsbDtcbiAgICBpZiAodGhpcy5wb2xsVGltZXIpIHtcbiAgICAgIGNsZWFyVGltZW91dCh0aGlzLnBvbGxUaW1lcik7XG4gICAgICB0aGlzLnBvbGxUaW1lciA9IG51bGw7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyBpbml0aWFsTG9hZCgpIHtcbiAgICBjb25zdCBbdGFza3MsIHByb2plY3RzLCBsYWJlbHMsIHNlY3Rpb25zXSA9IGF3YWl0IFByb21pc2UuYWxsKFtcbiAgICAgIHRoaXMuYXBpLmdldFRhc2tzKCksXG4gICAgICB0aGlzLmFwaS5nZXRQcm9qZWN0cygpLFxuICAgICAgdGhpcy5hcGkuZ2V0TGFiZWxzKCksXG4gICAgICB0aGlzLmFwaS5nZXRTZWN0aW9ucygpLFxuICAgIF0pO1xuICAgIHRoaXMudGFza3MuY2xlYXIoKTtcbiAgICBmb3IgKGNvbnN0IHQgb2YgdGFza3MpIHRoaXMudGFza3Muc2V0KHQuaWQsIHQpO1xuICAgIHRoaXMucHJvamVjdHMuY2xlYXIoKTtcbiAgICBmb3IgKGNvbnN0IHAgb2YgcHJvamVjdHMpIHRoaXMucHJvamVjdHMuc2V0KHAuaWQsIHApO1xuICAgIHRoaXMubGFiZWxzLmNsZWFyKCk7XG4gICAgZm9yIChjb25zdCBsIG9mIGxhYmVscykgdGhpcy5sYWJlbHMuc2V0KGwuaWQsIGwpO1xuICAgIHRoaXMuc2VjdGlvbnMuY2xlYXIoKTtcbiAgICBmb3IgKGNvbnN0IHMgb2Ygc2VjdGlvbnMpIHRoaXMuc2VjdGlvbnMuc2V0KHMuaWQsIHMpO1xuXG4gICAgLy8gRG8gYW4gaW5pdGlhbCBzeW5jIGV4Y2hhbmdlIHRvIGdldCBhIGN1cnNvclxuICAgIHRyeSB7XG4gICAgICBjb25zdCByZXNwID0gYXdhaXQgdGhpcy5hcGkuc3luYyh7XG4gICAgICAgIGRldmljZTogdGhpcy5kZXZpY2VJZCxcbiAgICAgICAgY3Vyc29yOiAwLFxuICAgICAgICBvcHM6IFtdLFxuICAgICAgICBmZWF0dXJlczogW1wiY2xvY2tfc2tld1wiXSxcbiAgICAgIH0pO1xuICAgICAgLy8gUHVsbCBhbGwgcmVtYWluaW5nIG9wc1xuICAgICAgdGhpcy5hcHBseU9wcyhyZXNwLm9wcyk7XG4gICAgICB0aGlzLmN1cnNvciA9IHJlc3AuY3Vyc29yO1xuICAgICAgaWYgKHJlc3AuZ2VuZXJhdGlvbikgdGhpcy5nZW5lcmF0aW9uID0gcmVzcC5nZW5lcmF0aW9uO1xuICAgICAgbGV0IGhhc01vcmUgPSByZXNwLmhhc01vcmU7XG4gICAgICB3aGlsZSAoaGFzTW9yZSkge1xuICAgICAgICBjb25zdCBuZXh0ID0gYXdhaXQgdGhpcy5hcGkuc3luYyh7XG4gICAgICAgICAgZGV2aWNlOiB0aGlzLmRldmljZUlkLFxuICAgICAgICAgIGN1cnNvcjogdGhpcy5jdXJzb3IsXG4gICAgICAgICAgb3BzOiBbXSxcbiAgICAgICAgICBmZWF0dXJlczogW1wiY2xvY2tfc2tld1wiXSxcbiAgICAgICAgfSk7XG4gICAgICAgIHRoaXMuYXBwbHlPcHMobmV4dC5vcHMpO1xuICAgICAgICB0aGlzLmN1cnNvciA9IG5leHQuY3Vyc29yO1xuICAgICAgICBoYXNNb3JlID0gbmV4dC5oYXNNb3JlO1xuICAgICAgfVxuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gSWYgc3luYyBleGNoYW5nZSBmYWlscywgd2Ugc3RpbGwgaGF2ZSBSRVNUIGRhdGFcbiAgICB9XG4gICAgdGhpcy5sb2FkZWQgPSB0cnVlO1xuICAgIHRoaXMubm90aWZ5TGlzdGVuZXJzKCk7XG4gIH1cblxuICBwcml2YXRlIGFwcGx5T3BzKG9wczogU3luY09wW10pIHtcbiAgICBmb3IgKGNvbnN0IG9wIG9mIG9wcykge1xuICAgICAgdGhpcy5hcHBseU9wKG9wKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGFwcGx5T3Aob3A6IFN5bmNPcCkge1xuICAgIHN3aXRjaCAob3AuZW50aXR5KSB7XG4gICAgICBjYXNlIFwidGFza1wiOlxuICAgICAgICB0aGlzLmFwcGx5RW50aXR5T3AodGhpcy50YXNrcywgb3ApO1xuICAgICAgICBicmVhaztcbiAgICAgIGNhc2UgXCJwcm9qZWN0XCI6XG4gICAgICAgIHRoaXMuYXBwbHlFbnRpdHlPcCh0aGlzLnByb2plY3RzLCBvcCk7XG4gICAgICAgIGJyZWFrO1xuICAgICAgY2FzZSBcImxhYmVsXCI6XG4gICAgICAgIHRoaXMuYXBwbHlFbnRpdHlPcCh0aGlzLmxhYmVscywgb3ApO1xuICAgICAgICBicmVhaztcbiAgICAgIGNhc2UgXCJzZWN0aW9uXCI6XG4gICAgICAgIHRoaXMuYXBwbHlFbnRpdHlPcCh0aGlzLnNlY3Rpb25zLCBvcCk7XG4gICAgICAgIGJyZWFrO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgYXBwbHlFbnRpdHlPcDxUIGV4dGVuZHMgRW50aXR5PihtYXA6IE1hcDxzdHJpbmcsIFQ+LCBvcDogU3luY09wKSB7XG4gICAgbGV0IGVudGl0eSA9IG1hcC5nZXQob3AuZW50aXR5SWQpO1xuICAgIGlmICghZW50aXR5KSB7XG4gICAgICBlbnRpdHkgPSB7IGlkOiBvcC5lbnRpdHlJZCB9IGFzIFQ7XG4gICAgICBtYXAuc2V0KG9wLmVudGl0eUlkLCBlbnRpdHkpO1xuICAgIH1cbiAgICAoZW50aXR5IGFzIHVua25vd24gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW29wLmZpZWxkXSA9IG9wLnZhbHVlO1xuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyBkb1N5bmNFeGNoYW5nZSgpIHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgcmVzcCA9IGF3YWl0IHRoaXMuYXBpLnN5bmMoe1xuICAgICAgICBkZXZpY2U6IHRoaXMuZGV2aWNlSWQsXG4gICAgICAgIGN1cnNvcjogdGhpcy5jdXJzb3IsXG4gICAgICAgIG9wczogW10sXG4gICAgICAgIGZlYXR1cmVzOiBbXCJjbG9ja19za2V3XCJdLFxuICAgICAgfSk7XG4gICAgICBpZiAocmVzcC5nZW5lcmF0aW9uICYmIHRoaXMuZ2VuZXJhdGlvbiAmJiByZXNwLmdlbmVyYXRpb24gIT09IHRoaXMuZ2VuZXJhdGlvbikge1xuICAgICAgICBhd2FpdCB0aGlzLmluaXRpYWxMb2FkKCk7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICAgIGlmIChyZXNwLm9wcy5sZW5ndGggPiAwKSB7XG4gICAgICAgIHRoaXMuYXBwbHlPcHMocmVzcC5vcHMpO1xuICAgICAgICB0aGlzLmN1cnNvciA9IHJlc3AuY3Vyc29yO1xuICAgICAgICBpZiAocmVzcC5nZW5lcmF0aW9uKSB0aGlzLmdlbmVyYXRpb24gPSByZXNwLmdlbmVyYXRpb247XG4gICAgICAgIGxldCBoYXNNb3JlID0gcmVzcC5oYXNNb3JlO1xuICAgICAgICB3aGlsZSAoaGFzTW9yZSkge1xuICAgICAgICAgIGNvbnN0IG5leHQgPSBhd2FpdCB0aGlzLmFwaS5zeW5jKHtcbiAgICAgICAgICAgIGRldmljZTogdGhpcy5kZXZpY2VJZCxcbiAgICAgICAgICAgIGN1cnNvcjogdGhpcy5jdXJzb3IsXG4gICAgICAgICAgICBvcHM6IFtdLFxuICAgICAgICAgICAgZmVhdHVyZXM6IFtcImNsb2NrX3NrZXdcIl0sXG4gICAgICAgICAgfSk7XG4gICAgICAgICAgdGhpcy5hcHBseU9wcyhuZXh0Lm9wcyk7XG4gICAgICAgICAgdGhpcy5jdXJzb3IgPSBuZXh0LmN1cnNvcjtcbiAgICAgICAgICBoYXNNb3JlID0gbmV4dC5oYXNNb3JlO1xuICAgICAgICB9XG4gICAgICAgIHRoaXMubm90aWZ5TGlzdGVuZXJzKCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICB0aGlzLmN1cnNvciA9IHJlc3AuY3Vyc29yO1xuICAgICAgfVxuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gV2lsbCByZXRyeSBvbiBuZXh0IHBvbGwgb3IgU1NFIGV2ZW50XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBjb25uZWN0U1NFKCkge1xuICAgIGlmICghdGhpcy5hcGkuY29uZmlndXJlZCkgcmV0dXJuO1xuXG4gICAgdGhpcy5zc2VBYm9ydD8uYWJvcnQoKTtcbiAgICBjb25zdCBhYm9ydCA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgICB0aGlzLnNzZUFib3J0ID0gYWJvcnQ7XG5cbiAgICBjb25zdCB1cmwgPSB0aGlzLmFwaS5zc2VVcmwodGhpcy5kZXZpY2VJZCk7XG5cbiAgICB0aGlzLnN0YXJ0U1NFKHVybCwgYWJvcnQuc2lnbmFsKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgc3RhcnRTU0UodXJsOiBzdHJpbmcsIHNpZ25hbDogQWJvcnRTaWduYWwpIHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgcmVzcCA9IGF3YWl0IGZldGNoKHVybCwge1xuICAgICAgICBoZWFkZXJzOiB7XG4gICAgICAgICAgQXV0aG9yaXphdGlvbjogdGhpcy5hcGkuYXV0aEhlYWRlcixcbiAgICAgICAgICBBY2NlcHQ6IFwidGV4dC9ldmVudC1zdHJlYW1cIixcbiAgICAgICAgICBcIkNhY2hlLUNvbnRyb2xcIjogXCJuby1jYWNoZVwiLFxuICAgICAgICB9LFxuICAgICAgICBzaWduYWwsXG4gICAgICB9KTtcblxuICAgICAgaWYgKCFyZXNwLm9rIHx8ICFyZXNwLmJvZHkpIHtcbiAgICAgICAgdGhpcy5zc2VDb25uZWN0ZWQgPSBmYWxzZTtcbiAgICAgICAgdGhpcy5zY2hlZHVsZVNTRVJldHJ5KHNpZ25hbCk7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cblxuICAgICAgdGhpcy5zc2VDb25uZWN0ZWQgPSB0cnVlO1xuICAgICAgdGhpcy5yZXRyeURlbGF5ID0gMTAwMDtcblxuICAgICAgY29uc3QgcmVhZGVyID0gcmVzcC5ib2R5LmdldFJlYWRlcigpO1xuICAgICAgY29uc3QgZGVjb2RlciA9IG5ldyBUZXh0RGVjb2RlcigpO1xuICAgICAgbGV0IGJ1ZmZlciA9IFwiXCI7XG5cbiAgICAgIHdoaWxlICh0cnVlKSB7XG4gICAgICAgIGNvbnN0IHsgZG9uZSwgdmFsdWUgfSA9IGF3YWl0IHJlYWRlci5yZWFkKCk7XG4gICAgICAgIGlmIChkb25lIHx8IHNpZ25hbC5hYm9ydGVkKSBicmVhaztcblxuICAgICAgICBidWZmZXIgKz0gZGVjb2Rlci5kZWNvZGUodmFsdWUsIHsgc3RyZWFtOiB0cnVlIH0pO1xuICAgICAgICBjb25zdCBsaW5lcyA9IGJ1ZmZlci5zcGxpdChcIlxcblwiKTtcbiAgICAgICAgYnVmZmVyID0gbGluZXMucG9wKCkgPz8gXCJcIjtcblxuICAgICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgbGluZXMpIHtcbiAgICAgICAgICBpZiAobGluZS5zdGFydHNXaXRoKFwiZXZlbnQ6IG9wc1wiKSB8fCBsaW5lLnN0YXJ0c1dpdGgoXCJkYXRhOiB7XCIpKSB7XG4gICAgICAgICAgICB0aGlzLmRvU3luY0V4Y2hhbmdlKCk7XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIGlmICghc2lnbmFsLmFib3J0ZWQpIHtcbiAgICAgICAgdGhpcy5zc2VDb25uZWN0ZWQgPSBmYWxzZTtcbiAgICAgICAgdGhpcy5zY2hlZHVsZVNTRVJldHJ5KHNpZ25hbCk7XG4gICAgICB9XG4gICAgfSBjYXRjaCB7XG4gICAgICBpZiAoc2lnbmFsLmFib3J0ZWQpIHJldHVybjtcbiAgICAgIHRoaXMuc3NlQ29ubmVjdGVkID0gZmFsc2U7XG4gICAgICB0aGlzLnNjaGVkdWxlU1NFUmV0cnkoc2lnbmFsKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHNjaGVkdWxlU1NFUmV0cnkoc2lnbmFsOiBBYm9ydFNpZ25hbCkge1xuICAgIGNvbnN0IGppdHRlciA9IE1hdGgucmFuZG9tKCkgKiB0aGlzLnJldHJ5RGVsYXkgKiAwLjU7XG4gICAgY29uc3QgZGVsYXkgPSB0aGlzLnJldHJ5RGVsYXkgKyBqaXR0ZXI7XG4gICAgdGhpcy5yZXRyeURlbGF5ID0gTWF0aC5taW4odGhpcy5yZXRyeURlbGF5ICogMiwgdGhpcy5tYXhSZXRyeURlbGF5KTtcbiAgICBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgIGlmICghc2lnbmFsLmFib3J0ZWQpIHtcbiAgICAgICAgdGhpcy5zdGFydFNTRSh0aGlzLmFwaS5zc2VVcmwodGhpcy5kZXZpY2VJZCksIHNpZ25hbCk7XG4gICAgICB9XG4gICAgfSwgZGVsYXkpO1xuICB9XG5cbiAgcHJpdmF0ZSBzY2hlZHVsZVBvbGwoKSB7XG4gICAgaWYgKHRoaXMucG9sbFRpbWVyKSBjbGVhclRpbWVvdXQodGhpcy5wb2xsVGltZXIpO1xuICAgIGNvbnN0IGludGVydmFsID0gdGhpcy5zc2VDb25uZWN0ZWRcbiAgICAgID8gdGhpcy5wb2xsSW50ZXJ2YWxDb25uZWN0ZWRcbiAgICAgIDogdGhpcy5wb2xsSW50ZXJ2YWxEaXNjb25uZWN0ZWQ7XG4gICAgdGhpcy5wb2xsVGltZXIgPSBzZXRUaW1lb3V0KGFzeW5jICgpID0+IHtcbiAgICAgIGF3YWl0IHRoaXMuZG9TeW5jRXhjaGFuZ2UoKTtcbiAgICAgIHRoaXMuc2NoZWR1bGVQb2xsKCk7XG4gICAgfSwgaW50ZXJ2YWwpO1xuICB9XG5cbiAgLy8gLS0tIFdyaXRlIG9wZXJhdGlvbnMgLS0tXG5cbiAgYXN5bmMgcHVzaENyZWF0ZVRhc2sodGFzazogUGFydGlhbDxUYXNrPiAmIHsgdGl0bGU6IHN0cmluZyB9KTogUHJvbWlzZTxUYXNrPiB7XG4gICAgY29uc3QgY3JlYXRlZCA9IGF3YWl0IHRoaXMuYXBpLmNyZWF0ZVRhc2sodGFzayk7XG4gICAgdGhpcy50YXNrcy5zZXQoY3JlYXRlZC5pZCwgY3JlYXRlZCk7XG4gICAgdGhpcy5ub3RpZnlMaXN0ZW5lcnMoKTtcbiAgICByZXR1cm4gY3JlYXRlZDtcbiAgfVxuXG4gIGFzeW5jIHB1c2hDb21wbGV0ZVRhc2soaWQ6IHN0cmluZyk6IFByb21pc2U8dm9pZD4ge1xuICAgIGNvbnN0IHRhc2sgPSB0aGlzLnRhc2tzLmdldChpZCk7XG4gICAgaWYgKCF0YXNrKSByZXR1cm47XG4gICAgY29uc3Qgbm93ID0gRGF0ZS5ub3coKTtcbiAgICBhd2FpdCB0aGlzLmFwaS51cGRhdGVUYXNrKGlkLCB7IGNvbXBsZXRlZF9hdDogbm93IH0pO1xuICAgIHRhc2suY29tcGxldGVkX2F0ID0gbm93O1xuICAgIHRoaXMubm90aWZ5TGlzdGVuZXJzKCk7XG4gIH1cblxuICBhc3luYyBwdXNoUmVvcGVuVGFzayhpZDogc3RyaW5nKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgdGFzayA9IHRoaXMudGFza3MuZ2V0KGlkKTtcbiAgICBpZiAoIXRhc2spIHJldHVybjtcbiAgICBhd2FpdCB0aGlzLmFwaS51cGRhdGVUYXNrKGlkLCB7IGNvbXBsZXRlZF9hdDogbnVsbCB9KTtcbiAgICB0YXNrLmNvbXBsZXRlZF9hdCA9IG51bGw7XG4gICAgdGhpcy5ub3RpZnlMaXN0ZW5lcnMoKTtcbiAgfVxuXG4gIC8vIEhlbHBlcnMgZm9yIGZpbHRlciBldmFsdWF0aW9uXG4gIGdldFByb2plY3ROYW1lKGlkOiBzdHJpbmcgfCBudWxsKTogc3RyaW5nIHwgbnVsbCB7XG4gICAgaWYgKCFpZCkgcmV0dXJuIG51bGw7XG4gICAgcmV0dXJuIHRoaXMucHJvamVjdHMuZ2V0KGlkKT8ubmFtZSA/PyBudWxsO1xuICB9XG5cbiAgZ2V0TGFiZWxOYW1lKGlkOiBzdHJpbmcpOiBzdHJpbmcgfCBudWxsIHtcbiAgICByZXR1cm4gdGhpcy5sYWJlbHMuZ2V0KGlkKT8ubmFtZSA/PyBudWxsO1xuICB9XG5cbiAgZ2V0U2VjdGlvbk5hbWUoaWQ6IHN0cmluZyB8IG51bGwpOiBzdHJpbmcgfCBudWxsIHtcbiAgICBpZiAoIWlkKSByZXR1cm4gbnVsbDtcbiAgICByZXR1cm4gdGhpcy5zZWN0aW9ucy5nZXQoaWQpPy5uYW1lID8/IG51bGw7XG4gIH1cblxuICBnZXRQcm9qZWN0QW5jZXN0b3JzKHByb2plY3RJZDogc3RyaW5nKTogc3RyaW5nW10ge1xuICAgIGNvbnN0IGlkczogc3RyaW5nW10gPSBbcHJvamVjdElkXTtcbiAgICBsZXQgY3VycmVudCA9IHRoaXMucHJvamVjdHMuZ2V0KHByb2plY3RJZCk7XG4gICAgd2hpbGUgKGN1cnJlbnQ/LnBhcmVudF9pZCkge1xuICAgICAgaWRzLnB1c2goY3VycmVudC5wYXJlbnRfaWQpO1xuICAgICAgY3VycmVudCA9IHRoaXMucHJvamVjdHMuZ2V0KGN1cnJlbnQucGFyZW50X2lkKTtcbiAgICB9XG4gICAgcmV0dXJuIGlkcztcbiAgfVxuXG4gIGZpbmRQcm9qZWN0QnlOYW1lKG5hbWU6IHN0cmluZyk6IFByb2plY3QgfCB1bmRlZmluZWQge1xuICAgIGZvciAoY29uc3QgcCBvZiB0aGlzLnByb2plY3RzLnZhbHVlcygpKSB7XG4gICAgICBpZiAocC5uYW1lLnRvTG93ZXJDYXNlKCkgPT09IG5hbWUudG9Mb3dlckNhc2UoKSAmJiAhcC5kZWxldGVkX2F0KSByZXR1cm4gcDtcbiAgICB9XG4gICAgcmV0dXJuIHVuZGVmaW5lZDtcbiAgfVxuXG4gIGZpbmRMYWJlbEJ5TmFtZShuYW1lOiBzdHJpbmcpOiBMYWJlbCB8IHVuZGVmaW5lZCB7XG4gICAgZm9yIChjb25zdCBsIG9mIHRoaXMubGFiZWxzLnZhbHVlcygpKSB7XG4gICAgICBpZiAobC5uYW1lLnRvTG93ZXJDYXNlKCkgPT09IG5hbWUudG9Mb3dlckNhc2UoKSAmJiAhbC5kZWxldGVkX2F0KSByZXR1cm4gbDtcbiAgICB9XG4gICAgcmV0dXJuIHVuZGVmaW5lZDtcbiAgfVxufVxuIiwgImltcG9ydCB7IE1hcmtkb3duUmVuZGVyQ2hpbGQsIHNldEljb24gfSBmcm9tIFwib2JzaWRpYW5cIjtcbmltcG9ydCB0eXBlIHsgVGFzaywgRHVlRGF0ZSB9IGZyb20gXCIuL3R5cGVzXCI7XG5pbXBvcnQgdHlwZSB7IFN5bmNFbmdpbmUgfSBmcm9tIFwiLi9zeW5jXCI7XG5pbXBvcnQgeyBwYXJzZUZpbHRlciwgdHlwZSBGaWx0ZXJOb2RlIH0gZnJvbSBcIi4vZmlsdGVyL3BhcnNlclwiO1xuaW1wb3J0IHsgZXZhbHVhdGVGaWx0ZXIgfSBmcm9tIFwiLi9maWx0ZXIvZXZhbHVhdG9yXCI7XG5pbXBvcnQgeyBleHRyYWN0RGVmYXVsdHMgfSBmcm9tIFwiLi9maWx0ZXIvZGVmYXVsdHNcIjtcbmltcG9ydCB7IHBhcnNlUXVpY2tBZGQgfSBmcm9tIFwiLi9xdWlja2FkZFwiO1xuXG50eXBlIFNvcnRNb2RlID0gXCJwcmlvcml0eVwiIHwgXCJkdWVcIiB8IFwiY3JlYXRlZFwiIHwgXCJ0aXRsZVwiO1xuXG5pbnRlcmZhY2UgQmxvY2tPcHRpb25zIHtcbiAgZmlsdGVyU291cmNlOiBzdHJpbmc7XG4gIHNvcnRNb2RlOiBTb3J0TW9kZSB8IG51bGw7XG4gIGxpbWl0OiBudW1iZXIgfCBudWxsO1xuICBtb3JlOiBudW1iZXIgfCBudWxsO1xuICBzdWJ0YXNrczogYm9vbGVhbjtcbiAgc2VjdGlvbnM6IGJvb2xlYW47XG59XG5cbmZ1bmN0aW9uIHBhcnNlQmxvY2tPcHRpb25zKHNvdXJjZTogc3RyaW5nKTogQmxvY2tPcHRpb25zIHtcbiAgY29uc3QgbGluZXMgPSBzb3VyY2Uuc3BsaXQoXCJcXG5cIik7XG4gIGxldCBzb3J0TW9kZTogU29ydE1vZGUgfCBudWxsID0gbnVsbDtcbiAgbGV0IGxpbWl0OiBudW1iZXIgfCBudWxsID0gbnVsbDtcbiAgbGV0IG1vcmU6IG51bWJlciB8IG51bGwgPSBudWxsO1xuICBsZXQgc3VidGFza3MgPSBmYWxzZTtcbiAgbGV0IHNlY3Rpb25zID0gZmFsc2U7XG4gIGNvbnN0IGZpbHRlckxpbmVzOiBzdHJpbmdbXSA9IFtdO1xuXG4gIGZvciAoY29uc3QgbGluZSBvZiBsaW5lcykge1xuICAgIGNvbnN0IHRyaW1tZWQgPSBsaW5lLnRyaW0oKS50b0xvd2VyQ2FzZSgpO1xuICAgIGlmICh0cmltbWVkID09PSBcInN1YnRhc2tzXCIpIHtcbiAgICAgIHN1YnRhc2tzID0gdHJ1ZTtcbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cbiAgICBpZiAodHJpbW1lZCA9PT0gXCJzZWN0aW9uc1wiKSB7XG4gICAgICBzZWN0aW9ucyA9IHRydWU7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgY29uc3Qgc29ydE1hdGNoID0gbGluZS50cmltKCkubWF0Y2goL15zb3J0OlxccyooLispJC9pKTtcbiAgICBpZiAoc29ydE1hdGNoKSB7XG4gICAgICBjb25zdCB2YWwgPSBzb3J0TWF0Y2hbMV0udHJpbSgpLnRvTG93ZXJDYXNlKCk7XG4gICAgICBpZiAodmFsID09PSBcInByaW9yaXR5XCIgfHwgdmFsID09PSBcImR1ZVwiIHx8IHZhbCA9PT0gXCJjcmVhdGVkXCIgfHwgdmFsID09PSBcInRpdGxlXCIpIHtcbiAgICAgICAgc29ydE1vZGUgPSB2YWw7XG4gICAgICB9XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgY29uc3QgbGltaXRNYXRjaCA9IGxpbmUudHJpbSgpLm1hdGNoKC9ebGltaXQ6XFxzKihcXGQrKSQvaSk7XG4gICAgaWYgKGxpbWl0TWF0Y2gpIHtcbiAgICAgIGxpbWl0ID0gcGFyc2VJbnQobGltaXRNYXRjaFsxXSk7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgY29uc3QgbW9yZU1hdGNoID0gbGluZS50cmltKCkubWF0Y2goL15tb3JlOlxccyooXFxkKykkL2kpO1xuICAgIGlmIChtb3JlTWF0Y2gpIHtcbiAgICAgIG1vcmUgPSBwYXJzZUludChtb3JlTWF0Y2hbMV0pO1xuICAgICAgY29udGludWU7XG4gICAgfVxuICAgIGZpbHRlckxpbmVzLnB1c2gobGluZSk7XG4gIH1cblxuICByZXR1cm4geyBmaWx0ZXJTb3VyY2U6IGZpbHRlckxpbmVzLmpvaW4oXCJcXG5cIikudHJpbSgpLCBzb3J0TW9kZSwgbGltaXQsIG1vcmUsIHN1YnRhc2tzLCBzZWN0aW9ucyB9O1xufVxuXG5jb25zdCBQUklPUklUWV9DU1NfVkFSUzogUmVjb3JkPG51bWJlciwgc3RyaW5nPiA9IHtcbiAgMTogXCJ2YXIoLS1vdC1wMSlcIixcbiAgMjogXCJ2YXIoLS1vdC1wMilcIixcbiAgMzogXCJ2YXIoLS1vdC1wMylcIixcbiAgNDogXCJ2YXIoLS1vdC1wNClcIixcbn07XG5cbmZ1bmN0aW9uIGZvcm1hdER1ZUxhYmVsKGRhdGVTdHI6IHN0cmluZyk6IHN0cmluZyB7XG4gIGNvbnN0IHRvZGF5ID0gbmV3IERhdGUoKTtcbiAgY29uc3QgdG9kYXlTdHIgPSB0b2RheS50b0lTT1N0cmluZygpLnNsaWNlKDAsIDEwKTtcbiAgY29uc3QgdG9tb3Jyb3cgPSBuZXcgRGF0ZSh0b2RheSk7XG4gIHRvbW9ycm93LnNldERhdGUodG9tb3Jyb3cuZ2V0RGF0ZSgpICsgMSk7XG4gIGNvbnN0IHRvbW9ycm93U3RyID0gdG9tb3Jyb3cudG9JU09TdHJpbmcoKS5zbGljZSgwLCAxMCk7XG4gIGNvbnN0IHllc3RlcmRheSA9IG5ldyBEYXRlKHRvZGF5KTtcbiAgeWVzdGVyZGF5LnNldERhdGUoeWVzdGVyZGF5LmdldERhdGUoKSAtIDEpO1xuICBjb25zdCB5ZXN0ZXJkYXlTdHIgPSB5ZXN0ZXJkYXkudG9JU09TdHJpbmcoKS5zbGljZSgwLCAxMCk7XG5cbiAgY29uc3QgbGFuZyA9IG5hdmlnYXRvci5sYW5ndWFnZSA/PyBcImZyLUZSXCI7XG5cbiAgaWYgKGRhdGVTdHIgPT09IHRvZGF5U3RyKSB7XG4gICAgcmV0dXJuIG5ldyBJbnRsLlJlbGF0aXZlVGltZUZvcm1hdChsYW5nLCB7IG51bWVyaWM6IFwiYXV0b1wiIH0pLmZvcm1hdCgwLCBcImRheVwiKTtcbiAgfVxuICBpZiAoZGF0ZVN0ciA9PT0gdG9tb3Jyb3dTdHIpIHtcbiAgICByZXR1cm4gbmV3IEludGwuUmVsYXRpdmVUaW1lRm9ybWF0KGxhbmcsIHsgbnVtZXJpYzogXCJhdXRvXCIgfSkuZm9ybWF0KDEsIFwiZGF5XCIpO1xuICB9XG4gIGlmIChkYXRlU3RyID09PSB5ZXN0ZXJkYXlTdHIpIHtcbiAgICByZXR1cm4gbmV3IEludGwuUmVsYXRpdmVUaW1lRm9ybWF0KGxhbmcsIHsgbnVtZXJpYzogXCJhdXRvXCIgfSkuZm9ybWF0KC0xLCBcImRheVwiKTtcbiAgfVxuXG4gIGNvbnN0IGQgPSBuZXcgRGF0ZShkYXRlU3RyICsgXCJUMDA6MDA6MDBcIik7XG4gIGNvbnN0IGRpZmZEYXlzID0gTWF0aC5yb3VuZCgoZC5nZXRUaW1lKCkgLSB0b2RheS5nZXRUaW1lKCkpIC8gODY0MDAwMDApO1xuICBpZiAoZGlmZkRheXMgPiAwICYmIGRpZmZEYXlzIDw9IDYpIHtcbiAgICByZXR1cm4gZC50b0xvY2FsZURhdGVTdHJpbmcobGFuZywgeyB3ZWVrZGF5OiBcImxvbmdcIiB9KTtcbiAgfVxuXG4gIHJldHVybiBkLnRvTG9jYWxlRGF0ZVN0cmluZyhsYW5nLCB7IGRheTogXCJudW1lcmljXCIsIG1vbnRoOiBcInNob3J0XCIgfSk7XG59XG5cbmV4cG9ydCBjbGFzcyBTaG9ydGNvZGVSZW5kZXJlciBleHRlbmRzIE1hcmtkb3duUmVuZGVyQ2hpbGQge1xuICBwcml2YXRlIGZpbHRlcjogRmlsdGVyTm9kZSB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIHBhcnNlRXJyb3I6IHN0cmluZyB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIHVuc3Vic2NyaWJlOiAoKCkgPT4gdm9pZCkgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBzb3J0TW9kZTogU29ydE1vZGUgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBsaW1pdDogbnVtYmVyIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgbW9yZTogbnVtYmVyIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgc2hvd1N1YnRhc2tzID0gZmFsc2U7XG4gIHByaXZhdGUgc2hvd1NlY3Rpb25zID0gZmFsc2U7XG4gIHByaXZhdGUgdmlzaWJsZUNvdW50ID0gMDtcbiAgcHJpdmF0ZSBzZWN0aW9uVmlzaWJsZUNvdW50czogTWFwPHN0cmluZywgbnVtYmVyPiA9IG5ldyBNYXAoKTtcblxuICBjb25zdHJ1Y3RvcihcbiAgICBjb250YWluZXJFbDogSFRNTEVsZW1lbnQsXG4gICAgcHJpdmF0ZSBzb3VyY2U6IHN0cmluZyxcbiAgICBwcml2YXRlIGVuZ2luZTogU3luY0VuZ2luZSxcbiAgICBwcml2YXRlIHNlcnZlclVybDogc3RyaW5nLFxuICAgIHByaXZhdGUgb25DcmVhdGVUYXNrOiAodGl0bGU6IHN0cmluZywgZGVmYXVsdHM6IHsgcHJvamVjdElkOiBzdHJpbmcgfCBudWxsOyBkdWU6IER1ZURhdGUgfCBudWxsIH0sIGxhYmVscz86IHN0cmluZ1tdLCBwcmlvcml0eT86IG51bWJlciB8IG51bGwpID0+IFByb21pc2U8VGFzayB8IG51bGw+LFxuICAgIHByaXZhdGUgc291cmNlUGF0aDogc3RyaW5nLFxuICAgIHByaXZhdGUgdmF1bHROYW1lOiBzdHJpbmcsXG4gICkge1xuICAgIHN1cGVyKGNvbnRhaW5lckVsKTtcbiAgICB0cnkge1xuICAgICAgY29uc3Qgb3B0cyA9IHBhcnNlQmxvY2tPcHRpb25zKHNvdXJjZSk7XG4gICAgICB0aGlzLnNvcnRNb2RlID0gb3B0cy5zb3J0TW9kZTtcbiAgICAgIHRoaXMubGltaXQgPSBvcHRzLmxpbWl0O1xuICAgICAgdGhpcy5tb3JlID0gb3B0cy5tb3JlO1xuICAgICAgdGhpcy5zaG93U3VidGFza3MgPSBvcHRzLnN1YnRhc2tzO1xuICAgICAgdGhpcy5zaG93U2VjdGlvbnMgPSBvcHRzLnNlY3Rpb25zO1xuICAgICAgdGhpcy52aXNpYmxlQ291bnQgPSB0aGlzLm1vcmUgPz8gMDtcbiAgICAgIHRoaXMuZmlsdGVyID0gcGFyc2VGaWx0ZXIob3B0cy5maWx0ZXJTb3VyY2UpO1xuICAgIH0gY2F0Y2ggKGU6IHVua25vd24pIHtcbiAgICAgIHRoaXMucGFyc2VFcnJvciA9IGUgaW5zdGFuY2VvZiBFcnJvciA/IGUubWVzc2FnZSA6IFN0cmluZyhlKTtcbiAgICB9XG4gIH1cblxuICBvbmxvYWQoKSB7XG4gICAgdGhpcy5yZW5kZXIoKTtcbiAgICBjb25zdCBjYiA9ICgpID0+IHRoaXMucmVuZGVyKCk7XG4gICAgdGhpcy5lbmdpbmUuYWRkTGlzdGVuZXIoY2IpO1xuICAgIHRoaXMudW5zdWJzY3JpYmUgPSAoKSA9PiB0aGlzLmVuZ2luZS5yZW1vdmVMaXN0ZW5lcihjYik7XG4gIH1cblxuICBvbnVubG9hZCgpIHtcbiAgICB0aGlzLnVuc3Vic2NyaWJlPy4oKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyKCkge1xuICAgIGNvbnN0IGVsID0gdGhpcy5jb250YWluZXJFbDtcbiAgICBlbC5lbXB0eSgpO1xuICAgIGVsLmFkZENsYXNzKFwib3BlbnRvZG8tc2hvcnRjb2RlXCIpO1xuICAgIHRyeSB7XG4gICAgICB0aGlzLnJlbmRlcklubmVyKGVsKTtcbiAgICB9IGNhdGNoIChlOiB1bmtub3duKSB7XG4gICAgICBjb25zdCBtc2cgPSBlIGluc3RhbmNlb2YgRXJyb3IgPyBlLm1lc3NhZ2UgOiBTdHJpbmcoZSk7XG4gICAgICBlbC5jcmVhdGVEaXYoeyBjbHM6IFwib3BlbnRvZG8tZXJyb3JcIiwgdGV4dDogYEVycmV1ciBkZSByZW5kdSA6ICR7bXNnfWAgfSk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJJbm5lcihlbDogSFRNTEVsZW1lbnQpIHtcbiAgICBpZiAodGhpcy5wYXJzZUVycm9yKSB7XG4gICAgICBlbC5jcmVhdGVEaXYoeyBjbHM6IFwib3BlbnRvZG8tZXJyb3JcIiwgdGV4dDogYEVycmV1ciBkZSBmaWx0cmUgOiAke3RoaXMucGFyc2VFcnJvcn1gIH0pO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGlmICghdGhpcy5maWx0ZXIpIHJldHVybjtcblxuICAgIGlmICghdGhpcy5lbmdpbmUubG9hZGVkKSB7XG4gICAgICBlbC5jcmVhdGVEaXYoeyBjbHM6IFwib3BlbnRvZG8tbG9hZGluZ1wiLCB0ZXh0OiBcIkNoYXJnZW1lbnRcdTIwMjZcIiB9KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBjb25zdCBhbGxUYXNrcyA9IEFycmF5LmZyb20odGhpcy5lbmdpbmUudGFza3MudmFsdWVzKCkpO1xuICAgIGxldCBtYXRjaGVkID0gZXZhbHVhdGVGaWx0ZXIodGhpcy5maWx0ZXIsIGFsbFRhc2tzLCB0aGlzLmVuZ2luZSk7XG5cbiAgICBtYXRjaGVkID0gbWF0Y2hlZC5maWx0ZXIoKHQpID0+ICF0LnBhcmVudF9pZCk7XG5cbiAgICBpZiAodGhpcy5zaG93U3VidGFza3MpIHtcbiAgICAgIGNvbnN0IG1hdGNoZWRJZHMgPSBuZXcgU2V0KG1hdGNoZWQubWFwKCh0KSA9PiB0LmlkKSk7XG4gICAgICBjb25zdCBzdWJ0YXNrcyA9IGFsbFRhc2tzLmZpbHRlcihcbiAgICAgICAgKHQpID0+IHQucGFyZW50X2lkICYmIG1hdGNoZWRJZHMuaGFzKHQucGFyZW50X2lkKSAmJiAhdC5kZWxldGVkX2F0LFxuICAgICAgKTtcbiAgICAgIG1hdGNoZWQgPSBbLi4ubWF0Y2hlZCwgLi4uc3VidGFza3NdO1xuICAgIH1cblxuICAgIG1hdGNoZWQuc29ydCgoYSwgYikgPT4ge1xuICAgICAgaWYgKGEuY29tcGxldGVkX2F0ICYmICFiLmNvbXBsZXRlZF9hdCkgcmV0dXJuIDE7XG4gICAgICBpZiAoIWEuY29tcGxldGVkX2F0ICYmIGIuY29tcGxldGVkX2F0KSByZXR1cm4gLTE7XG5cbiAgICAgIHN3aXRjaCAodGhpcy5zb3J0TW9kZSkge1xuICAgICAgICBjYXNlIFwiZHVlXCI6XG4gICAgICAgICAgaWYgKGEuZHVlICYmIGIuZHVlKSByZXR1cm4gYS5kdWUuZGF0ZS5sb2NhbGVDb21wYXJlKGIuZHVlLmRhdGUpO1xuICAgICAgICAgIGlmIChhLmR1ZSAmJiAhYi5kdWUpIHJldHVybiAtMTtcbiAgICAgICAgICBpZiAoIWEuZHVlICYmIGIuZHVlKSByZXR1cm4gMTtcbiAgICAgICAgICByZXR1cm4gMDtcbiAgICAgICAgY2FzZSBcImNyZWF0ZWRcIjpcbiAgICAgICAgICByZXR1cm4gYS5jcmVhdGVkX2F0IC0gYi5jcmVhdGVkX2F0O1xuICAgICAgICBjYXNlIFwidGl0bGVcIjpcbiAgICAgICAgICByZXR1cm4gYS50aXRsZS5sb2NhbGVDb21wYXJlKGIudGl0bGUsIFwiZnJcIik7XG4gICAgICAgIGNhc2UgXCJwcmlvcml0eVwiOlxuICAgICAgICBkZWZhdWx0OlxuICAgICAgICAgIGlmICgoYS5wcmlvcml0eSA/PyA0KSAhPT0gKGIucHJpb3JpdHkgPz8gNCkpIHJldHVybiAoYS5wcmlvcml0eSA/PyA0KSAtIChiLnByaW9yaXR5ID8/IDQpO1xuICAgICAgICAgIGlmIChhLmR1ZSAmJiBiLmR1ZSkgcmV0dXJuIGEuZHVlLmRhdGUubG9jYWxlQ29tcGFyZShiLmR1ZS5kYXRlKTtcbiAgICAgICAgICBpZiAoYS5kdWUgJiYgIWIuZHVlKSByZXR1cm4gLTE7XG4gICAgICAgICAgaWYgKCFhLmR1ZSAmJiBiLmR1ZSkgcmV0dXJuIDE7XG4gICAgICAgICAgcmV0dXJuIDA7XG4gICAgICB9XG4gICAgfSk7XG5cbiAgICAvLyBIZWFkZXI6IGNvdW50ICsgcmVmcmVzaFxuICAgIGNvbnN0IGhlYWRlciA9IGVsLmNyZWF0ZURpdih7IGNsczogXCJvdC1oZWFkZXJcIiB9KTtcbiAgICBjb25zdCBvcGVuQ291bnQgPSBtYXRjaGVkLmZpbHRlcigodCkgPT4gIXQuY29tcGxldGVkX2F0KS5sZW5ndGg7XG4gICAgY29uc3QgZG9uZUNvdW50ID0gbWF0Y2hlZC5maWx0ZXIoKHQpID0+IHQuY29tcGxldGVkX2F0KS5sZW5ndGg7XG4gICAgY29uc3QgY291bnRFbCA9IGhlYWRlci5jcmVhdGVTcGFuKHsgY2xzOiBcIm90LWNvdW50XCIgfSk7XG4gICAgbGV0IGNvdW50VGV4dCA9IGAke29wZW5Db3VudH0gdFx1MDBFMmNoZSR7b3BlbkNvdW50ICE9PSAxID8gXCJzXCIgOiBcIlwifWA7XG4gICAgaWYgKGRvbmVDb3VudCA+IDApIGNvdW50VGV4dCArPSBgIFx1MDBCNyAke2RvbmVDb3VudH0gdGVybWluXHUwMEU5ZSR7ZG9uZUNvdW50ICE9PSAxID8gXCJzXCIgOiBcIlwifWA7XG4gICAgY291bnRFbC5zZXRUZXh0KGNvdW50VGV4dCk7XG5cbiAgICBjb25zdCBzZXAgPSBoZWFkZXIuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1oZWFkZXItc2VwXCIsIHRleHQ6IFwiXHUwMEI3XCIgfSk7XG4gICAgY29uc3QgcmVmcmVzaEJ0biA9IGhlYWRlci5jcmVhdGVFbChcImJ1dHRvblwiLCB7IGNsczogXCJvdC1yZWZyZXNoLWJ0blwiIH0pO1xuICAgIHNldEljb24ocmVmcmVzaEJ0biwgXCJyZWZyZXNoLWN3XCIpO1xuICAgIHJlZnJlc2hCdG4uc2V0QXR0cmlidXRlKFwiYXJpYS1sYWJlbFwiLCBcIlJhZnJhXHUwMEVFY2hpclwiKTtcbiAgICByZWZyZXNoQnRuLmFkZEV2ZW50TGlzdGVuZXIoXCJjbGlja1wiLCAoKSA9PiB0aGlzLnJlbmRlcigpKTtcblxuICAgIC8vIE5ldyB0YXNrIGlucHV0XG4gICAgdGhpcy5yZW5kZXJOZXdUYXNrSW5wdXQoZWwpO1xuXG4gICAgLy8gVGFzayBsaXN0XG4gICAgaWYgKG1hdGNoZWQubGVuZ3RoID09PSAwKSB7XG4gICAgICBlbC5jcmVhdGVEaXYoeyBjbHM6IFwib3QtZW1wdHlcIiwgdGV4dDogXCJBdWN1bmUgdFx1MDBFMmNoZSBuZSBjb3JyZXNwb25kIFx1MDBFMCBjZSBmaWx0cmUuXCIgfSk7XG4gICAgfSBlbHNlIGlmICh0aGlzLnNob3dTZWN0aW9ucykge1xuICAgICAgdGhpcy5yZW5kZXJXaXRoU2VjdGlvbnMoZWwsIG1hdGNoZWQpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLnJlbmRlclRhc2tMaXN0KGVsLCBtYXRjaGVkKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHJlbmRlclRhc2tMaXN0KGVsOiBIVE1MRWxlbWVudCwgdGFza3M6IFRhc2tbXSkge1xuICAgIGxldCBkaXNwbGF5VGFza3M6IFRhc2tbXTtcbiAgICBsZXQgc2hvd01vcmVCdG4gPSBmYWxzZTtcblxuICAgIGlmICh0aGlzLmxpbWl0ICE9PSBudWxsKSB7XG4gICAgICBkaXNwbGF5VGFza3MgPSB0YXNrcy5zbGljZSgwLCB0aGlzLmxpbWl0KTtcbiAgICB9IGVsc2UgaWYgKHRoaXMubW9yZSAhPT0gbnVsbCkge1xuICAgICAgaWYgKHRoaXMudmlzaWJsZUNvdW50IDw9IDApIHRoaXMudmlzaWJsZUNvdW50ID0gdGhpcy5tb3JlO1xuICAgICAgZGlzcGxheVRhc2tzID0gdGFza3Muc2xpY2UoMCwgdGhpcy52aXNpYmxlQ291bnQpO1xuICAgICAgc2hvd01vcmVCdG4gPSB0aGlzLnZpc2libGVDb3VudCA8IHRhc2tzLmxlbmd0aDtcbiAgICB9IGVsc2Uge1xuICAgICAgZGlzcGxheVRhc2tzID0gdGFza3M7XG4gICAgfVxuXG4gICAgY29uc3QgbGlzdEVsID0gZWwuY3JlYXRlRGl2KHsgY2xzOiBcIm90LXRhc2stbGlzdFwiIH0pO1xuICAgIHRoaXMucmVuZGVyVGFza0l0ZW1zKGxpc3RFbCwgZGlzcGxheVRhc2tzKTtcblxuICAgIGlmIChzaG93TW9yZUJ0bikge1xuICAgICAgY29uc3QgcmVtYWluaW5nID0gdGFza3MubGVuZ3RoIC0gdGhpcy52aXNpYmxlQ291bnQ7XG4gICAgICBjb25zdCBidG4gPSBlbC5jcmVhdGVFbChcImJ1dHRvblwiLCB7XG4gICAgICAgIGNsczogXCJvdC1tb3JlLWJ0blwiLFxuICAgICAgICB0ZXh0OiBgVm9pciBwbHVzICgke3JlbWFpbmluZ30pYCxcbiAgICAgIH0pO1xuICAgICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoXCJjbGlja1wiLCAoKSA9PiB7XG4gICAgICAgIHRoaXMudmlzaWJsZUNvdW50ICs9IHRoaXMubW9yZSE7XG4gICAgICAgIHRoaXMucmVuZGVyKCk7XG4gICAgICB9KTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHJlbmRlcldpdGhTZWN0aW9ucyhlbDogSFRNTEVsZW1lbnQsIHRhc2tzOiBUYXNrW10pIHtcbiAgICBjb25zdCBzZWN0aW9uTWFwID0gbmV3IE1hcDxzdHJpbmcsIFRhc2tbXT4oKTtcbiAgICBjb25zdCBub1NlY3Rpb246IFRhc2tbXSA9IFtdO1xuICAgIGNvbnN0IHNlY3Rpb25PcmRlcjogc3RyaW5nW10gPSBbXTtcblxuICAgIGZvciAoY29uc3QgdGFzayBvZiB0YXNrcykge1xuICAgICAgaWYgKHRhc2sucGFyZW50X2lkKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IHNpZCA9IHRhc2suc2VjdGlvbl9pZCA/PyBcIlwiO1xuICAgICAgaWYgKCFzaWQpIHtcbiAgICAgICAgbm9TZWN0aW9uLnB1c2godGFzayk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBpZiAoIXNlY3Rpb25NYXAuaGFzKHNpZCkpIHtcbiAgICAgICAgICBzZWN0aW9uTWFwLnNldChzaWQsIFtdKTtcbiAgICAgICAgICBzZWN0aW9uT3JkZXIucHVzaChzaWQpO1xuICAgICAgICB9XG4gICAgICAgIHNlY3Rpb25NYXAuZ2V0KHNpZCkhLnB1c2godGFzayk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgY29uc3Qgc3VidGFza3NCeVBhcmVudCA9IG5ldyBNYXA8c3RyaW5nLCBUYXNrW10+KCk7XG4gICAgaWYgKHRoaXMuc2hvd1N1YnRhc2tzKSB7XG4gICAgICBmb3IgKGNvbnN0IHRhc2sgb2YgdGFza3MpIHtcbiAgICAgICAgaWYgKCF0YXNrLnBhcmVudF9pZCkgY29udGludWU7XG4gICAgICAgIGNvbnN0IGxpc3QgPSBzdWJ0YXNrc0J5UGFyZW50LmdldCh0YXNrLnBhcmVudF9pZCkgPz8gW107XG4gICAgICAgIGxpc3QucHVzaCh0YXNrKTtcbiAgICAgICAgc3VidGFza3NCeVBhcmVudC5zZXQodGFzay5wYXJlbnRfaWQsIGxpc3QpO1xuICAgICAgfVxuICAgIH1cblxuICAgIGlmIChub1NlY3Rpb24ubGVuZ3RoID4gMCkge1xuICAgICAgdGhpcy5yZW5kZXJTZWN0aW9uQmxvY2soZWwsIG51bGwsIG5vU2VjdGlvbiwgc3VidGFza3NCeVBhcmVudCk7XG4gICAgfVxuICAgIGZvciAoY29uc3Qgc2lkIG9mIHNlY3Rpb25PcmRlcikge1xuICAgICAgY29uc3Qgc2VjdGlvblRhc2tzID0gc2VjdGlvbk1hcC5nZXQoc2lkKSE7XG4gICAgICB0aGlzLnJlbmRlclNlY3Rpb25CbG9jayhlbCwgc2lkLCBzZWN0aW9uVGFza3MsIHN1YnRhc2tzQnlQYXJlbnQpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyU2VjdGlvbkJsb2NrKFxuICAgIGVsOiBIVE1MRWxlbWVudCxcbiAgICBzZWN0aW9uSWQ6IHN0cmluZyB8IG51bGwsXG4gICAgdGFza3M6IFRhc2tbXSxcbiAgICBzdWJ0YXNrc0J5UGFyZW50OiBNYXA8c3RyaW5nLCBUYXNrW10+LFxuICApIHtcbiAgICBjb25zdCBzZWN0aW9uS2V5ID0gc2VjdGlvbklkID8/IFwiX19ub25lX19cIjtcbiAgICBjb25zdCBzZWN0aW9uTmFtZSA9IHNlY3Rpb25JZCA/ICh0aGlzLmVuZ2luZS5nZXRTZWN0aW9uTmFtZShzZWN0aW9uSWQpID8/IHNlY3Rpb25JZCkgOiBudWxsO1xuXG4gICAgY29uc3Qgd3JhcHBlciA9IGVsLmNyZWF0ZURpdih7IGNsczogXCJvdC1zZWN0aW9uXCIgfSk7XG5cbiAgICBpZiAoc2VjdGlvbk5hbWUpIHtcbiAgICAgIHdyYXBwZXIuY3JlYXRlRGl2KHsgY2xzOiBcIm90LXNlY3Rpb24taGVhZGVyXCIsIHRleHQ6IHNlY3Rpb25OYW1lIH0pO1xuICAgIH1cblxuICAgIGxldCBkaXNwbGF5VGFza3M6IFRhc2tbXTtcbiAgICBsZXQgc2hvd01vcmVCdG4gPSBmYWxzZTtcblxuICAgIGlmICh0aGlzLmxpbWl0ICE9PSBudWxsKSB7XG4gICAgICBkaXNwbGF5VGFza3MgPSB0YXNrcy5zbGljZSgwLCB0aGlzLmxpbWl0KTtcbiAgICB9IGVsc2UgaWYgKHRoaXMubW9yZSAhPT0gbnVsbCkge1xuICAgICAgY29uc3QgdmlzaWJsZSA9IHRoaXMuc2VjdGlvblZpc2libGVDb3VudHMuZ2V0KHNlY3Rpb25LZXkpID8/IHRoaXMubW9yZTtcbiAgICAgIGRpc3BsYXlUYXNrcyA9IHRhc2tzLnNsaWNlKDAsIHZpc2libGUpO1xuICAgICAgc2hvd01vcmVCdG4gPSB2aXNpYmxlIDwgdGFza3MubGVuZ3RoO1xuICAgIH0gZWxzZSB7XG4gICAgICBkaXNwbGF5VGFza3MgPSB0YXNrcztcbiAgICB9XG5cbiAgICBjb25zdCBsaXN0RWwgPSB3cmFwcGVyLmNyZWF0ZURpdih7IGNsczogXCJvdC10YXNrLWxpc3RcIiB9KTtcblxuICAgIGlmICh0aGlzLnNob3dTdWJ0YXNrcykge1xuICAgICAgZm9yIChjb25zdCB0YXNrIG9mIGRpc3BsYXlUYXNrcykge1xuICAgICAgICBjb25zdCBjaGlsZHJlbiA9IHN1YnRhc2tzQnlQYXJlbnQuZ2V0KHRhc2suaWQpO1xuICAgICAgICB0aGlzLnJlbmRlclRhc2sobGlzdEVsLCB0YXNrLCAwLCBjaGlsZHJlbik7XG4gICAgICAgIGlmIChjaGlsZHJlbikge1xuICAgICAgICAgIGNvbnN0IHN1Ykxpc3QgPSBsaXN0RWwuY3JlYXRlRGl2KHsgY2xzOiBcIm90LXN1YnRhc2stZ3JvdXBcIiB9KTtcbiAgICAgICAgICBmb3IgKGNvbnN0IGNoaWxkIG9mIGNoaWxkcmVuKSB7XG4gICAgICAgICAgICB0aGlzLnJlbmRlclRhc2soc3ViTGlzdCwgY2hpbGQsIDEpO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0gZWxzZSB7XG4gICAgICBmb3IgKGNvbnN0IHRhc2sgb2YgZGlzcGxheVRhc2tzKSB7XG4gICAgICAgIHRoaXMucmVuZGVyVGFzayhsaXN0RWwsIHRhc2ssIDApO1xuICAgICAgfVxuICAgIH1cblxuICAgIGlmIChzaG93TW9yZUJ0bikge1xuICAgICAgY29uc3QgdmlzaWJsZSA9IHRoaXMuc2VjdGlvblZpc2libGVDb3VudHMuZ2V0KHNlY3Rpb25LZXkpID8/IHRoaXMubW9yZSE7XG4gICAgICBjb25zdCByZW1haW5pbmcgPSB0YXNrcy5sZW5ndGggLSB2aXNpYmxlO1xuICAgICAgY29uc3QgYnRuID0gd3JhcHBlci5jcmVhdGVFbChcImJ1dHRvblwiLCB7XG4gICAgICAgIGNsczogXCJvdC1tb3JlLWJ0blwiLFxuICAgICAgICB0ZXh0OiBgVm9pciBwbHVzICgke3JlbWFpbmluZ30pYCxcbiAgICAgIH0pO1xuICAgICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoXCJjbGlja1wiLCAoKSA9PiB7XG4gICAgICAgIGNvbnN0IGN1ciA9IHRoaXMuc2VjdGlvblZpc2libGVDb3VudHMuZ2V0KHNlY3Rpb25LZXkpID8/IHRoaXMubW9yZSE7XG4gICAgICAgIHRoaXMuc2VjdGlvblZpc2libGVDb3VudHMuc2V0KHNlY3Rpb25LZXksIGN1ciArIHRoaXMubW9yZSEpO1xuICAgICAgICB0aGlzLnJlbmRlcigpO1xuICAgICAgfSk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJUYXNrSXRlbXMobGlzdEVsOiBIVE1MRWxlbWVudCwgZGlzcGxheVRhc2tzOiBUYXNrW10pIHtcbiAgICBpZiAodGhpcy5zaG93U3VidGFza3MpIHtcbiAgICAgIGNvbnN0IHBhcmVudElkcyA9IG5ldyBTZXQoZGlzcGxheVRhc2tzLmZpbHRlcigodCkgPT4gIXQucGFyZW50X2lkKS5tYXAoKHQpID0+IHQuaWQpKTtcbiAgICAgIGNvbnN0IGNoaWxkcmVuT2YgPSBuZXcgTWFwPHN0cmluZywgVGFza1tdPigpO1xuICAgICAgY29uc3Qgcm9vdHM6IFRhc2tbXSA9IFtdO1xuICAgICAgZm9yIChjb25zdCB0YXNrIG9mIGRpc3BsYXlUYXNrcykge1xuICAgICAgICBpZiAodGFzay5wYXJlbnRfaWQgJiYgcGFyZW50SWRzLmhhcyh0YXNrLnBhcmVudF9pZCkpIHtcbiAgICAgICAgICBjb25zdCBsaXN0ID0gY2hpbGRyZW5PZi5nZXQodGFzay5wYXJlbnRfaWQpID8/IFtdO1xuICAgICAgICAgIGxpc3QucHVzaCh0YXNrKTtcbiAgICAgICAgICBjaGlsZHJlbk9mLnNldCh0YXNrLnBhcmVudF9pZCwgbGlzdCk7XG4gICAgICAgIH0gZWxzZSBpZiAoIXRhc2sucGFyZW50X2lkKSB7XG4gICAgICAgICAgcm9vdHMucHVzaCh0YXNrKTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICByb290cy5wdXNoKHRhc2spO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICBmb3IgKGNvbnN0IHRhc2sgb2Ygcm9vdHMpIHtcbiAgICAgICAgY29uc3QgY2hpbGRyZW4gPSBjaGlsZHJlbk9mLmdldCh0YXNrLmlkKTtcbiAgICAgICAgdGhpcy5yZW5kZXJUYXNrKGxpc3RFbCwgdGFzaywgMCwgY2hpbGRyZW4pO1xuICAgICAgICBpZiAoY2hpbGRyZW4pIHtcbiAgICAgICAgICBjb25zdCBzdWJMaXN0ID0gbGlzdEVsLmNyZWF0ZURpdih7IGNsczogXCJvdC1zdWJ0YXNrLWdyb3VwXCIgfSk7XG4gICAgICAgICAgZm9yIChjb25zdCBjaGlsZCBvZiBjaGlsZHJlbikge1xuICAgICAgICAgICAgdGhpcy5yZW5kZXJUYXNrKHN1Ykxpc3QsIGNoaWxkLCAxKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9IGVsc2Uge1xuICAgICAgZm9yIChjb25zdCB0YXNrIG9mIGRpc3BsYXlUYXNrcykge1xuICAgICAgICB0aGlzLnJlbmRlclRhc2sobGlzdEVsLCB0YXNrLCAwKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHJlbmRlclRhc2sobGlzdEVsOiBIVE1MRWxlbWVudCwgdGFzazogVGFzaywgZGVwdGggPSAwLCBjaGlsZHJlbj86IFRhc2tbXSwgaXNMYXN0Q2hpbGQgPSBmYWxzZSkge1xuICAgIGNvbnN0IHJvdyA9IGxpc3RFbC5jcmVhdGVEaXYoeyBjbHM6IFwib3QtdGFza1wiIH0pO1xuICAgIGlmIChkZXB0aCA+IDApIHtcbiAgICAgIHJvdy5hZGRDbGFzcyhcIm90LXRhc2stLXN1YnRhc2tcIik7XG4gICAgfVxuICAgIGlmIChjaGlsZHJlbiAmJiBjaGlsZHJlbi5sZW5ndGggPiAwKSB7XG4gICAgICByb3cuYWRkQ2xhc3MoXCJvdC10YXNrLS1oYXMtc3VidGFza3NcIik7XG4gICAgfVxuICAgIGlmICh0YXNrLmNvbXBsZXRlZF9hdCkgcm93LmFkZENsYXNzKFwib3QtdGFzay0tZG9uZVwiKTtcblxuICAgIGNvbnN0IHByaW8gPSB0YXNrLnByaW9yaXR5ID8/IDQ7XG4gICAgY29uc3QgY29sb3IgPSBQUklPUklUWV9DU1NfVkFSU1twcmlvXSA/PyBQUklPUklUWV9DU1NfVkFSU1s0XTtcblxuICAgIC8vIENoZWNrYm94IChyb3VuZCwgY29sb3JlZCBieSBwcmlvcml0eSlcbiAgICBjb25zdCBjaGVja1dyYXAgPSByb3cuY3JlYXRlRGl2KHsgY2xzOiBcIm90LWNoZWNrLXdyYXBcIiB9KTtcbiAgICBjb25zdCBjaGVja0J0biA9IGNoZWNrV3JhcC5jcmVhdGVFbChcImJ1dHRvblwiLCB7IGNsczogXCJvdC1jaGVja1wiIH0pO1xuICAgIGNoZWNrQnRuLnN0eWxlLnNldFByb3BlcnR5KFwiLS1vdC1wcmlvLWNvbG9yXCIsIGNvbG9yKTtcbiAgICBpZiAodGFzay5jb21wbGV0ZWRfYXQpIHtcbiAgICAgIGNoZWNrQnRuLmFkZENsYXNzKFwib3QtY2hlY2stLWRvbmVcIik7XG4gICAgICBzZXRJY29uKGNoZWNrQnRuLCBcImNoZWNrXCIpO1xuICAgIH1cbiAgICBjaGVja0J0bi5hZGRFdmVudExpc3RlbmVyKFwiY2xpY2tcIiwgYXN5bmMgKCkgPT4ge1xuICAgICAgY2hlY2tCdG4uc2V0QXR0cmlidXRlKFwiZGlzYWJsZWRcIiwgXCJ0cnVlXCIpO1xuICAgICAgdHJ5IHtcbiAgICAgICAgaWYgKHRhc2suY29tcGxldGVkX2F0KSB7XG4gICAgICAgICAgYXdhaXQgdGhpcy5lbmdpbmUucHVzaFJlb3BlblRhc2sodGFzay5pZCk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgYXdhaXQgdGhpcy5lbmdpbmUucHVzaENvbXBsZXRlVGFzayh0YXNrLmlkKTtcbiAgICAgICAgfVxuICAgICAgfSBjYXRjaCB7IC8qIHdpbGwgcmVmcmVzaCBvbiBuZXh0IHN5bmMgKi8gfVxuICAgIH0pO1xuXG4gICAgY29uc3QgYm9keSA9IHJvdy5jcmVhdGVEaXYoeyBjbHM6IFwib3QtdGFzay1ib2R5XCIgfSk7XG5cbiAgICAvLyBMaW5lIDE6IHRpdGxlXG4gICAgY29uc3QgdGl0bGVFbCA9IGJvZHkuY3JlYXRlRWwoXCJhXCIsIHtcbiAgICAgIGNsczogXCJvdC10aXRsZVwiLFxuICAgICAgdGV4dDogdGFzay50aXRsZSxcbiAgICAgIGhyZWY6IGAke3RoaXMuc2VydmVyVXJsfS8/dGFzaz0ke2VuY29kZVVSSUNvbXBvbmVudCh0YXNrLmlkKX1gLFxuICAgIH0pO1xuICAgIHRpdGxlRWwuc2V0QXR0cmlidXRlKFwidGFyZ2V0XCIsIFwiX2JsYW5rXCIpO1xuICAgIHRpdGxlRWwuc2V0QXR0cmlidXRlKFwicmVsXCIsIFwibm9vcGVuZXJcIik7XG5cbiAgICAvLyBMaW5lIDI6IG1ldGFkYXRhXG4gICAgY29uc3QgaGFzQ2hpbGRyZW4gPSBjaGlsZHJlbiAmJiBjaGlsZHJlbi5sZW5ndGggPiAwO1xuICAgIGNvbnN0IGhhc01ldGEgPSB0YXNrLmR1ZSB8fCBwcmlvIDwgNCB8fCB0YXNrLnByb2plY3RfaWQgfHwgKHRhc2subGFiZWxzID8/IFtdKS5sZW5ndGggPiAwIHx8IGhhc0NoaWxkcmVuO1xuICAgIGlmIChoYXNNZXRhKSB7XG4gICAgICBjb25zdCBtZXRhID0gYm9keS5jcmVhdGVEaXYoeyBjbHM6IFwib3QtbWV0YVwiIH0pO1xuXG4gICAgICAvLyBEdWUgZGF0ZVxuICAgICAgaWYgKHRhc2suZHVlKSB7XG4gICAgICAgIGNvbnN0IGR1ZUVsID0gbWV0YS5jcmVhdGVTcGFuKHsgY2xzOiBcIm90LWR1ZVwiIH0pO1xuICAgICAgICBjb25zdCB0b2RheSA9IG5ldyBEYXRlKCkudG9JU09TdHJpbmcoKS5zbGljZSgwLCAxMCk7XG4gICAgICAgIGlmICh0YXNrLmR1ZS5kYXRlIDwgdG9kYXkgJiYgIXRhc2suY29tcGxldGVkX2F0KSB7XG4gICAgICAgICAgZHVlRWwuYWRkQ2xhc3MoXCJvdC1kdWUtLW92ZXJkdWVcIik7XG4gICAgICAgIH0gZWxzZSBpZiAodGFzay5kdWUuZGF0ZSA9PT0gdG9kYXkpIHtcbiAgICAgICAgICBkdWVFbC5hZGRDbGFzcyhcIm90LWR1ZS0tdG9kYXlcIik7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgaWNvbiA9IGR1ZUVsLmNyZWF0ZVNwYW4oeyBjbHM6IFwib3QtZHVlLWljb25cIiB9KTtcbiAgICAgICAgc2V0SWNvbihpY29uLCBcImNhbGVuZGFyXCIpO1xuICAgICAgICBjb25zdCBsYWJlbCA9IGZvcm1hdER1ZUxhYmVsKHRhc2suZHVlLmRhdGUpO1xuICAgICAgICBkdWVFbC5jcmVhdGVTcGFuKHsgdGV4dDogdGFzay5kdWUudGltZSA/IGAke2xhYmVsfSAke3Rhc2suZHVlLnRpbWV9YCA6IGxhYmVsIH0pO1xuICAgICAgfVxuXG4gICAgICAvLyBQcmlvcml0eVxuICAgICAgaWYgKHByaW8gPCA0KSB7XG4gICAgICAgIGNvbnN0IHByaW9FbCA9IG1ldGEuY3JlYXRlU3Bhbih7IGNsczogYG90LXByaW8gb3QtcHJpby0tJHtwcmlvfWAgfSk7XG4gICAgICAgIGNvbnN0IHByaW9JY29uID0gcHJpb0VsLmNyZWF0ZVNwYW4oeyBjbHM6IFwib3QtcHJpby1pY29uXCIgfSk7XG4gICAgICAgIHNldEljb24ocHJpb0ljb24sIFwiYmFyLWNoYXJ0LTJcIik7XG4gICAgICAgIHByaW9FbC5jcmVhdGVTcGFuKHsgdGV4dDogYFAke3ByaW99YCB9KTtcbiAgICAgIH1cblxuICAgICAgLy8gUHJvamVjdFxuICAgICAgaWYgKHRhc2sucHJvamVjdF9pZCkge1xuICAgICAgICBjb25zdCBwcm9qTmFtZSA9IHRoaXMuZW5naW5lLmdldFByb2plY3ROYW1lKHRhc2sucHJvamVjdF9pZCk7XG4gICAgICAgIGlmIChwcm9qTmFtZSkge1xuICAgICAgICAgIGNvbnN0IHByb2pFbCA9IG1ldGEuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1wcm9qZWN0XCIgfSk7XG4gICAgICAgICAgY29uc3QgcHJvakljb24gPSBwcm9qRWwuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1wcm9qZWN0LWljb25cIiB9KTtcbiAgICAgICAgICBzZXRJY29uKHByb2pJY29uLCBcImZvbGRlclwiKTtcbiAgICAgICAgICBwcm9qRWwuY3JlYXRlU3Bhbih7IHRleHQ6IHByb2pOYW1lIH0pO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIC8vIFN1YnRhc2sgY291bnRcbiAgICAgIGlmIChoYXNDaGlsZHJlbikge1xuICAgICAgICBjb25zdCBkb25lID0gY2hpbGRyZW4hLmZpbHRlcigoYykgPT4gYy5jb21wbGV0ZWRfYXQpLmxlbmd0aDtcbiAgICAgICAgY29uc3QgdG90YWwgPSBjaGlsZHJlbiEubGVuZ3RoO1xuICAgICAgICBjb25zdCBzdWJFbCA9IG1ldGEuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1zdWJ0YXNrLWNvdW50XCIgfSk7XG4gICAgICAgIGNvbnN0IHN1Ykljb24gPSBzdWJFbC5jcmVhdGVTcGFuKHsgY2xzOiBcIm90LXN1YnRhc2staWNvblwiIH0pO1xuICAgICAgICBzZXRJY29uKHN1Ykljb24sIFwiZ2l0LW1lcmdlXCIpO1xuICAgICAgICBzdWJFbC5jcmVhdGVTcGFuKHsgdGV4dDogYCR7ZG9uZX0vJHt0b3RhbH1gIH0pO1xuICAgICAgfVxuXG4gICAgICAvLyBMYWJlbHNcbiAgICAgIGZvciAoY29uc3QgbGlkIG9mIHRhc2subGFiZWxzID8/IFtdKSB7XG4gICAgICAgIGNvbnN0IGxuYW1lID0gdGhpcy5lbmdpbmUuZ2V0TGFiZWxOYW1lKGxpZCk7XG4gICAgICAgIGlmIChsbmFtZSkge1xuICAgICAgICAgIG1ldGEuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1sYWJlbFwiLCB0ZXh0OiBsbmFtZSB9KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyTmV3VGFza0lucHV0KGVsOiBIVE1MRWxlbWVudCkge1xuICAgIGNvbnN0IHJvdyA9IGVsLmNyZWF0ZURpdih7IGNsczogXCJvdC1uZXctdGFza1wiIH0pO1xuXG4gICAgY29uc3QgcGx1c0ljb24gPSByb3cuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1uZXctcGx1c1wiIH0pO1xuICAgIHNldEljb24ocGx1c0ljb24sIFwicGx1c1wiKTtcblxuICAgIGNvbnN0IGlucHV0ID0gcm93LmNyZWF0ZUVsKFwiaW5wdXRcIiwge1xuICAgICAgdHlwZTogXCJ0ZXh0XCIsXG4gICAgICBjbHM6IFwib3QtbmV3LWlucHV0XCIsXG4gICAgICBwbGFjZWhvbGRlcjogXCJBam91dGVyIHVuZSB0XHUwMEUyY2hlXHUyMDI2XCIsXG4gICAgfSk7XG5cbiAgICBpbnB1dC5hZGRFdmVudExpc3RlbmVyKFwia2V5ZG93blwiLCBhc3luYyAoZTogS2V5Ym9hcmRFdmVudCkgPT4ge1xuICAgICAgaWYgKGUua2V5ID09PSBcIkVudGVyXCIgJiYgaW5wdXQudmFsdWUudHJpbSgpKSB7XG4gICAgICAgIGlucHV0LmRpc2FibGVkID0gdHJ1ZTtcblxuICAgICAgICBjb25zdCBxYSA9IHBhcnNlUXVpY2tBZGQoaW5wdXQudmFsdWUudHJpbSgpLCB0aGlzLmVuZ2luZSk7XG5cbiAgICAgICAgY29uc3QgZmlsdGVyRGVmYXVsdHMgPSB0aGlzLmZpbHRlclxuICAgICAgICAgID8gZXh0cmFjdERlZmF1bHRzKHRoaXMuZmlsdGVyLCB0aGlzLmVuZ2luZSlcbiAgICAgICAgICA6IHsgcHJvamVjdElkOiBudWxsLCBkdWU6IG51bGwgfTtcblxuICAgICAgICBjb25zdCBtZXJnZWQgPSB7XG4gICAgICAgICAgcHJvamVjdElkOiBxYS5wcm9qZWN0SWQgPz8gZmlsdGVyRGVmYXVsdHMucHJvamVjdElkLFxuICAgICAgICAgIGR1ZTogcWEuZHVlID8/IGZpbHRlckRlZmF1bHRzLmR1ZSxcbiAgICAgICAgfTtcblxuICAgICAgICBjb25zdCBjcmVhdGVkID0gYXdhaXQgdGhpcy5vbkNyZWF0ZVRhc2soXG4gICAgICAgICAgcWEudGl0bGUsXG4gICAgICAgICAgbWVyZ2VkLFxuICAgICAgICAgIHFhLmxhYmVscyxcbiAgICAgICAgICBxYS5wcmlvcml0eSxcbiAgICAgICAgKTtcbiAgICAgICAgaWYgKGNyZWF0ZWQpIHtcbiAgICAgICAgICBpbnB1dC52YWx1ZSA9IFwiXCI7XG4gICAgICAgIH1cbiAgICAgICAgaW5wdXQuZGlzYWJsZWQgPSBmYWxzZTtcbiAgICAgICAgaW5wdXQuZm9jdXMoKTtcbiAgICAgIH1cbiAgICB9KTtcbiAgfVxufVxuIiwgImV4cG9ydCB0eXBlIEZpbHRlck5vZGUgPVxuICB8IHsgdHlwZTogXCJhbmRcIjsgbGVmdDogRmlsdGVyTm9kZTsgcmlnaHQ6IEZpbHRlck5vZGUgfVxuICB8IHsgdHlwZTogXCJvclwiOyBsZWZ0OiBGaWx0ZXJOb2RlOyByaWdodDogRmlsdGVyTm9kZSB9XG4gIHwgeyB0eXBlOiBcIm5vdFwiOyBjaGlsZDogRmlsdGVyTm9kZSB9XG4gIHwgeyB0eXBlOiBcInByb2plY3RcIjsgbmFtZTogc3RyaW5nOyByZWN1cnNpdmU6IGJvb2xlYW4gfVxuICB8IHsgdHlwZTogXCJsYWJlbFwiOyBuYW1lOiBzdHJpbmcgfVxuICB8IHsgdHlwZTogXCJwcmlvcml0eVwiOyB2YWx1ZTogbnVtYmVyIH1cbiAgfCB7IHR5cGU6IFwiY29tcGFyaXNvblwiOyBmaWVsZDogc3RyaW5nOyBvcDogQ29tcGFyZU9wOyB2YWx1ZTogRGF0ZVZhbHVlIH1cbiAgfCB7IHR5cGU6IFwia2V5d29yZFwiOyBuYW1lOiBzdHJpbmcgfVxuICB8IHsgdHlwZTogXCJzZWFyY2hcIjsgZmllbGQ6IFwidGl0bGVcIiB8IFwibm90ZXNcIiB8IFwiYm90aFwiOyB0ZXh0OiBzdHJpbmcgfVxuICB8IHsgdHlwZTogXCJzZWN0aW9uXCI7IG5hbWU6IHN0cmluZyB9XG4gIHwgeyB0eXBlOiBcImVuZXJneVwiOyB2YWx1ZTogXCJkZWVwXCIgfCBcIm1lZGl1bVwiIHwgXCJsb3dcIiB9XG4gIHwgeyB0eXBlOiBcIm5vRmllbGRcIjsgZmllbGQ6IHN0cmluZyB9O1xuXG5leHBvcnQgdHlwZSBDb21wYXJlT3AgPSBcIjxcIiB8IFwiPD1cIiB8IFwiPVwiIHwgXCI+PVwiIHwgXCI+XCIgfCBcImJlZm9yZVwiIHwgXCJhZnRlclwiO1xuXG5leHBvcnQgdHlwZSBEYXRlVmFsdWUgPVxuICB8IHsga2luZDogXCJyZWxhdGl2ZVwiOyBuYW1lOiBzdHJpbmcgfSAvLyB0b2RheSwgdG9tb3Jyb3csIHllc3RlcmRheSwgd2Vla2RheVxuICB8IHsga2luZDogXCJhYnNvbHV0ZVwiOyBkYXRlOiBzdHJpbmcgfSAvLyBZWVlZLU1NLUREXG4gIHwgeyBraW5kOiBcIm9mZnNldFwiOyBkYXlzOiBudW1iZXI7IGRpcmVjdGlvbjogXCJmdXR1cmVcIiB8IFwicGFzdFwiIH0gLy8gTiBkYXlzLCBOIGRheXMgYWdvXG4gIHwgeyBraW5kOiBcInBlcmlvZFwiOyBuYW1lOiBzdHJpbmcgfTsgLy8gdGhpcyB3ZWVrLCBsYXN0IG1vbnRoLCBldGMuXG5cbmNvbnN0IEtFWVdPUkRTID0gbmV3IFNldChbXG4gIFwib3ZlcmR1ZVwiLCBcInRvZGF5XCIsIFwidG9tb3Jyb3dcIiwgXCJubyBkYXRlXCIsIFwibm8gdGltZVwiLCBcIm5vIGRlYWRsaW5lXCIsXG4gIFwibm8gc3RhcnRcIiwgXCJubyBwcm9qZWN0XCIsIFwibm8gbGFiZWxzXCIsIFwic29tZWRheVwiLCBcImRlZmVycmVkXCIsIFwiZXZlbmluZ1wiLFxuICBcIm1vcm5pbmdcIiwgXCJhZnRlcm5vb25cIiwgXCJibG9ja2VkXCIsIFwidW5ibG9ja2VkXCIsIFwiYXZhaWxhYmxlXCIsIFwiaGFiaXRcIixcbiAgXCJyZWN1cnJpbmdcIiwgXCJzdWJ0YXNrXCIsIFwiY29tcGxldGVkXCIsIFwib3BlblwiLFxuXSk7XG5cbmNvbnN0IENPTVBBUkVfRklFTERTID0gbmV3IFNldChbXCJkdWVcIiwgXCJjcmVhdGVkXCIsIFwiZGVhZGxpbmVcIiwgXCJzdGFydFwiLCBcImNvbXBsZXRlZFwiXSk7XG5jb25zdCBDT01QQVJFX09QUyA9IG5ldyBTZXQoW1wiPFwiLCBcIjw9XCIsIFwiPVwiLCBcIj49XCIsIFwiPlwiLCBcImJlZm9yZVwiLCBcImFmdGVyXCJdKTtcblxuY29uc3QgV0VFS0RBWVMgPSBuZXcgU2V0KFtcbiAgXCJtb25kYXlcIiwgXCJ0dWVzZGF5XCIsIFwid2VkbmVzZGF5XCIsIFwidGh1cnNkYXlcIiwgXCJmcmlkYXlcIiwgXCJzYXR1cmRheVwiLCBcInN1bmRheVwiLFxuXSk7XG5cbmNsYXNzIFBhcnNlRXJyb3IgZXh0ZW5kcyBFcnJvciB7XG4gIGNvbnN0cnVjdG9yKFxuICAgIG1lc3NhZ2U6IHN0cmluZyxcbiAgICBwdWJsaWMgcG9zaXRpb246IG51bWJlcixcbiAgKSB7XG4gICAgc3VwZXIobWVzc2FnZSk7XG4gICAgdGhpcy5uYW1lID0gXCJQYXJzZUVycm9yXCI7XG4gIH1cbn1cblxuY2xhc3MgVG9rZW5TdHJlYW0ge1xuICBwb3MgPSAwO1xuXG4gIGNvbnN0cnVjdG9yKHByaXZhdGUgaW5wdXQ6IHN0cmluZykge31cblxuICBza2lwV2hpdGVzcGFjZSgpIHtcbiAgICB3aGlsZSAodGhpcy5wb3MgPCB0aGlzLmlucHV0Lmxlbmd0aCAmJiAvXFxzLy50ZXN0KHRoaXMuaW5wdXRbdGhpcy5wb3NdKSkge1xuICAgICAgdGhpcy5wb3MrKztcbiAgICB9XG4gIH1cblxuICBwZWVrKCk6IHN0cmluZyB8IHVuZGVmaW5lZCB7XG4gICAgdGhpcy5za2lwV2hpdGVzcGFjZSgpO1xuICAgIHJldHVybiB0aGlzLmlucHV0W3RoaXMucG9zXTtcbiAgfVxuXG4gIG1hdGNoKHM6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgIHRoaXMuc2tpcFdoaXRlc3BhY2UoKTtcbiAgICBpZiAodGhpcy5pbnB1dC5zdWJzdHJpbmcodGhpcy5wb3MsIHRoaXMucG9zICsgcy5sZW5ndGgpLnRvTG93ZXJDYXNlKCkgPT09IHMudG9Mb3dlckNhc2UoKSkge1xuICAgICAgdGhpcy5wb3MgKz0gcy5sZW5ndGg7XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgbWF0Y2hXb3JkKHdvcmQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgIHRoaXMuc2tpcFdoaXRlc3BhY2UoKTtcbiAgICBjb25zdCByZW1haW5pbmcgPSB0aGlzLmlucHV0LnN1YnN0cmluZyh0aGlzLnBvcykudG9Mb3dlckNhc2UoKTtcbiAgICBpZiAocmVtYWluaW5nLnN0YXJ0c1dpdGgod29yZC50b0xvd2VyQ2FzZSgpKSkge1xuICAgICAgY29uc3QgbmV4dENoYXIgPSB0aGlzLmlucHV0W3RoaXMucG9zICsgd29yZC5sZW5ndGhdO1xuICAgICAgaWYgKCFuZXh0Q2hhciB8fCAvW1xccyZ8ISgpPTw+XS8udGVzdChuZXh0Q2hhcikpIHtcbiAgICAgICAgdGhpcy5wb3MgKz0gd29yZC5sZW5ndGg7XG4gICAgICAgIHJldHVybiB0cnVlO1xuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gZmFsc2U7XG4gIH1cblxuICByZWFkTmFtZSgpOiBzdHJpbmcge1xuICAgIHRoaXMuc2tpcFdoaXRlc3BhY2UoKTtcbiAgICBpZiAodGhpcy5wb3MgPCB0aGlzLmlucHV0Lmxlbmd0aCAmJiB0aGlzLmlucHV0W3RoaXMucG9zXSA9PT0gJ1wiJykge1xuICAgICAgcmV0dXJuIHRoaXMucmVhZFF1b3RlZE5hbWUoKTtcbiAgICB9XG4gICAgY29uc3Qgc3RhcnQgPSB0aGlzLnBvcztcbiAgICB3aGlsZSAodGhpcy5wb3MgPCB0aGlzLmlucHV0Lmxlbmd0aCAmJiAhL1tcXHNcIiZ8ISgpPTw+XS8udGVzdCh0aGlzLmlucHV0W3RoaXMucG9zXSkpIHtcbiAgICAgIHRoaXMucG9zKys7XG4gICAgfVxuICAgIGlmICh0aGlzLnBvcyA9PT0gc3RhcnQpIHtcbiAgICAgIHRocm93IG5ldyBQYXJzZUVycm9yKFwiRXhwZWN0ZWQgYSBuYW1lXCIsIHRoaXMucG9zICsgMSk7XG4gICAgfVxuICAgIHJldHVybiB0aGlzLmlucHV0LnN1YnN0cmluZyhzdGFydCwgdGhpcy5wb3MpO1xuICB9XG5cbiAgcHJpdmF0ZSByZWFkUXVvdGVkTmFtZSgpOiBzdHJpbmcge1xuICAgIHRoaXMucG9zKys7IC8vIHNraXAgb3BlbmluZyBxdW90ZVxuICAgIGxldCByZXN1bHQgPSBcIlwiO1xuICAgIHdoaWxlICh0aGlzLnBvcyA8IHRoaXMuaW5wdXQubGVuZ3RoKSB7XG4gICAgICBjb25zdCBjaCA9IHRoaXMuaW5wdXRbdGhpcy5wb3NdO1xuICAgICAgaWYgKGNoID09PSBcIlxcXFxcIikge1xuICAgICAgICB0aGlzLnBvcysrO1xuICAgICAgICBpZiAodGhpcy5wb3MgPCB0aGlzLmlucHV0Lmxlbmd0aCkge1xuICAgICAgICAgIHJlc3VsdCArPSB0aGlzLmlucHV0W3RoaXMucG9zXTtcbiAgICAgICAgICB0aGlzLnBvcysrO1xuICAgICAgICB9XG4gICAgICB9IGVsc2UgaWYgKGNoID09PSAnXCInKSB7XG4gICAgICAgIHRoaXMucG9zKys7XG4gICAgICAgIHJldHVybiByZXN1bHQ7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICByZXN1bHQgKz0gY2g7XG4gICAgICAgIHRoaXMucG9zKys7XG4gICAgICB9XG4gICAgfVxuICAgIHRocm93IG5ldyBQYXJzZUVycm9yKFwiVW50ZXJtaW5hdGVkIHF1b3RlZCBuYW1lXCIsIHRoaXMucG9zICsgMSk7XG4gIH1cblxuICBhdEVuZCgpOiBib29sZWFuIHtcbiAgICB0aGlzLnNraXBXaGl0ZXNwYWNlKCk7XG4gICAgcmV0dXJuIHRoaXMucG9zID49IHRoaXMuaW5wdXQubGVuZ3RoO1xuICB9XG5cbiAgcmVtYWluaW5nKCk6IHN0cmluZyB7XG4gICAgcmV0dXJuIHRoaXMuaW5wdXQuc3Vic3RyaW5nKHRoaXMucG9zKTtcbiAgfVxufVxuXG5leHBvcnQgZnVuY3Rpb24gcGFyc2VGaWx0ZXIoaW5wdXQ6IHN0cmluZyk6IEZpbHRlck5vZGUge1xuICBjb25zdCBzdHJlYW0gPSBuZXcgVG9rZW5TdHJlYW0oaW5wdXQudHJpbSgpKTtcbiAgY29uc3Qgbm9kZSA9IHBhcnNlT3Ioc3RyZWFtKTtcbiAgaWYgKCFzdHJlYW0uYXRFbmQoKSkge1xuICAgIHRocm93IG5ldyBQYXJzZUVycm9yKGBVbmV4cGVjdGVkIHRleHQgYXQgcG9zaXRpb24gJHtzdHJlYW0ucG9zICsgMX1gLCBzdHJlYW0ucG9zICsgMSk7XG4gIH1cbiAgcmV0dXJuIG5vZGU7XG59XG5cbmZ1bmN0aW9uIHBhcnNlT3IoczogVG9rZW5TdHJlYW0pOiBGaWx0ZXJOb2RlIHtcbiAgbGV0IGxlZnQgPSBwYXJzZUFuZChzKTtcbiAgd2hpbGUgKHMubWF0Y2goXCJ8XCIpKSB7XG4gICAgY29uc3QgcmlnaHQgPSBwYXJzZUFuZChzKTtcbiAgICBsZWZ0ID0geyB0eXBlOiBcIm9yXCIsIGxlZnQsIHJpZ2h0IH07XG4gIH1cbiAgcmV0dXJuIGxlZnQ7XG59XG5cbmZ1bmN0aW9uIHBhcnNlQW5kKHM6IFRva2VuU3RyZWFtKTogRmlsdGVyTm9kZSB7XG4gIGxldCBsZWZ0ID0gcGFyc2VVbmFyeShzKTtcbiAgd2hpbGUgKHMubWF0Y2goXCImXCIpKSB7XG4gICAgY29uc3QgcmlnaHQgPSBwYXJzZVVuYXJ5KHMpO1xuICAgIGxlZnQgPSB7IHR5cGU6IFwiYW5kXCIsIGxlZnQsIHJpZ2h0IH07XG4gIH1cbiAgcmV0dXJuIGxlZnQ7XG59XG5cbmZ1bmN0aW9uIHBhcnNlVW5hcnkoczogVG9rZW5TdHJlYW0pOiBGaWx0ZXJOb2RlIHtcbiAgaWYgKHMubWF0Y2goXCIhXCIpKSB7XG4gICAgY29uc3QgY2hpbGQgPSBwYXJzZVVuYXJ5KHMpO1xuICAgIHJldHVybiB7IHR5cGU6IFwibm90XCIsIGNoaWxkIH07XG4gIH1cbiAgaWYgKHMubWF0Y2goXCIoXCIpKSB7XG4gICAgY29uc3Qgbm9kZSA9IHBhcnNlT3Iocyk7XG4gICAgaWYgKCFzLm1hdGNoKFwiKVwiKSkge1xuICAgICAgdGhyb3cgbmV3IFBhcnNlRXJyb3IoXCJFeHBlY3RlZCBjbG9zaW5nIHBhcmVudGhlc2lzXCIsIHMucG9zICsgMSk7XG4gICAgfVxuICAgIHJldHVybiBub2RlO1xuICB9XG4gIHJldHVybiBwYXJzZUF0b20ocyk7XG59XG5cbmZ1bmN0aW9uIHBhcnNlQXRvbShzOiBUb2tlblN0cmVhbSk6IEZpbHRlck5vZGUge1xuICBzLnNraXBXaGl0ZXNwYWNlKCk7XG5cbiAgLy8gVHdvLXdvcmQga2V5d29yZHM6IFwibm8gZGF0ZVwiLCBcIm5vIHRpbWVcIiwgZXRjLlxuICBmb3IgKGNvbnN0IGt3IG9mIEtFWVdPUkRTKSB7XG4gICAgaWYgKGt3LmluY2x1ZGVzKFwiIFwiKSAmJiBzLm1hdGNoV29yZChrdykpIHtcbiAgICAgIGlmIChrdy5zdGFydHNXaXRoKFwibm8gXCIpKSB7XG4gICAgICAgIHJldHVybiB7IHR5cGU6IFwibm9GaWVsZFwiLCBmaWVsZDoga3cuc3Vic3RyaW5nKDMpIH07XG4gICAgICB9XG4gICAgICByZXR1cm4geyB0eXBlOiBcImtleXdvcmRcIiwgbmFtZToga3cgfTtcbiAgICB9XG4gIH1cblxuICAvLyBTaW5nbGUtd29yZCBrZXl3b3Jkc1xuICBmb3IgKGNvbnN0IGt3IG9mIEtFWVdPUkRTKSB7XG4gICAgaWYgKCFrdy5pbmNsdWRlcyhcIiBcIikgJiYgcy5tYXRjaFdvcmQoa3cpKSB7XG4gICAgICByZXR1cm4geyB0eXBlOiBcImtleXdvcmRcIiwgbmFtZToga3cgfTtcbiAgICB9XG4gIH1cblxuICAvLyBzZWFyY2g6IC8gbm90ZXM6XG4gIGlmIChzLm1hdGNoV29yZChcInNlYXJjaDpcIikpIHtcbiAgICBjb25zdCB0ZXh0ID0gcy5yZWFkTmFtZSgpO1xuICAgIHJldHVybiB7IHR5cGU6IFwic2VhcmNoXCIsIGZpZWxkOiBcImJvdGhcIiwgdGV4dCB9O1xuICB9XG4gIGlmIChzLm1hdGNoV29yZChcIm5vdGVzOlwiKSkge1xuICAgIGNvbnN0IHRleHQgPSBzLnJlYWROYW1lKCk7XG4gICAgcmV0dXJuIHsgdHlwZTogXCJzZWFyY2hcIiwgZmllbGQ6IFwibm90ZXNcIiwgdGV4dCB9O1xuICB9XG5cbiAgLy8gZW5lcmd5OlxuICBpZiAocy5tYXRjaFdvcmQoXCJlbmVyZ3k6XCIpKSB7XG4gICAgY29uc3QgdmFsID0gcy5yZWFkTmFtZSgpLnRvTG93ZXJDYXNlKCk7XG4gICAgaWYgKHZhbCA9PT0gXCJkZWVwXCIgfHwgdmFsID09PSBcIm1lZGl1bVwiIHx8IHZhbCA9PT0gXCJsb3dcIikge1xuICAgICAgcmV0dXJuIHsgdHlwZTogXCJlbmVyZ3lcIiwgdmFsdWU6IHZhbCB9O1xuICAgIH1cbiAgICB0aHJvdyBuZXcgUGFyc2VFcnJvcihgSW52YWxpZCBlbmVyZ3kgdmFsdWU6ICR7dmFsfWAsIHMucG9zICsgMSk7XG4gIH1cblxuICAvLyBzZWN0aW9uOlxuICBpZiAocy5tYXRjaFdvcmQoXCJzZWN0aW9uOlwiKSkge1xuICAgIGNvbnN0IG5hbWUgPSBzLnJlYWROYW1lKCk7XG4gICAgcmV0dXJuIHsgdHlwZTogXCJzZWN0aW9uXCIsIG5hbWUgfTtcbiAgfVxuXG4gIC8vIERhdGUgZmllbGQgY29tcGFyaXNvbnM6IGR1ZSwgY3JlYXRlZCwgZGVhZGxpbmUsIHN0YXJ0LCBjb21wbGV0ZWRcbiAgZm9yIChjb25zdCBmaWVsZCBvZiBDT01QQVJFX0ZJRUxEUykge1xuICAgIGNvbnN0IHNhdmVkUG9zID0gcy5wb3M7XG4gICAgaWYgKHMubWF0Y2hXb3JkKGZpZWxkKSkge1xuICAgICAgcy5za2lwV2hpdGVzcGFjZSgpO1xuICAgICAgY29uc3Qgb3AgPSB0cnlSZWFkT3Aocyk7XG4gICAgICBpZiAob3ApIHtcbiAgICAgICAgY29uc3QgdmFsdWUgPSByZWFkRGF0ZVZhbHVlKHMpO1xuICAgICAgICByZXR1cm4geyB0eXBlOiBcImNvbXBhcmlzb25cIiwgZmllbGQsIG9wLCB2YWx1ZSB9O1xuICAgICAgfVxuICAgICAgLy8gTm90IGEgY29tcGFyaXNvbiwgcmVzdG9yZSBwb3NpdGlvblxuICAgICAgcy5wb3MgPSBzYXZlZFBvcztcbiAgICB9XG4gIH1cblxuICAvLyAjIyBwcm9qZWN0IChyZWN1cnNpdmUpXG4gIGlmIChzLm1hdGNoKFwiIyNcIikpIHtcbiAgICBjb25zdCBuYW1lID0gcy5yZWFkTmFtZSgpO1xuICAgIHJldHVybiB7IHR5cGU6IFwicHJvamVjdFwiLCBuYW1lLCByZWN1cnNpdmU6IHRydWUgfTtcbiAgfVxuXG4gIC8vICMgcHJvamVjdFxuICBpZiAocy5tYXRjaChcIiNcIikpIHtcbiAgICBjb25zdCBuYW1lID0gcy5yZWFkTmFtZSgpO1xuICAgIHJldHVybiB7IHR5cGU6IFwicHJvamVjdFwiLCBuYW1lLCByZWN1cnNpdmU6IGZhbHNlIH07XG4gIH1cblxuICAvLyBAIGxhYmVsXG4gIGlmIChzLm1hdGNoKFwiQFwiKSkge1xuICAgIGNvbnN0IG5hbWUgPSBzLnJlYWROYW1lKCk7XG4gICAgcmV0dXJuIHsgdHlwZTogXCJsYWJlbFwiLCBuYW1lIH07XG4gIH1cblxuICAvLyBwMS1wNFxuICBmb3IgKGxldCBpID0gMTsgaSA8PSA0OyBpKyspIHtcbiAgICBpZiAocy5tYXRjaFdvcmQoYHAke2l9YCkpIHtcbiAgICAgIHJldHVybiB7IHR5cGU6IFwicHJpb3JpdHlcIiwgdmFsdWU6IGkgfTtcbiAgICB9XG4gIH1cblxuICB0aHJvdyBuZXcgUGFyc2VFcnJvcihgVW5rbm93biB0ZXJtIGF0IHBvc2l0aW9uICR7cy5wb3MgKyAxfWAsIHMucG9zICsgMSk7XG59XG5cbmZ1bmN0aW9uIHRyeVJlYWRPcChzOiBUb2tlblN0cmVhbSk6IENvbXBhcmVPcCB8IG51bGwge1xuICBzLnNraXBXaGl0ZXNwYWNlKCk7XG4gIGlmIChzLm1hdGNoKFwiPD1cIikpIHJldHVybiBcIjw9XCI7XG4gIGlmIChzLm1hdGNoKFwiPj1cIikpIHJldHVybiBcIj49XCI7XG4gIGlmIChzLm1hdGNoKFwiPFwiKSkgcmV0dXJuIFwiPFwiO1xuICBpZiAocy5tYXRjaChcIj5cIikpIHJldHVybiBcIj5cIjtcbiAgaWYgKHMubWF0Y2goXCI9XCIpKSByZXR1cm4gXCI9XCI7XG4gIGlmIChzLm1hdGNoV29yZChcImJlZm9yZVwiKSkgcmV0dXJuIFwiYmVmb3JlXCI7XG4gIGlmIChzLm1hdGNoV29yZChcImFmdGVyXCIpKSByZXR1cm4gXCJhZnRlclwiO1xuICByZXR1cm4gbnVsbDtcbn1cblxuZnVuY3Rpb24gcmVhZERhdGVWYWx1ZShzOiBUb2tlblN0cmVhbSk6IERhdGVWYWx1ZSB7XG4gIHMuc2tpcFdoaXRlc3BhY2UoKTtcblxuICBpZiAocy5tYXRjaFdvcmQoXCJ0b2RheVwiKSkgcmV0dXJuIHsga2luZDogXCJyZWxhdGl2ZVwiLCBuYW1lOiBcInRvZGF5XCIgfTtcbiAgaWYgKHMubWF0Y2hXb3JkKFwidG9tb3Jyb3dcIikpIHJldHVybiB7IGtpbmQ6IFwicmVsYXRpdmVcIiwgbmFtZTogXCJ0b21vcnJvd1wiIH07XG4gIGlmIChzLm1hdGNoV29yZChcInllc3RlcmRheVwiKSkgcmV0dXJuIHsga2luZDogXCJyZWxhdGl2ZVwiLCBuYW1lOiBcInllc3RlcmRheVwiIH07XG5cbiAgLy8gUGVyaW9kczogdGhpcy9sYXN0L25leHQgd2Vlay9tb250aC9xdWFydGVyXG4gIGZvciAoY29uc3QgcHJlZml4IG9mIFtcInRoaXNcIiwgXCJsYXN0XCIsIFwibmV4dFwiXSkge1xuICAgIGlmIChzLm1hdGNoV29yZChwcmVmaXgpKSB7XG4gICAgICBzLnNraXBXaGl0ZXNwYWNlKCk7XG4gICAgICBmb3IgKGNvbnN0IHVuaXQgb2YgW1wid2Vla1wiLCBcIm1vbnRoXCIsIFwicXVhcnRlclwiXSkge1xuICAgICAgICBpZiAocy5tYXRjaFdvcmQodW5pdCkpIHtcbiAgICAgICAgICByZXR1cm4geyBraW5kOiBcInBlcmlvZFwiLCBuYW1lOiBgJHtwcmVmaXh9ICR7dW5pdH1gIH07XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHRocm93IG5ldyBQYXJzZUVycm9yKGBFeHBlY3RlZCB3ZWVrLCBtb250aCwgb3IgcXVhcnRlciBhZnRlciBcIiR7cHJlZml4fVwiYCwgcy5wb3MgKyAxKTtcbiAgICB9XG4gIH1cblxuICAvLyBOIGRheXMgLyBOIGRheXMgYWdvIC8gTiB3ZWVrcyBhZ28gLyBOIG1vbnRocyBhZ29cbiAgY29uc3Qgc2F2ZWRQb3MgPSBzLnBvcztcbiAgY29uc3QgbnVtU3RyID0gcmVhZE51bWJlcihzKTtcbiAgaWYgKG51bVN0ciAhPT0gbnVsbCkge1xuICAgIHMuc2tpcFdoaXRlc3BhY2UoKTtcbiAgICBpZiAocy5tYXRjaFdvcmQoXCJkYXlzXCIpKSB7XG4gICAgICBzLnNraXBXaGl0ZXNwYWNlKCk7XG4gICAgICBpZiAocy5tYXRjaFdvcmQoXCJhZ29cIikpIHtcbiAgICAgICAgcmV0dXJuIHsga2luZDogXCJvZmZzZXRcIiwgZGF5czogcGFyc2VJbnQobnVtU3RyKSwgZGlyZWN0aW9uOiBcInBhc3RcIiB9O1xuICAgICAgfVxuICAgICAgcmV0dXJuIHsga2luZDogXCJvZmZzZXRcIiwgZGF5czogcGFyc2VJbnQobnVtU3RyKSwgZGlyZWN0aW9uOiBcImZ1dHVyZVwiIH07XG4gICAgfVxuICAgIC8vIE5vdCBhIHJlY29nbml6ZWQgb2Zmc2V0LCB0cnkgYXMgZGF0ZVxuICAgIHMucG9zID0gc2F2ZWRQb3M7XG4gIH1cblxuICAvLyBERC9NTS9ZWVlZXG4gIGNvbnN0IGRteSA9IHMucmVtYWluaW5nKCkubWF0Y2goL14oXFxkezJ9KVxcLyhcXGR7Mn0pXFwvKFxcZHs0fSkvKTtcbiAgaWYgKGRteSkge1xuICAgIHMucG9zICs9IGRteVswXS5sZW5ndGg7XG4gICAgcmV0dXJuIHsga2luZDogXCJhYnNvbHV0ZVwiLCBkYXRlOiBgJHtkbXlbM119LSR7ZG15WzJdfS0ke2RteVsxXX1gIH07XG4gIH1cblxuICAvLyBZWVlZLU1NLUREXG4gIGNvbnN0IGRhdGVNYXRjaCA9IHMucmVtYWluaW5nKCkubWF0Y2goL14oXFxkezR9LVxcZHsyfS1cXGR7Mn0pLyk7XG4gIGlmIChkYXRlTWF0Y2gpIHtcbiAgICBzLnBvcyArPSBkYXRlTWF0Y2hbMV0ubGVuZ3RoO1xuICAgIHJldHVybiB7IGtpbmQ6IFwiYWJzb2x1dGVcIiwgZGF0ZTogZGF0ZU1hdGNoWzFdIH07XG4gIH1cblxuICAvLyBXZWVrZGF5IG5hbWVzXG4gIGZvciAoY29uc3QgZGF5IG9mIFdFRUtEQVlTKSB7XG4gICAgaWYgKHMubWF0Y2hXb3JkKGRheSkpIHtcbiAgICAgIHJldHVybiB7IGtpbmQ6IFwicmVsYXRpdmVcIiwgbmFtZTogZGF5IH07XG4gICAgfVxuICB9XG5cbiAgLy8gWVlZWS1Xd3cgKHdlZWspXG4gIGNvbnN0IHdlZWtNYXRjaCA9IHMucmVtYWluaW5nKCkubWF0Y2goL14oXFxkezR9LVdcXGR7Mn0pL2kpO1xuICBpZiAod2Vla01hdGNoKSB7XG4gICAgcy5wb3MgKz0gd2Vla01hdGNoWzFdLmxlbmd0aDtcbiAgICByZXR1cm4geyBraW5kOiBcInBlcmlvZFwiLCBuYW1lOiB3ZWVrTWF0Y2hbMV0gfTtcbiAgfVxuXG4gIC8vIFlZWVktTU0gKG1vbnRoKVxuICBjb25zdCBtb250aE1hdGNoID0gcy5yZW1haW5pbmcoKS5tYXRjaCgvXihcXGR7NH0tXFxkezJ9KSg/IVxcZCkvKTtcbiAgaWYgKG1vbnRoTWF0Y2gpIHtcbiAgICBzLnBvcyArPSBtb250aE1hdGNoWzFdLmxlbmd0aDtcbiAgICByZXR1cm4geyBraW5kOiBcInBlcmlvZFwiLCBuYW1lOiBtb250aE1hdGNoWzFdIH07XG4gIH1cblxuICB0aHJvdyBuZXcgUGFyc2VFcnJvcihgRXhwZWN0ZWQgYSBkYXRlIHZhbHVlIGF0IHBvc2l0aW9uICR7cy5wb3MgKyAxfWAsIHMucG9zICsgMSk7XG59XG5cbmZ1bmN0aW9uIHJlYWROdW1iZXIoczogVG9rZW5TdHJlYW0pOiBzdHJpbmcgfCBudWxsIHtcbiAgcy5za2lwV2hpdGVzcGFjZSgpO1xuICBjb25zdCBtYXRjaCA9IHMucmVtYWluaW5nKCkubWF0Y2goL14oXFxkKykvKTtcbiAgaWYgKG1hdGNoKSB7XG4gICAgcy5wb3MgKz0gbWF0Y2hbMV0ubGVuZ3RoO1xuICAgIHJldHVybiBtYXRjaFsxXTtcbiAgfVxuICByZXR1cm4gbnVsbDtcbn1cbiIsICJpbXBvcnQgdHlwZSB7IEZpbHRlck5vZGUsIENvbXBhcmVPcCwgRGF0ZVZhbHVlIH0gZnJvbSBcIi4vcGFyc2VyXCI7XG5pbXBvcnQgdHlwZSB7IFRhc2sgfSBmcm9tIFwiLi4vdHlwZXNcIjtcbmltcG9ydCB0eXBlIHsgU3luY0VuZ2luZSB9IGZyb20gXCIuLi9zeW5jXCI7XG5cbmV4cG9ydCBmdW5jdGlvbiBldmFsdWF0ZUZpbHRlcihcbiAgZmlsdGVyOiBGaWx0ZXJOb2RlLFxuICB0YXNrczogVGFza1tdLFxuICBlbmdpbmU6IFN5bmNFbmdpbmUsXG4pOiBUYXNrW10ge1xuICBjb25zdCBpbmNsdWRlQ29tcGxldGVkID0gZmlsdGVyTWVudGlvbnNDb21wbGV0ZWQoZmlsdGVyKTtcbiAgcmV0dXJuIHRhc2tzLmZpbHRlcigodGFzaykgPT4ge1xuICAgIGlmICh0YXNrLmRlbGV0ZWRfYXQpIHJldHVybiBmYWxzZTtcbiAgICBpZiAoIWluY2x1ZGVDb21wbGV0ZWQgJiYgdGFzay5jb21wbGV0ZWRfYXQpIHJldHVybiBmYWxzZTtcbiAgICBjb25zdCBwcm9qID0gZW5naW5lLnByb2plY3RzLmdldCh0YXNrLnByb2plY3RfaWQgPz8gXCJcIik7XG4gICAgaWYgKHByb2o/LmFyY2hpdmVkKSByZXR1cm4gZmFsc2U7XG4gICAgcmV0dXJuIGV2YWxOb2RlKGZpbHRlciwgdGFzaywgZW5naW5lKTtcbiAgfSk7XG59XG5cbmZ1bmN0aW9uIGZpbHRlck1lbnRpb25zQ29tcGxldGVkKG5vZGU6IEZpbHRlck5vZGUpOiBib29sZWFuIHtcbiAgc3dpdGNoIChub2RlLnR5cGUpIHtcbiAgICBjYXNlIFwia2V5d29yZFwiOlxuICAgICAgcmV0dXJuIG5vZGUubmFtZSA9PT0gXCJjb21wbGV0ZWRcIiB8fCBub2RlLm5hbWUgPT09IFwib3BlblwiO1xuICAgIGNhc2UgXCJjb21wYXJpc29uXCI6XG4gICAgICByZXR1cm4gbm9kZS5maWVsZCA9PT0gXCJjb21wbGV0ZWRcIjtcbiAgICBjYXNlIFwiYW5kXCI6XG4gICAgY2FzZSBcIm9yXCI6XG4gICAgICByZXR1cm4gZmlsdGVyTWVudGlvbnNDb21wbGV0ZWQobm9kZS5sZWZ0KSB8fCBmaWx0ZXJNZW50aW9uc0NvbXBsZXRlZChub2RlLnJpZ2h0KTtcbiAgICBjYXNlIFwibm90XCI6XG4gICAgICByZXR1cm4gZmlsdGVyTWVudGlvbnNDb21wbGV0ZWQobm9kZS5jaGlsZCk7XG4gICAgZGVmYXVsdDpcbiAgICAgIHJldHVybiBmYWxzZTtcbiAgfVxufVxuXG5mdW5jdGlvbiBldmFsTm9kZShub2RlOiBGaWx0ZXJOb2RlLCB0YXNrOiBUYXNrLCBlbmdpbmU6IFN5bmNFbmdpbmUpOiBib29sZWFuIHtcbiAgc3dpdGNoIChub2RlLnR5cGUpIHtcbiAgICBjYXNlIFwiYW5kXCI6XG4gICAgICByZXR1cm4gZXZhbE5vZGUobm9kZS5sZWZ0LCB0YXNrLCBlbmdpbmUpICYmIGV2YWxOb2RlKG5vZGUucmlnaHQsIHRhc2ssIGVuZ2luZSk7XG4gICAgY2FzZSBcIm9yXCI6XG4gICAgICByZXR1cm4gZXZhbE5vZGUobm9kZS5sZWZ0LCB0YXNrLCBlbmdpbmUpIHx8IGV2YWxOb2RlKG5vZGUucmlnaHQsIHRhc2ssIGVuZ2luZSk7XG4gICAgY2FzZSBcIm5vdFwiOlxuICAgICAgcmV0dXJuICFldmFsTm9kZShub2RlLmNoaWxkLCB0YXNrLCBlbmdpbmUpO1xuXG4gICAgY2FzZSBcInByb2plY3RcIjoge1xuICAgICAgaWYgKCF0YXNrLnByb2plY3RfaWQpIHJldHVybiBmYWxzZTtcbiAgICAgIGlmIChub2RlLnJlY3Vyc2l2ZSkge1xuICAgICAgICBjb25zdCBhbmNlc3RvcnMgPSBlbmdpbmUuZ2V0UHJvamVjdEFuY2VzdG9ycyh0YXNrLnByb2plY3RfaWQpO1xuICAgICAgICByZXR1cm4gYW5jZXN0b3JzLnNvbWUoKGlkKSA9PiB7XG4gICAgICAgICAgY29uc3QgcCA9IGVuZ2luZS5wcm9qZWN0cy5nZXQoaWQpO1xuICAgICAgICAgIHJldHVybiBwICYmIG1hdGNoV2lsZGNhcmQobm9kZS5uYW1lLCBwLm5hbWUpO1xuICAgICAgICB9KTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHByb2ogPSBlbmdpbmUucHJvamVjdHMuZ2V0KHRhc2sucHJvamVjdF9pZCk7XG4gICAgICByZXR1cm4gcHJvaiA/IG1hdGNoV2lsZGNhcmQobm9kZS5uYW1lLCBwcm9qLm5hbWUpIDogZmFsc2U7XG4gICAgfVxuXG4gICAgY2FzZSBcImxhYmVsXCI6IHtcbiAgICAgIHJldHVybiAodGFzay5sYWJlbHMgPz8gW10pLnNvbWUoKGxpZCkgPT4ge1xuICAgICAgICBjb25zdCBsID0gZW5naW5lLmxhYmVscy5nZXQobGlkKTtcbiAgICAgICAgcmV0dXJuIGwgPyBtYXRjaFdpbGRjYXJkKG5vZGUubmFtZSwgbC5uYW1lKSA6IGZhbHNlO1xuICAgICAgfSk7XG4gICAgfVxuXG4gICAgY2FzZSBcInByaW9yaXR5XCI6XG4gICAgICByZXR1cm4gKHRhc2sucHJpb3JpdHkgPz8gNCkgPT09IG5vZGUudmFsdWU7XG5cbiAgICBjYXNlIFwiY29tcGFyaXNvblwiOlxuICAgICAgcmV0dXJuIGV2YWxDb21wYXJpc29uKG5vZGUuZmllbGQsIG5vZGUub3AsIG5vZGUudmFsdWUsIHRhc2spO1xuXG4gICAgY2FzZSBcImtleXdvcmRcIjpcbiAgICAgIHJldHVybiBldmFsS2V5d29yZChub2RlLm5hbWUsIHRhc2spO1xuXG4gICAgY2FzZSBcIm5vRmllbGRcIjpcbiAgICAgIHJldHVybiBldmFsTm9GaWVsZChub2RlLmZpZWxkLCB0YXNrKTtcblxuICAgIGNhc2UgXCJzZWFyY2hcIjpcbiAgICAgIHJldHVybiBldmFsU2VhcmNoKG5vZGUuZmllbGQsIG5vZGUudGV4dCwgdGFzayk7XG5cbiAgICBjYXNlIFwic2VjdGlvblwiOiB7XG4gICAgICBpZiAoIXRhc2suc2VjdGlvbl9pZCkgcmV0dXJuIGZhbHNlO1xuICAgICAgY29uc3Qgc2VjID0gZW5naW5lLnNlY3Rpb25zLmdldCh0YXNrLnNlY3Rpb25faWQpO1xuICAgICAgcmV0dXJuIHNlYyA/IG1hdGNoV2lsZGNhcmQobm9kZS5uYW1lLCBzZWMubmFtZSkgOiBmYWxzZTtcbiAgICB9XG5cbiAgICBjYXNlIFwiZW5lcmd5XCI6XG4gICAgICByZXR1cm4gdGFzay5lbmVyZ3kgPT09IG5vZGUudmFsdWU7XG5cbiAgICBkZWZhdWx0OlxuICAgICAgcmV0dXJuIGZhbHNlO1xuICB9XG59XG5cbmZ1bmN0aW9uIG1hdGNoV2lsZGNhcmQocGF0dGVybjogc3RyaW5nLCB2YWx1ZTogc3RyaW5nKTogYm9vbGVhbiB7XG4gIGlmICghcGF0dGVybi5pbmNsdWRlcyhcIipcIikpIHtcbiAgICByZXR1cm4gcGF0dGVybi50b0xvd2VyQ2FzZSgpID09PSB2YWx1ZS50b0xvd2VyQ2FzZSgpO1xuICB9XG4gIGNvbnN0IHJlZ2V4ID0gbmV3IFJlZ0V4cChcbiAgICBcIl5cIiArXG4gICAgICBwYXR0ZXJuXG4gICAgICAgIC5zcGxpdCgvKFxcXFxcXCp8XFwqKS8pXG4gICAgICAgIC5tYXAoKHBhcnQpID0+IHtcbiAgICAgICAgICBpZiAocGFydCA9PT0gXCIqXCIpIHJldHVybiBcIi4qXCI7XG4gICAgICAgICAgaWYgKHBhcnQgPT09IFwiXFxcXCpcIikgcmV0dXJuIFwiXFxcXCpcIjtcbiAgICAgICAgICByZXR1cm4gZXNjYXBlUmVnZXgocGFydCk7XG4gICAgICAgIH0pXG4gICAgICAgIC5qb2luKFwiXCIpICtcbiAgICAgIFwiJFwiLFxuICAgIFwiaVwiLFxuICApO1xuICByZXR1cm4gcmVnZXgudGVzdCh2YWx1ZSk7XG59XG5cbmZ1bmN0aW9uIGVzY2FwZVJlZ2V4KHM6IHN0cmluZyk6IHN0cmluZyB7XG4gIHJldHVybiBzLnJlcGxhY2UoL1suKis/XiR7fSgpfFtcXF1cXFxcXS9nLCBcIlxcXFwkJlwiKTtcbn1cblxuZnVuY3Rpb24gZXZhbENvbXBhcmlzb24oZmllbGQ6IHN0cmluZywgb3A6IENvbXBhcmVPcCwgdmFsdWU6IERhdGVWYWx1ZSwgdGFzazogVGFzayk6IGJvb2xlYW4ge1xuICBjb25zdCB0YXNrRGF0ZSA9IGdldFRhc2tEYXRlU3RyKGZpZWxkLCB0YXNrKTtcbiAgaWYgKCF0YXNrRGF0ZSkgcmV0dXJuIGZhbHNlO1xuXG4gIGNvbnN0IHJlc29sdmVkID0gcmVzb2x2ZURhdGVWYWx1ZSh2YWx1ZSk7XG4gIGlmICghcmVzb2x2ZWQpIHJldHVybiBmYWxzZTtcblxuICBpZiAocmVzb2x2ZWQudHlwZSA9PT0gXCJyYW5nZVwiKSB7XG4gICAgcmV0dXJuIGV2YWxSYW5nZUNvbXBhcmlzb24ob3AsIHRhc2tEYXRlLCByZXNvbHZlZC5zdGFydCwgcmVzb2x2ZWQuZW5kKTtcbiAgfVxuXG4gIGNvbnN0IGNtcCA9IGNvbXBhcmVEYXRlcyh0YXNrRGF0ZSwgcmVzb2x2ZWQuZGF0ZSk7XG5cbiAgc3dpdGNoIChvcCkge1xuICAgIGNhc2UgXCI8XCI6XG4gICAgY2FzZSBcImJlZm9yZVwiOlxuICAgICAgcmV0dXJuIGNtcCA8IDA7XG4gICAgY2FzZSBcIjw9XCI6XG4gICAgICByZXR1cm4gY21wIDw9IDA7XG4gICAgY2FzZSBcIj1cIjpcbiAgICAgIHJldHVybiBjbXAgPT09IDA7XG4gICAgY2FzZSBcIj49XCI6XG4gICAgICByZXR1cm4gY21wID49IDA7XG4gICAgY2FzZSBcIj5cIjpcbiAgICBjYXNlIFwiYWZ0ZXJcIjpcbiAgICAgIHJldHVybiBjbXAgPiAwO1xuICB9XG59XG5cbmZ1bmN0aW9uIGV2YWxSYW5nZUNvbXBhcmlzb24oXG4gIG9wOiBDb21wYXJlT3AsXG4gIHRhc2tEYXRlOiBzdHJpbmcsXG4gIHN0YXJ0OiBzdHJpbmcsXG4gIGVuZDogc3RyaW5nLFxuKTogYm9vbGVhbiB7XG4gIHN3aXRjaCAob3ApIHtcbiAgICBjYXNlIFwiPVwiOlxuICAgICAgcmV0dXJuIGNvbXBhcmVEYXRlcyh0YXNrRGF0ZSwgc3RhcnQpID49IDAgJiYgY29tcGFyZURhdGVzKHRhc2tEYXRlLCBlbmQpIDw9IDA7XG4gICAgY2FzZSBcIjxcIjpcbiAgICBjYXNlIFwiYmVmb3JlXCI6XG4gICAgICByZXR1cm4gY29tcGFyZURhdGVzKHRhc2tEYXRlLCBzdGFydCkgPCAwO1xuICAgIGNhc2UgXCI8PVwiOlxuICAgICAgcmV0dXJuIGNvbXBhcmVEYXRlcyh0YXNrRGF0ZSwgZW5kKSA8PSAwO1xuICAgIGNhc2UgXCI+XCI6XG4gICAgY2FzZSBcImFmdGVyXCI6XG4gICAgICByZXR1cm4gY29tcGFyZURhdGVzKHRhc2tEYXRlLCBlbmQpID4gMDtcbiAgICBjYXNlIFwiPj1cIjpcbiAgICAgIHJldHVybiBjb21wYXJlRGF0ZXModGFza0RhdGUsIHN0YXJ0KSA+PSAwO1xuICB9XG59XG5cbmZ1bmN0aW9uIGdldFRhc2tEYXRlU3RyKGZpZWxkOiBzdHJpbmcsIHRhc2s6IFRhc2spOiBzdHJpbmcgfCBudWxsIHtcbiAgc3dpdGNoIChmaWVsZCkge1xuICAgIGNhc2UgXCJkdWVcIjpcbiAgICAgIHJldHVybiB0YXNrLmR1ZT8uZGF0ZSA/PyBudWxsO1xuICAgIGNhc2UgXCJkZWFkbGluZVwiOlxuICAgICAgcmV0dXJuIHRhc2suZGVhZGxpbmUgPz8gbnVsbDtcbiAgICBjYXNlIFwic3RhcnRcIjpcbiAgICAgIHJldHVybiB0YXNrLnN0YXJ0ID09PSBcInNvbWVkYXlcIiA/IG51bGwgOiAodGFzay5zdGFydCA/PyBudWxsKTtcbiAgICBjYXNlIFwiY3JlYXRlZFwiOlxuICAgICAgcmV0dXJuIG1zVG9EYXRlKHRhc2suY3JlYXRlZF9hdCk7XG4gICAgY2FzZSBcImNvbXBsZXRlZFwiOlxuICAgICAgcmV0dXJuIHRhc2suY29tcGxldGVkX2F0ID8gbXNUb0RhdGUodGFzay5jb21wbGV0ZWRfYXQpIDogbnVsbDtcbiAgfVxuICByZXR1cm4gbnVsbDtcbn1cblxuZnVuY3Rpb24gbXNUb0RhdGUobXM6IG51bWJlcik6IHN0cmluZyB7XG4gIGNvbnN0IGQgPSBuZXcgRGF0ZShtcyk7XG4gIHJldHVybiBgJHtkLmdldEZ1bGxZZWFyKCl9LSR7U3RyaW5nKGQuZ2V0TW9udGgoKSArIDEpLnBhZFN0YXJ0KDIsIFwiMFwiKX0tJHtTdHJpbmcoZC5nZXREYXRlKCkpLnBhZFN0YXJ0KDIsIFwiMFwiKX1gO1xufVxuXG5mdW5jdGlvbiB0b2RheVN0cigpOiBzdHJpbmcge1xuICByZXR1cm4gbXNUb0RhdGUoRGF0ZS5ub3coKSk7XG59XG5cbmZ1bmN0aW9uIGFkZERheXMoZGF0ZVN0cjogc3RyaW5nLCBuOiBudW1iZXIpOiBzdHJpbmcge1xuICBjb25zdCBkID0gbmV3IERhdGUoZGF0ZVN0ciArIFwiVDAwOjAwOjAwXCIpO1xuICBkLnNldERhdGUoZC5nZXREYXRlKCkgKyBuKTtcbiAgcmV0dXJuIG1zVG9EYXRlKGQuZ2V0VGltZSgpKTtcbn1cblxudHlwZSBSZXNvbHZlZERhdGUgPVxuICB8IHsgdHlwZTogXCJzaW5nbGVcIjsgZGF0ZTogc3RyaW5nIH1cbiAgfCB7IHR5cGU6IFwicmFuZ2VcIjsgc3RhcnQ6IHN0cmluZzsgZW5kOiBzdHJpbmcgfTtcblxuZnVuY3Rpb24gcmVzb2x2ZURhdGVWYWx1ZSh2YWx1ZTogRGF0ZVZhbHVlKTogUmVzb2x2ZWREYXRlIHwgbnVsbCB7XG4gIHN3aXRjaCAodmFsdWUua2luZCkge1xuICAgIGNhc2UgXCJyZWxhdGl2ZVwiOiB7XG4gICAgICBjb25zdCB0b2RheSA9IHRvZGF5U3RyKCk7XG4gICAgICBpZiAodmFsdWUubmFtZSA9PT0gXCJ0b2RheVwiKSByZXR1cm4geyB0eXBlOiBcInNpbmdsZVwiLCBkYXRlOiB0b2RheSB9O1xuICAgICAgaWYgKHZhbHVlLm5hbWUgPT09IFwidG9tb3Jyb3dcIikgcmV0dXJuIHsgdHlwZTogXCJzaW5nbGVcIiwgZGF0ZTogYWRkRGF5cyh0b2RheSwgMSkgfTtcbiAgICAgIGlmICh2YWx1ZS5uYW1lID09PSBcInllc3RlcmRheVwiKSByZXR1cm4geyB0eXBlOiBcInNpbmdsZVwiLCBkYXRlOiBhZGREYXlzKHRvZGF5LCAtMSkgfTtcbiAgICAgIC8vIFdlZWtkYXk6IG5leHQgb2NjdXJyZW5jZSBpbmNsdWRpbmcgdG9kYXlcbiAgICAgIGNvbnN0IGRheUluZGV4ID0gd2Vla2RheUluZGV4KHZhbHVlLm5hbWUpO1xuICAgICAgaWYgKGRheUluZGV4ID49IDApIHtcbiAgICAgICAgY29uc3Qgbm93ID0gbmV3IERhdGUoKTtcbiAgICAgICAgY29uc3QgY3VycmVudERheSA9IG5vdy5nZXREYXkoKTtcbiAgICAgICAgY29uc3Qgbm9ybWFsaXplZEN1cnJlbnQgPSBjdXJyZW50RGF5ID09PSAwID8gNyA6IGN1cnJlbnREYXk7XG4gICAgICAgIGNvbnN0IG5vcm1hbGl6ZWRUYXJnZXQgPSBkYXlJbmRleCA9PT0gMCA/IDcgOiBkYXlJbmRleDtcbiAgICAgICAgbGV0IGRpZmYgPSBub3JtYWxpemVkVGFyZ2V0IC0gbm9ybWFsaXplZEN1cnJlbnQ7XG4gICAgICAgIGlmIChkaWZmIDwgMCkgZGlmZiArPSA3O1xuICAgICAgICByZXR1cm4geyB0eXBlOiBcInNpbmdsZVwiLCBkYXRlOiBhZGREYXlzKHRvZGF5LCBkaWZmKSB9O1xuICAgICAgfVxuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuXG4gICAgY2FzZSBcImFic29sdXRlXCI6XG4gICAgICByZXR1cm4geyB0eXBlOiBcInNpbmdsZVwiLCBkYXRlOiB2YWx1ZS5kYXRlIH07XG5cbiAgICBjYXNlIFwib2Zmc2V0XCI6IHtcbiAgICAgIGNvbnN0IHRvZGF5ID0gdG9kYXlTdHIoKTtcbiAgICAgIGNvbnN0IGRheXMgPSB2YWx1ZS5kaXJlY3Rpb24gPT09IFwicGFzdFwiID8gLXZhbHVlLmRheXMgOiB2YWx1ZS5kYXlzO1xuICAgICAgcmV0dXJuIHsgdHlwZTogXCJzaW5nbGVcIiwgZGF0ZTogYWRkRGF5cyh0b2RheSwgZGF5cykgfTtcbiAgICB9XG5cbiAgICBjYXNlIFwicGVyaW9kXCI6XG4gICAgICByZXR1cm4gcmVzb2x2ZVBlcmlvZCh2YWx1ZS5uYW1lKTtcbiAgfVxufVxuXG5mdW5jdGlvbiByZXNvbHZlUGVyaW9kKG5hbWU6IHN0cmluZyk6IFJlc29sdmVkRGF0ZSB8IG51bGwge1xuICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpO1xuICBjb25zdCBsb3dlciA9IG5hbWUudG9Mb3dlckNhc2UoKTtcblxuICBpZiAobG93ZXIuc3RhcnRzV2l0aChcInRoaXMgXCIpIHx8IGxvd2VyLnN0YXJ0c1dpdGgoXCJsYXN0IFwiKSB8fCBsb3dlci5zdGFydHNXaXRoKFwibmV4dCBcIikpIHtcbiAgICBjb25zdCBbcHJlZml4LCB1bml0XSA9IGxvd2VyLnNwbGl0KFwiIFwiKTtcbiAgICBjb25zdCBvZmZzZXQgPSBwcmVmaXggPT09IFwibGFzdFwiID8gLTEgOiBwcmVmaXggPT09IFwibmV4dFwiID8gMSA6IDA7XG5cbiAgICBpZiAodW5pdCA9PT0gXCJ3ZWVrXCIpIHtcbiAgICAgIGNvbnN0IGRheSA9IG5vdy5nZXREYXkoKTtcbiAgICAgIGNvbnN0IG1vbmRheSA9IG5ldyBEYXRlKG5vdyk7XG4gICAgICBtb25kYXkuc2V0RGF0ZShub3cuZ2V0RGF0ZSgpIC0gKChkYXkgKyA2KSAlIDcpICsgb2Zmc2V0ICogNyk7XG4gICAgICBjb25zdCBzdW5kYXkgPSBuZXcgRGF0ZShtb25kYXkpO1xuICAgICAgc3VuZGF5LnNldERhdGUobW9uZGF5LmdldERhdGUoKSArIDYpO1xuICAgICAgcmV0dXJuIHsgdHlwZTogXCJyYW5nZVwiLCBzdGFydDogbXNUb0RhdGUobW9uZGF5LmdldFRpbWUoKSksIGVuZDogbXNUb0RhdGUoc3VuZGF5LmdldFRpbWUoKSkgfTtcbiAgICB9XG5cbiAgICBpZiAodW5pdCA9PT0gXCJtb250aFwiKSB7XG4gICAgICBjb25zdCB5ZWFyID0gbm93LmdldEZ1bGxZZWFyKCk7XG4gICAgICBjb25zdCBtb250aCA9IG5vdy5nZXRNb250aCgpICsgb2Zmc2V0O1xuICAgICAgY29uc3Qgc3RhcnQgPSBuZXcgRGF0ZSh5ZWFyLCBtb250aCwgMSk7XG4gICAgICBjb25zdCBlbmQgPSBuZXcgRGF0ZSh5ZWFyLCBtb250aCArIDEsIDApO1xuICAgICAgcmV0dXJuIHsgdHlwZTogXCJyYW5nZVwiLCBzdGFydDogbXNUb0RhdGUoc3RhcnQuZ2V0VGltZSgpKSwgZW5kOiBtc1RvRGF0ZShlbmQuZ2V0VGltZSgpKSB9O1xuICAgIH1cblxuICAgIGlmICh1bml0ID09PSBcInF1YXJ0ZXJcIikge1xuICAgICAgY29uc3QgY3VycmVudFF1YXJ0ZXIgPSBNYXRoLmZsb29yKG5vdy5nZXRNb250aCgpIC8gMyk7XG4gICAgICBjb25zdCB0YXJnZXRRdWFydGVyID0gY3VycmVudFF1YXJ0ZXIgKyBvZmZzZXQ7XG4gICAgICBjb25zdCB5ZWFyID0gbm93LmdldEZ1bGxZZWFyKCk7XG4gICAgICBjb25zdCBzdGFydE1vbnRoID0gdGFyZ2V0UXVhcnRlciAqIDM7XG4gICAgICBjb25zdCBzdGFydCA9IG5ldyBEYXRlKHllYXIsIHN0YXJ0TW9udGgsIDEpO1xuICAgICAgY29uc3QgZW5kID0gbmV3IERhdGUoeWVhciwgc3RhcnRNb250aCArIDMsIDApO1xuICAgICAgcmV0dXJuIHsgdHlwZTogXCJyYW5nZVwiLCBzdGFydDogbXNUb0RhdGUoc3RhcnQuZ2V0VGltZSgpKSwgZW5kOiBtc1RvRGF0ZShlbmQuZ2V0VGltZSgpKSB9O1xuICAgIH1cbiAgfVxuXG4gIHJldHVybiBudWxsO1xufVxuXG5mdW5jdGlvbiB3ZWVrZGF5SW5kZXgobmFtZTogc3RyaW5nKTogbnVtYmVyIHtcbiAgY29uc3QgZGF5czogUmVjb3JkPHN0cmluZywgbnVtYmVyPiA9IHtcbiAgICBzdW5kYXk6IDAsIG1vbmRheTogMSwgdHVlc2RheTogMiwgd2VkbmVzZGF5OiAzLFxuICAgIHRodXJzZGF5OiA0LCBmcmlkYXk6IDUsIHNhdHVyZGF5OiA2LFxuICB9O1xuICByZXR1cm4gZGF5c1tuYW1lLnRvTG93ZXJDYXNlKCldID8/IC0xO1xufVxuXG5mdW5jdGlvbiBjb21wYXJlRGF0ZXMoYTogc3RyaW5nLCBiOiBzdHJpbmcpOiBudW1iZXIge1xuICBpZiAoYSA8IGIpIHJldHVybiAtMTtcbiAgaWYgKGEgPiBiKSByZXR1cm4gMTtcbiAgcmV0dXJuIDA7XG59XG5cbmZ1bmN0aW9uIGV2YWxLZXl3b3JkKG5hbWU6IHN0cmluZywgdGFzazogVGFzayk6IGJvb2xlYW4ge1xuICBjb25zdCB0b2RheSA9IHRvZGF5U3RyKCk7XG5cbiAgc3dpdGNoIChuYW1lKSB7XG4gICAgY2FzZSBcIm92ZXJkdWVcIjpcbiAgICAgIHJldHVybiAhIXRhc2suZHVlPy5kYXRlICYmIHRhc2suZHVlLmRhdGUgPCB0b2RheSAmJiAhdGFzay5jb21wbGV0ZWRfYXQ7XG4gICAgY2FzZSBcInRvZGF5XCI6XG4gICAgICByZXR1cm4gdGFzay5kdWU/LmRhdGUgPT09IHRvZGF5O1xuICAgIGNhc2UgXCJ0b21vcnJvd1wiOlxuICAgICAgcmV0dXJuIHRhc2suZHVlPy5kYXRlID09PSBhZGREYXlzKHRvZGF5LCAxKTtcbiAgICBjYXNlIFwic29tZWRheVwiOlxuICAgICAgcmV0dXJuIHRhc2suc3RhcnQgPT09IFwic29tZWRheVwiO1xuICAgIGNhc2UgXCJkZWZlcnJlZFwiOlxuICAgICAgcmV0dXJuIHRhc2suc3RhcnQgIT0gbnVsbCAmJiB0YXNrLnN0YXJ0ICE9PSBcInNvbWVkYXlcIiAmJiB0YXNrLnN0YXJ0ID4gdG9kYXk7XG4gICAgY2FzZSBcImV2ZW5pbmdcIjpcbiAgICAgIHJldHVybiB0YXNrLmV2ZW5pbmcgPT09IHRydWU7XG4gICAgY2FzZSBcIm1vcm5pbmdcIjpcbiAgICAgIHJldHVybiB0YXNrLmRheV9wYXJ0ID09PSBcIm1vcm5pbmdcIjtcbiAgICBjYXNlIFwiYWZ0ZXJub29uXCI6XG4gICAgICByZXR1cm4gdGFzay5kYXlfcGFydCA9PT0gXCJhZnRlcm5vb25cIjtcbiAgICBjYXNlIFwiYmxvY2tlZFwiOlxuICAgICAgcmV0dXJuICh0YXNrLmJsb2NrZWRfYnk/Lmxlbmd0aCA/PyAwKSA+IDA7XG4gICAgY2FzZSBcInVuYmxvY2tlZFwiOlxuICAgIGNhc2UgXCJhdmFpbGFibGVcIjpcbiAgICAgIHJldHVybiAodGFzay5ibG9ja2VkX2J5Py5sZW5ndGggPz8gMCkgPT09IDA7XG4gICAgY2FzZSBcImhhYml0XCI6XG4gICAgICByZXR1cm4gdGFzay5oYWJpdCA9PT0gdHJ1ZTtcbiAgICBjYXNlIFwicmVjdXJyaW5nXCI6XG4gICAgICByZXR1cm4gdGFzay5yZWN1cnJlbmNlICE9PSBudWxsICYmIHRhc2sucmVjdXJyZW5jZSAhPT0gdW5kZWZpbmVkO1xuICAgIGNhc2UgXCJzdWJ0YXNrXCI6XG4gICAgICByZXR1cm4gdGFzay5wYXJlbnRfaWQgIT09IG51bGwgJiYgdGFzay5wYXJlbnRfaWQgIT09IHVuZGVmaW5lZDtcbiAgICBjYXNlIFwiY29tcGxldGVkXCI6XG4gICAgICByZXR1cm4gdGFzay5jb21wbGV0ZWRfYXQgIT09IG51bGw7XG4gICAgY2FzZSBcIm9wZW5cIjpcbiAgICAgIHJldHVybiB0YXNrLmNvbXBsZXRlZF9hdCA9PT0gbnVsbDtcbiAgfVxuICByZXR1cm4gZmFsc2U7XG59XG5cbmZ1bmN0aW9uIGV2YWxOb0ZpZWxkKGZpZWxkOiBzdHJpbmcsIHRhc2s6IFRhc2spOiBib29sZWFuIHtcbiAgc3dpdGNoIChmaWVsZCkge1xuICAgIGNhc2UgXCJkYXRlXCI6XG4gICAgICByZXR1cm4gdGFzay5kdWUgPT09IG51bGw7XG4gICAgY2FzZSBcInRpbWVcIjpcbiAgICAgIHJldHVybiB0YXNrLmR1ZSA9PT0gbnVsbCB8fCAhdGFzay5kdWUudGltZTtcbiAgICBjYXNlIFwiZGVhZGxpbmVcIjpcbiAgICAgIHJldHVybiAhdGFzay5kZWFkbGluZTtcbiAgICBjYXNlIFwic3RhcnRcIjpcbiAgICAgIHJldHVybiB0YXNrLnN0YXJ0ID09PSBudWxsIHx8IHRhc2suc3RhcnQgPT09IHVuZGVmaW5lZDtcbiAgICBjYXNlIFwicHJvamVjdFwiOlxuICAgICAgcmV0dXJuIHRhc2sucHJvamVjdF9pZCA9PT0gbnVsbDtcbiAgICBjYXNlIFwibGFiZWxzXCI6XG4gICAgICByZXR1cm4gIXRhc2subGFiZWxzIHx8IHRhc2subGFiZWxzLmxlbmd0aCA9PT0gMDtcbiAgfVxuICByZXR1cm4gZmFsc2U7XG59XG5cbmZ1bmN0aW9uIGV2YWxTZWFyY2goZmllbGQ6IFwidGl0bGVcIiB8IFwibm90ZXNcIiB8IFwiYm90aFwiLCB0ZXh0OiBzdHJpbmcsIHRhc2s6IFRhc2spOiBib29sZWFuIHtcbiAgY29uc3QgbG93ZXIgPSB0ZXh0LnRvTG93ZXJDYXNlKCk7XG4gIGlmIChmaWVsZCA9PT0gXCJ0aXRsZVwiIHx8IGZpZWxkID09PSBcImJvdGhcIikge1xuICAgIGlmICh0YXNrLnRpdGxlLnRvTG93ZXJDYXNlKCkuaW5jbHVkZXMobG93ZXIpKSByZXR1cm4gdHJ1ZTtcbiAgfVxuICBpZiAoZmllbGQgPT09IFwibm90ZXNcIiB8fCBmaWVsZCA9PT0gXCJib3RoXCIpIHtcbiAgICBpZiAodGFzay5kZXNjcmlwdGlvbj8udG9Mb3dlckNhc2UoKS5pbmNsdWRlcyhsb3dlcikpIHJldHVybiB0cnVlO1xuICB9XG4gIHJldHVybiBmYWxzZTtcbn1cbiIsICJpbXBvcnQgdHlwZSB7IEZpbHRlck5vZGUsIERhdGVWYWx1ZSB9IGZyb20gXCIuL3BhcnNlclwiO1xuaW1wb3J0IHR5cGUgeyBEdWVEYXRlIH0gZnJvbSBcIi4uL3R5cGVzXCI7XG5pbXBvcnQgdHlwZSB7IFN5bmNFbmdpbmUgfSBmcm9tIFwiLi4vc3luY1wiO1xuXG5leHBvcnQgaW50ZXJmYWNlIEZpbHRlckRlZmF1bHRzIHtcbiAgcHJvamVjdElkOiBzdHJpbmcgfCBudWxsO1xuICBkdWU6IER1ZURhdGUgfCBudWxsO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZXh0cmFjdERlZmF1bHRzKG5vZGU6IEZpbHRlck5vZGUsIGVuZ2luZTogU3luY0VuZ2luZSk6IEZpbHRlckRlZmF1bHRzIHtcbiAgY29uc3QgcmVzdWx0OiBGaWx0ZXJEZWZhdWx0cyA9IHsgcHJvamVjdElkOiBudWxsLCBkdWU6IG51bGwgfTtcbiAgd2Fsayhub2RlLCByZXN1bHQsIGVuZ2luZSk7XG4gIHJldHVybiByZXN1bHQ7XG59XG5cbmZ1bmN0aW9uIHdhbGsobm9kZTogRmlsdGVyTm9kZSwgb3V0OiBGaWx0ZXJEZWZhdWx0cywgZW5naW5lOiBTeW5jRW5naW5lKTogdm9pZCB7XG4gIHN3aXRjaCAobm9kZS50eXBlKSB7XG4gICAgY2FzZSBcInByb2plY3RcIjpcbiAgICAgIGlmICghb3V0LnByb2plY3RJZCkge1xuICAgICAgICBjb25zdCBwcm9qID0gZW5naW5lLmZpbmRQcm9qZWN0QnlOYW1lKG5vZGUubmFtZSk7XG4gICAgICAgIGlmIChwcm9qKSBvdXQucHJvamVjdElkID0gcHJvai5pZDtcbiAgICAgIH1cbiAgICAgIGJyZWFrO1xuICAgIGNhc2UgXCJjb21wYXJpc29uXCI6XG4gICAgICBpZiAobm9kZS5maWVsZCA9PT0gXCJkdWVcIiAmJiBub2RlLm9wID09PSBcIj1cIiAmJiAhb3V0LmR1ZSkge1xuICAgICAgICBjb25zdCByZXNvbHZlZCA9IHJlc29sdmVEYXRlVmFsdWVUb0R1ZShub2RlLnZhbHVlKTtcbiAgICAgICAgaWYgKHJlc29sdmVkKSBvdXQuZHVlID0gcmVzb2x2ZWQ7XG4gICAgICB9XG4gICAgICBicmVhaztcbiAgICBjYXNlIFwia2V5d29yZFwiOlxuICAgICAgaWYgKG5vZGUubmFtZSA9PT0gXCJ0b2RheVwiICYmICFvdXQuZHVlKSB7XG4gICAgICAgIG91dC5kdWUgPSB7IGRhdGU6IHRvZGF5U3RyKCkgfTtcbiAgICAgIH0gZWxzZSBpZiAobm9kZS5uYW1lID09PSBcInRvbW9ycm93XCIgJiYgIW91dC5kdWUpIHtcbiAgICAgICAgb3V0LmR1ZSA9IHsgZGF0ZTogYWRkRGF5cyh0b2RheVN0cigpLCAxKSB9O1xuICAgICAgfVxuICAgICAgYnJlYWs7XG4gICAgY2FzZSBcImFuZFwiOlxuICAgIGNhc2UgXCJvclwiOlxuICAgICAgd2Fsayhub2RlLmxlZnQsIG91dCwgZW5naW5lKTtcbiAgICAgIHdhbGsobm9kZS5yaWdodCwgb3V0LCBlbmdpbmUpO1xuICAgICAgYnJlYWs7XG4gICAgZGVmYXVsdDpcbiAgICAgIGJyZWFrO1xuICB9XG59XG5cbmZ1bmN0aW9uIHJlc29sdmVEYXRlVmFsdWVUb0R1ZSh2YWx1ZTogRGF0ZVZhbHVlKTogRHVlRGF0ZSB8IG51bGwge1xuICBzd2l0Y2ggKHZhbHVlLmtpbmQpIHtcbiAgICBjYXNlIFwicmVsYXRpdmVcIjoge1xuICAgICAgY29uc3QgdG9kYXkgPSB0b2RheVN0cigpO1xuICAgICAgaWYgKHZhbHVlLm5hbWUgPT09IFwidG9kYXlcIikgcmV0dXJuIHsgZGF0ZTogdG9kYXkgfTtcbiAgICAgIGlmICh2YWx1ZS5uYW1lID09PSBcInRvbW9ycm93XCIpIHJldHVybiB7IGRhdGU6IGFkZERheXModG9kYXksIDEpIH07XG4gICAgICBpZiAodmFsdWUubmFtZSA9PT0gXCJ5ZXN0ZXJkYXlcIikgcmV0dXJuIHsgZGF0ZTogYWRkRGF5cyh0b2RheSwgLTEpIH07XG4gICAgICBjb25zdCBkYXlJZHggPSB3ZWVrZGF5SW5kZXgodmFsdWUubmFtZSk7XG4gICAgICBpZiAoZGF5SWR4ID49IDApIHtcbiAgICAgICAgY29uc3Qgbm93ID0gbmV3IERhdGUoKTtcbiAgICAgICAgY29uc3QgY3VyID0gbm93LmdldERheSgpID09PSAwID8gNyA6IG5vdy5nZXREYXkoKTtcbiAgICAgICAgY29uc3QgdGd0ID0gZGF5SWR4ID09PSAwID8gNyA6IGRheUlkeDtcbiAgICAgICAgbGV0IGRpZmYgPSB0Z3QgLSBjdXI7XG4gICAgICAgIGlmIChkaWZmIDwgMCkgZGlmZiArPSA3O1xuICAgICAgICByZXR1cm4geyBkYXRlOiBhZGREYXlzKHRvZGF5LCBkaWZmKSB9O1xuICAgICAgfVxuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuICAgIGNhc2UgXCJhYnNvbHV0ZVwiOlxuICAgICAgcmV0dXJuIHsgZGF0ZTogdmFsdWUuZGF0ZSB9O1xuICAgIGNhc2UgXCJvZmZzZXRcIjoge1xuICAgICAgY29uc3QgZGF5cyA9IHZhbHVlLmRpcmVjdGlvbiA9PT0gXCJwYXN0XCIgPyAtdmFsdWUuZGF5cyA6IHZhbHVlLmRheXM7XG4gICAgICByZXR1cm4geyBkYXRlOiBhZGREYXlzKHRvZGF5U3RyKCksIGRheXMpIH07XG4gICAgfVxuICAgIGRlZmF1bHQ6XG4gICAgICByZXR1cm4gbnVsbDtcbiAgfVxufVxuXG5mdW5jdGlvbiB0b2RheVN0cigpOiBzdHJpbmcge1xuICBjb25zdCBkID0gbmV3IERhdGUoKTtcbiAgcmV0dXJuIGAke2QuZ2V0RnVsbFllYXIoKX0tJHtTdHJpbmcoZC5nZXRNb250aCgpICsgMSkucGFkU3RhcnQoMiwgXCIwXCIpfS0ke1N0cmluZyhkLmdldERhdGUoKSkucGFkU3RhcnQoMiwgXCIwXCIpfWA7XG59XG5cbmZ1bmN0aW9uIGFkZERheXMoZGF0ZVN0cjogc3RyaW5nLCBuOiBudW1iZXIpOiBzdHJpbmcge1xuICBjb25zdCBkID0gbmV3IERhdGUoZGF0ZVN0ciArIFwiVDAwOjAwOjAwXCIpO1xuICBkLnNldERhdGUoZC5nZXREYXRlKCkgKyBuKTtcbiAgcmV0dXJuIGAke2QuZ2V0RnVsbFllYXIoKX0tJHtTdHJpbmcoZC5nZXRNb250aCgpICsgMSkucGFkU3RhcnQoMiwgXCIwXCIpfS0ke1N0cmluZyhkLmdldERhdGUoKSkucGFkU3RhcnQoMiwgXCIwXCIpfWA7XG59XG5cbmZ1bmN0aW9uIHdlZWtkYXlJbmRleChuYW1lOiBzdHJpbmcpOiBudW1iZXIge1xuICBjb25zdCBkYXlzOiBSZWNvcmQ8c3RyaW5nLCBudW1iZXI+ID0ge1xuICAgIHN1bmRheTogMCwgbW9uZGF5OiAxLCB0dWVzZGF5OiAyLCB3ZWRuZXNkYXk6IDMsXG4gICAgdGh1cnNkYXk6IDQsIGZyaWRheTogNSwgc2F0dXJkYXk6IDYsXG4gIH07XG4gIHJldHVybiBkYXlzW25hbWUudG9Mb3dlckNhc2UoKV0gPz8gLTE7XG59XG4iLCAiaW1wb3J0IHR5cGUgeyBEdWVEYXRlIH0gZnJvbSBcIi4vdHlwZXNcIjtcbmltcG9ydCB0eXBlIHsgU3luY0VuZ2luZSB9IGZyb20gXCIuL3N5bmNcIjtcblxuY29uc3QgREFURV9LRVlXT1JEUzogUmVjb3JkPHN0cmluZywgKHRvZGF5OiBEYXRlKSA9PiBzdHJpbmc+ID0ge1xuICBcImF1am91cmQnaHVpXCI6IChkKSA9PiBmbXQoZCksXG4gIFwidG9kYXlcIjogKGQpID0+IGZtdChkKSxcbiAgXCJkZW1haW5cIjogKGQpID0+IGZtdChhZGREKGQsIDEpKSxcbiAgXCJ0b21vcnJvd1wiOiAoZCkgPT4gZm10KGFkZEQoZCwgMSkpLFxuICBcImFwclx1MDBFOHMtZGVtYWluXCI6IChkKSA9PiBmbXQoYWRkRChkLCAyKSksXG4gIFwibHVuZGlcIjogKGQpID0+IGZtdChuZXh0V2Vla2RheShkLCAxKSksXG4gIFwibWFyZGlcIjogKGQpID0+IGZtdChuZXh0V2Vla2RheShkLCAyKSksXG4gIFwibWVyY3JlZGlcIjogKGQpID0+IGZtdChuZXh0V2Vla2RheShkLCAzKSksXG4gIFwiamV1ZGlcIjogKGQpID0+IGZtdChuZXh0V2Vla2RheShkLCA0KSksXG4gIFwidmVuZHJlZGlcIjogKGQpID0+IGZtdChuZXh0V2Vla2RheShkLCA1KSksXG4gIFwic2FtZWRpXCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgNikpLFxuICBcImRpbWFuY2hlXCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgMCkpLFxuICBcIm1vbmRheVwiOiAoZCkgPT4gZm10KG5leHRXZWVrZGF5KGQsIDEpKSxcbiAgXCJ0dWVzZGF5XCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgMikpLFxuICBcIndlZG5lc2RheVwiOiAoZCkgPT4gZm10KG5leHRXZWVrZGF5KGQsIDMpKSxcbiAgXCJ0aHVyc2RheVwiOiAoZCkgPT4gZm10KG5leHRXZWVrZGF5KGQsIDQpKSxcbiAgXCJmcmlkYXlcIjogKGQpID0+IGZtdChuZXh0V2Vla2RheShkLCA1KSksXG4gIFwic2F0dXJkYXlcIjogKGQpID0+IGZtdChuZXh0V2Vla2RheShkLCA2KSksXG4gIFwic3VuZGF5XCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgMCkpLFxufTtcblxuZXhwb3J0IGludGVyZmFjZSBRdWlja0FkZFJlc3VsdCB7XG4gIHRpdGxlOiBzdHJpbmc7XG4gIHByb2plY3RJZDogc3RyaW5nIHwgbnVsbDtcbiAgbGFiZWxzOiBzdHJpbmdbXTtcbiAgcHJpb3JpdHk6IG51bWJlciB8IG51bGw7XG4gIGR1ZTogRHVlRGF0ZSB8IG51bGw7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBwYXJzZVF1aWNrQWRkKGlucHV0OiBzdHJpbmcsIGVuZ2luZTogU3luY0VuZ2luZSk6IFF1aWNrQWRkUmVzdWx0IHtcbiAgY29uc3QgcmVzdWx0OiBRdWlja0FkZFJlc3VsdCA9IHtcbiAgICB0aXRsZTogXCJcIixcbiAgICBwcm9qZWN0SWQ6IG51bGwsXG4gICAgbGFiZWxzOiBbXSxcbiAgICBwcmlvcml0eTogbnVsbCxcbiAgICBkdWU6IG51bGwsXG4gIH07XG5cbiAgY29uc3QgcGFydHM6IHN0cmluZ1tdID0gW107XG4gIGNvbnN0IHRva2VucyA9IHRva2VuaXplKGlucHV0KTtcbiAgY29uc3QgdG9kYXkgPSBuZXcgRGF0ZSgpO1xuXG4gIGZvciAoY29uc3QgdG9rZW4gb2YgdG9rZW5zKSB7XG4gICAgaWYgKHRva2VuLnN0YXJ0c1dpdGgoXCIjXCIpKSB7XG4gICAgICBjb25zdCBuYW1lID0gdG9rZW4uc2xpY2UoMSk7XG4gICAgICBpZiAobmFtZSkge1xuICAgICAgICBjb25zdCBwcm9qID0gZW5naW5lLmZpbmRQcm9qZWN0QnlOYW1lKG5hbWUpO1xuICAgICAgICBpZiAocHJvaikge1xuICAgICAgICAgIHJlc3VsdC5wcm9qZWN0SWQgPSBwcm9qLmlkO1xuICAgICAgICAgIGNvbnRpbnVlO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKHRva2VuLnN0YXJ0c1dpdGgoXCJAXCIpKSB7XG4gICAgICBjb25zdCBuYW1lID0gdG9rZW4uc2xpY2UoMSk7XG4gICAgICBpZiAobmFtZSkge1xuICAgICAgICBjb25zdCBsYWJlbCA9IGVuZ2luZS5maW5kTGFiZWxCeU5hbWUobmFtZSk7XG4gICAgICAgIGlmIChsYWJlbCkge1xuICAgICAgICAgIHJlc3VsdC5sYWJlbHMucHVzaChsYWJlbC5pZCk7XG4gICAgICAgICAgY29udGludWU7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cblxuICAgIGlmICgvXnBbMS0zXSQvaS50ZXN0KHRva2VuKSkge1xuICAgICAgcmVzdWx0LnByaW9yaXR5ID0gcGFyc2VJbnQodG9rZW5bMV0pO1xuICAgICAgY29udGludWU7XG4gICAgfVxuXG4gICAgLy8gREQvTU0vWVlZWVxuICAgIGNvbnN0IGRteU1hdGNoID0gdG9rZW4ubWF0Y2goL14oXFxkezJ9KVxcLyhcXGR7Mn0pXFwvKFxcZHs0fSkkLyk7XG4gICAgaWYgKGRteU1hdGNoKSB7XG4gICAgICByZXN1bHQuZHVlID0geyBkYXRlOiBgJHtkbXlNYXRjaFszXX0tJHtkbXlNYXRjaFsyXX0tJHtkbXlNYXRjaFsxXX1gIH07XG4gICAgICBjb250aW51ZTtcbiAgICB9XG5cbiAgICAvLyBZWVlZLU1NLUREXG4gICAgaWYgKC9eXFxkezR9LVxcZHsyfS1cXGR7Mn0kLy50ZXN0KHRva2VuKSkge1xuICAgICAgcmVzdWx0LmR1ZSA9IHsgZGF0ZTogdG9rZW4gfTtcbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cblxuICAgIGNvbnN0IGxvd2VyID0gdG9rZW4udG9Mb3dlckNhc2UoKTtcbiAgICBpZiAobG93ZXIgaW4gREFURV9LRVlXT1JEUykge1xuICAgICAgcmVzdWx0LmR1ZSA9IHsgZGF0ZTogREFURV9LRVlXT1JEU1tsb3dlcl0odG9kYXkpIH07XG4gICAgICBjb250aW51ZTtcbiAgICB9XG5cbiAgICBwYXJ0cy5wdXNoKHRva2VuKTtcbiAgfVxuXG4gIHJlc3VsdC50aXRsZSA9IHBhcnRzLmpvaW4oXCIgXCIpLnRyaW0oKTtcbiAgcmV0dXJuIHJlc3VsdDtcbn1cblxuZnVuY3Rpb24gdG9rZW5pemUoaW5wdXQ6IHN0cmluZyk6IHN0cmluZ1tdIHtcbiAgY29uc3QgdG9rZW5zOiBzdHJpbmdbXSA9IFtdO1xuICBsZXQgaSA9IDA7XG5cbiAgd2hpbGUgKGkgPCBpbnB1dC5sZW5ndGgpIHtcbiAgICB3aGlsZSAoaSA8IGlucHV0Lmxlbmd0aCAmJiBpbnB1dFtpXSA9PT0gXCIgXCIpIGkrKztcbiAgICBpZiAoaSA+PSBpbnB1dC5sZW5ndGgpIGJyZWFrO1xuXG4gICAgLy8gI1wiTm9tIGF2ZWMgZXNwYWNlc1wiIG91IEBcIk5vbSBhdmVjIGVzcGFjZXNcIlxuICAgIGlmICgoaW5wdXRbaV0gPT09IFwiI1wiIHx8IGlucHV0W2ldID09PSBcIkBcIikgJiYgaSArIDEgPCBpbnB1dC5sZW5ndGggJiYgaW5wdXRbaSArIDFdID09PSAnXCInKSB7XG4gICAgICBjb25zdCBwcmVmaXggPSBpbnB1dFtpXTtcbiAgICAgIGkgKz0gMjtcbiAgICAgIGxldCBuYW1lID0gXCJcIjtcbiAgICAgIHdoaWxlIChpIDwgaW5wdXQubGVuZ3RoICYmIGlucHV0W2ldICE9PSAnXCInKSB7XG4gICAgICAgIG5hbWUgKz0gaW5wdXRbaV07XG4gICAgICAgIGkrKztcbiAgICAgIH1cbiAgICAgIGlmIChpIDwgaW5wdXQubGVuZ3RoKSBpKys7XG4gICAgICB0b2tlbnMucHVzaChwcmVmaXggKyBuYW1lKTtcbiAgICB9IGVsc2UgaWYgKGlucHV0W2ldID09PSAnXCInKSB7XG4gICAgICBpKys7XG4gICAgICBsZXQgd29yZCA9IFwiXCI7XG4gICAgICB3aGlsZSAoaSA8IGlucHV0Lmxlbmd0aCAmJiBpbnB1dFtpXSAhPT0gJ1wiJykge1xuICAgICAgICB3b3JkICs9IGlucHV0W2ldO1xuICAgICAgICBpKys7XG4gICAgICB9XG4gICAgICBpZiAoaSA8IGlucHV0Lmxlbmd0aCkgaSsrO1xuICAgICAgdG9rZW5zLnB1c2god29yZCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIGxldCB3b3JkID0gXCJcIjtcbiAgICAgIHdoaWxlIChpIDwgaW5wdXQubGVuZ3RoICYmIGlucHV0W2ldICE9PSBcIiBcIikge1xuICAgICAgICB3b3JkICs9IGlucHV0W2ldO1xuICAgICAgICBpKys7XG4gICAgICB9XG4gICAgICB0b2tlbnMucHVzaCh3b3JkKTtcbiAgICB9XG4gIH1cblxuICByZXR1cm4gdG9rZW5zO1xufVxuXG5mdW5jdGlvbiBmbXQoZDogRGF0ZSk6IHN0cmluZyB7XG4gIHJldHVybiBgJHtkLmdldEZ1bGxZZWFyKCl9LSR7U3RyaW5nKGQuZ2V0TW9udGgoKSArIDEpLnBhZFN0YXJ0KDIsIFwiMFwiKX0tJHtTdHJpbmcoZC5nZXREYXRlKCkpLnBhZFN0YXJ0KDIsIFwiMFwiKX1gO1xufVxuXG5mdW5jdGlvbiBhZGREKGQ6IERhdGUsIG46IG51bWJlcik6IERhdGUge1xuICBjb25zdCByID0gbmV3IERhdGUoZCk7XG4gIHIuc2V0RGF0ZShyLmdldERhdGUoKSArIG4pO1xuICByZXR1cm4gcjtcbn1cblxuZnVuY3Rpb24gbmV4dFdlZWtkYXkoZnJvbTogRGF0ZSwgZGF5OiBudW1iZXIpOiBEYXRlIHtcbiAgY29uc3QgY3VycmVudCA9IGZyb20uZ2V0RGF5KCk7XG4gIGxldCBkaWZmID0gZGF5IC0gY3VycmVudDtcbiAgaWYgKGRpZmYgPD0gMCkgZGlmZiArPSA3O1xuICByZXR1cm4gYWRkRChmcm9tLCBkaWZmKTtcbn1cbiJdLAogICJtYXBwaW5ncyI6ICI7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUEsSUFBQUEsbUJBQStEOzs7QUN1R3hELElBQU0sbUJBQW1DO0FBQUEsRUFDOUMsV0FBVztBQUFBLEVBQ1gsVUFBVTtBQUFBLEVBQ1YsdUJBQXVCO0FBQUEsRUFDdkIsMEJBQTBCO0FBQUEsRUFDMUIsa0JBQWtCO0FBQUEsRUFDbEIsZUFBZTtBQUFBLEVBQ2Ysa0JBQWtCO0FBQ3BCOzs7QUMvR0Esc0JBQTRDO0FBR3JDLElBQU0sY0FBTixNQUFrQjtBQUFBLEVBQ3ZCLFlBQ1UsV0FDQSxPQUNSO0FBRlE7QUFDQTtBQUFBLEVBQ1A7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
