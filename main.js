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
    for (const t2 of tasks) this.tasks.set(t2.id, t2);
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

// src/i18n/fr.ts
var strings = {
  "loading": "Chargement\u2026",
  "empty": "Aucune t\xE2che ne correspond \xE0 ce filtre.",
  "refresh": "Rafra\xEEchir",
  "add-task": "Ajouter une t\xE2che\u2026",
  "settings.connected": "Connect\xE9",
  "settings.disconnect": "D\xE9connexion",
  "settings.disconnect-desc": "Le jeton, les projets et \xE9tiquettes en cache seront supprim\xE9s de cet appareil.",
  "settings.disconnect-btn": "D\xE9connecter",
  "settings.default-project": "Projet par d\xE9faut",
  "settings.default-project-desc": "Projet pour les t\xE2ches cr\xE9\xE9es sans filtre de projet (vide = Inbox)",
  "settings.server-url": "Adresse du serveur",
  "settings.server-url-desc": "Votre serveur OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Jeton API",
  "settings.api-token-desc": "Jeton d'acc\xE8s complet depuis R\xE9glages \u2192 Int\xE9grations \u2192 Jetons API",
  "settings.connect": "Connexion",
  "settings.connect-desc": "Tester la connexion et lancer la synchronisation",
  "settings.connect-btn": "Connecter"
};
var templates = {
  "show-more": (n) => `Voir plus (${n})`,
  "task-count": (open, done) => {
    let s = `${open} t\xE2che${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} termin\xE9e${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Erreur de rendu : ${msg}`,
  "filter-error": (msg) => `Erreur de filtre : ${msg}`,
  "task-created": (title) => `T\xE2che cr\xE9\xE9e : ${title}`,
  "create-failed": (msg) => `\xC9chec de cr\xE9ation : ${msg}`,
  "connect-failed": (msg) => `\xC9chec de connexion : ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes : \xE9chec de connexion \u2014 ${msg}`,
  "connected": (version) => `Connect\xE9 \xE0 OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Connect\xE9 \xE0 ${url} en tant que ${user} \xB7 OpenTodo ${version}`
};

// src/i18n/en.ts
var strings2 = {
  "loading": "Loading\u2026",
  "empty": "No tasks match this filter.",
  "refresh": "Refresh",
  "add-task": "Add a task\u2026",
  "settings.connected": "Connected",
  "settings.disconnect": "Disconnect",
  "settings.disconnect-desc": "The token, cached projects and labels will be removed from this device.",
  "settings.disconnect-btn": "Disconnect",
  "settings.default-project": "Default project",
  "settings.default-project-desc": "Project for tasks created without a project filter (empty = Inbox)",
  "settings.server-url": "Server address",
  "settings.server-url-desc": "Your OpenTodo server (e.g. todo.example.com)",
  "settings.api-token": "API token",
  "settings.api-token-desc": "Full-access token from Settings \u2192 Integrations \u2192 API tokens",
  "settings.connect": "Connection",
  "settings.connect-desc": "Test the connection and start syncing",
  "settings.connect-btn": "Connect"
};
var templates2 = {
  "show-more": (n) => `Show more (${n})`,
  "task-count": (open, done) => {
    let s = `${open} task${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} done`;
    return s;
  },
  "render-error": (msg) => `Render error: ${msg}`,
  "filter-error": (msg) => `Filter error: ${msg}`,
  "task-created": (title) => `Task created: ${title}`,
  "create-failed": (msg) => `Creation failed: ${msg}`,
  "connect-failed": (msg) => `Connection failed: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: connection failed \u2014 ${msg}`,
  "connected": (version) => `Connected to OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Connected to ${url} as ${user} \xB7 OpenTodo ${version}`
};

// src/i18n/de.ts
var strings3 = {
  "loading": "Laden\u2026",
  "empty": "Keine Aufgaben entsprechen diesem Filter.",
  "refresh": "Aktualisieren",
  "add-task": "Aufgabe hinzuf\xFCgen\u2026",
  "settings.connected": "Verbunden",
  "settings.disconnect": "Trennen",
  "settings.disconnect-desc": "Das Token, zwischengespeicherte Projekte und Labels werden von diesem Ger\xE4t entfernt.",
  "settings.disconnect-btn": "Trennen",
  "settings.default-project": "Standardprojekt",
  "settings.default-project-desc": "Projekt f\xFCr Aufgaben ohne Projektfilter (leer = Inbox)",
  "settings.server-url": "Serveradresse",
  "settings.server-url-desc": "Ihr OpenTodo-Server (z.\xA0B. todo.example.com)",
  "settings.api-token": "API-Token",
  "settings.api-token-desc": "Vollzugriffs-Token aus Einstellungen \u2192 Integrationen \u2192 API-Token",
  "settings.connect": "Verbindung",
  "settings.connect-desc": "Verbindung testen und Synchronisierung starten",
  "settings.connect-btn": "Verbinden"
};
var templates3 = {
  "show-more": (n) => `Mehr anzeigen (${n})`,
  "task-count": (open, done) => {
    let s = `${open} Aufgabe${open !== 1 ? "n" : ""}`;
    if (done > 0) s += ` \xB7 ${done} erledigt`;
    return s;
  },
  "render-error": (msg) => `Darstellungsfehler: ${msg}`,
  "filter-error": (msg) => `Filterfehler: ${msg}`,
  "task-created": (title) => `Aufgabe erstellt: ${title}`,
  "create-failed": (msg) => `Erstellung fehlgeschlagen: ${msg}`,
  "connect-failed": (msg) => `Verbindung fehlgeschlagen: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: Verbindung fehlgeschlagen \u2014 ${msg}`,
  "connected": (version) => `Verbunden mit OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Verbunden mit ${url} als ${user} \xB7 OpenTodo ${version}`
};

// src/i18n/es.ts
var strings4 = {
  "loading": "Cargando\u2026",
  "empty": "Ninguna tarea coincide con este filtro.",
  "refresh": "Actualizar",
  "add-task": "A\xF1adir una tarea\u2026",
  "settings.connected": "Conectado",
  "settings.disconnect": "Desconectar",
  "settings.disconnect-desc": "El token, los proyectos y etiquetas en cach\xE9 se eliminar\xE1n de este dispositivo.",
  "settings.disconnect-btn": "Desconectar",
  "settings.default-project": "Proyecto predeterminado",
  "settings.default-project-desc": "Proyecto para tareas creadas sin filtro de proyecto (vac\xEDo = Inbox)",
  "settings.server-url": "Direcci\xF3n del servidor",
  "settings.server-url-desc": "Tu servidor OpenTodo (ej. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acceso completo desde Ajustes \u2192 Integraciones \u2192 Tokens API",
  "settings.connect": "Conexi\xF3n",
  "settings.connect-desc": "Probar la conexi\xF3n e iniciar la sincronizaci\xF3n",
  "settings.connect-btn": "Conectar"
};
var templates4 = {
  "show-more": (n) => `Ver m\xE1s (${n})`,
  "task-count": (open, done) => {
    let s = `${open} tarea${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} completada${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Error de renderizado: ${msg}`,
  "filter-error": (msg) => `Error de filtro: ${msg}`,
  "task-created": (title) => `Tarea creada: ${title}`,
  "create-failed": (msg) => `Error al crear: ${msg}`,
  "connect-failed": (msg) => `Error de conexi\xF3n: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: error de conexi\xF3n \u2014 ${msg}`,
  "connected": (version) => `Conectado a OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Conectado a ${url} como ${user} \xB7 OpenTodo ${version}`
};

// src/i18n/it.ts
var strings5 = {
  "loading": "Caricamento\u2026",
  "empty": "Nessuna attivit\xE0 corrisponde a questo filtro.",
  "refresh": "Aggiorna",
  "add-task": "Aggiungi un'attivit\xE0\u2026",
  "settings.connected": "Connesso",
  "settings.disconnect": "Disconnetti",
  "settings.disconnect-desc": "Il token, i progetti e le etichette nella cache verranno rimossi da questo dispositivo.",
  "settings.disconnect-btn": "Disconnetti",
  "settings.default-project": "Progetto predefinito",
  "settings.default-project-desc": "Progetto per le attivit\xE0 create senza filtro di progetto (vuoto = Inbox)",
  "settings.server-url": "Indirizzo del server",
  "settings.server-url-desc": "Il tuo server OpenTodo (es. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token di accesso completo da Impostazioni \u2192 Integrazioni \u2192 Token API",
  "settings.connect": "Connessione",
  "settings.connect-desc": "Testare la connessione e avviare la sincronizzazione",
  "settings.connect-btn": "Connetti"
};
var templates5 = {
  "show-more": (n) => `Mostra di pi\xF9 (${n})`,
  "task-count": (open, done) => {
    let s = `${open} attivit\xE0`;
    if (done > 0) s += ` \xB7 ${done} completat${done !== 1 ? "e" : "a"}`;
    return s;
  },
  "render-error": (msg) => `Errore di rendering: ${msg}`,
  "filter-error": (msg) => `Errore di filtro: ${msg}`,
  "task-created": (title) => `Attivit\xE0 creata: ${title}`,
  "create-failed": (msg) => `Creazione fallita: ${msg}`,
  "connect-failed": (msg) => `Connessione fallita: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: connessione fallita \u2014 ${msg}`,
  "connected": (version) => `Connesso a OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Connesso a ${url} come ${user} \xB7 OpenTodo ${version}`
};

// src/i18n/nl.ts
var strings6 = {
  "loading": "Laden\u2026",
  "empty": "Geen taken komen overeen met dit filter.",
  "refresh": "Vernieuwen",
  "add-task": "Taak toevoegen\u2026",
  "settings.connected": "Verbonden",
  "settings.disconnect": "Verbinding verbreken",
  "settings.disconnect-desc": "Het token, projecten en labels in de cache worden van dit apparaat verwijderd.",
  "settings.disconnect-btn": "Verbreken",
  "settings.default-project": "Standaardproject",
  "settings.default-project-desc": "Project voor taken zonder projectfilter (leeg = Inbox)",
  "settings.server-url": "Serveradres",
  "settings.server-url-desc": "Uw OpenTodo-server (bijv. todo.example.com)",
  "settings.api-token": "API-token",
  "settings.api-token-desc": "Volledige-toegangstoken uit Instellingen \u2192 Integraties \u2192 API-tokens",
  "settings.connect": "Verbinding",
  "settings.connect-desc": "Verbinding testen en synchronisatie starten",
  "settings.connect-btn": "Verbinden"
};
var templates6 = {
  "show-more": (n) => `Meer tonen (${n})`,
  "task-count": (open, done) => {
    let s = `${open} ta${open !== 1 ? "ken" : "ak"}`;
    if (done > 0) s += ` \xB7 ${done} voltooid`;
    return s;
  },
  "render-error": (msg) => `Weergavefout: ${msg}`,
  "filter-error": (msg) => `Filterfout: ${msg}`,
  "task-created": (title) => `Taak aangemaakt: ${title}`,
  "create-failed": (msg) => `Aanmaken mislukt: ${msg}`,
  "connect-failed": (msg) => `Verbinding mislukt: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: verbinding mislukt \u2014 ${msg}`,
  "connected": (version) => `Verbonden met OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Verbonden met ${url} als ${user} \xB7 OpenTodo ${version}`
};

// src/i18n/pl.ts
var strings7 = {
  "loading": "\u0141adowanie\u2026",
  "empty": "\u017Badne zadanie nie pasuje do tego filtra.",
  "refresh": "Od\u015Bwie\u017C",
  "add-task": "Dodaj zadanie\u2026",
  "settings.connected": "Po\u0142\u0105czono",
  "settings.disconnect": "Roz\u0142\u0105cz",
  "settings.disconnect-desc": "Token, zapisane projekty i etykiety zostan\u0105 usuni\u0119te z tego urz\u0105dzenia.",
  "settings.disconnect-btn": "Roz\u0142\u0105cz",
  "settings.default-project": "Domy\u015Blny projekt",
  "settings.default-project-desc": "Projekt dla zada\u0144 tworzonych bez filtra projektu (puste = Inbox)",
  "settings.server-url": "Adres serwera",
  "settings.server-url-desc": "Tw\xF3j serwer OpenTodo (np. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token pe\u0142nego dost\u0119pu z Ustawienia \u2192 Integracje \u2192 Tokeny API",
  "settings.connect": "Po\u0142\u0105czenie",
  "settings.connect-desc": "Przetestuj po\u0142\u0105czenie i rozpocznij synchronizacj\u0119",
  "settings.connect-btn": "Po\u0142\u0105cz"
};
var templates7 = {
  "show-more": (n) => `Poka\u017C wi\u0119cej (${n})`,
  "task-count": (open, done) => {
    let s = `${open} zadani${open === 1 ? "e" : "a"}`;
    if (done > 0) s += ` \xB7 ${done} uko\u0144czon${done === 1 ? "e" : "ych"}`;
    return s;
  },
  "render-error": (msg) => `B\u0142\u0105d renderowania: ${msg}`,
  "filter-error": (msg) => `B\u0142\u0105d filtra: ${msg}`,
  "task-created": (title) => `Zadanie utworzone: ${title}`,
  "create-failed": (msg) => `Tworzenie nie powiod\u0142o si\u0119: ${msg}`,
  "connect-failed": (msg) => `Po\u0142\u0105czenie nie powiod\u0142o si\u0119: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: po\u0142\u0105czenie nie powiod\u0142o si\u0119 \u2014 ${msg}`,
  "connected": (version) => `Po\u0142\u0105czono z OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Po\u0142\u0105czono z ${url} jako ${user} \xB7 OpenTodo ${version}`
};

// src/i18n/pt.ts
var strings8 = {
  "loading": "Carregando\u2026",
  "empty": "Nenhuma tarefa corresponde a este filtro.",
  "refresh": "Atualizar",
  "add-task": "Adicionar tarefa\u2026",
  "settings.connected": "Conectado",
  "settings.disconnect": "Desconectar",
  "settings.disconnect-desc": "O token, projetos e etiquetas em cache ser\xE3o removidos deste dispositivo.",
  "settings.disconnect-btn": "Desconectar",
  "settings.default-project": "Projeto padr\xE3o",
  "settings.default-project-desc": "Projeto para tarefas criadas sem filtro de projeto (vazio = Inbox)",
  "settings.server-url": "Endere\xE7o do servidor",
  "settings.server-url-desc": "Seu servidor OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acesso completo em Configura\xE7\xF5es \u2192 Integra\xE7\xF5es \u2192 Tokens API",
  "settings.connect": "Conex\xE3o",
  "settings.connect-desc": "Testar a conex\xE3o e iniciar a sincroniza\xE7\xE3o",
  "settings.connect-btn": "Conectar"
};
var templates8 = {
  "show-more": (n) => `Ver mais (${n})`,
  "task-count": (open, done) => {
    let s = `${open} tarefa${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` \xB7 ${done} conclu\xEDda${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Erro de renderiza\xE7\xE3o: ${msg}`,
  "filter-error": (msg) => `Erro de filtro: ${msg}`,
  "task-created": (title) => `Tarefa criada: ${title}`,
  "create-failed": (msg) => `Falha ao criar: ${msg}`,
  "connect-failed": (msg) => `Falha na conex\xE3o: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: falha na conex\xE3o \u2014 ${msg}`,
  "connected": (version) => `Conectado ao OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Conectado a ${url} como ${user} \xB7 OpenTodo ${version}`
};

// src/i18n/tr.ts
var strings9 = {
  "loading": "Y\xFCkleniyor\u2026",
  "empty": "Bu filtreyle e\u015Fle\u015Fen g\xF6rev yok.",
  "refresh": "Yenile",
  "add-task": "G\xF6rev ekle\u2026",
  "settings.connected": "Ba\u011Fland\u0131",
  "settings.disconnect": "Ba\u011Flant\u0131y\u0131 kes",
  "settings.disconnect-desc": "Token, \xF6nbelle\u011Fe al\u0131nm\u0131\u015F projeler ve etiketler bu cihazdan kald\u0131r\u0131lacak.",
  "settings.disconnect-btn": "Ba\u011Flant\u0131y\u0131 kes",
  "settings.default-project": "Varsay\u0131lan proje",
  "settings.default-project-desc": "Proje filtresi olmadan olu\u015Fturulan g\xF6revler i\xE7in proje (bo\u015F = Inbox)",
  "settings.server-url": "Sunucu adresi",
  "settings.server-url-desc": "OpenTodo sunucunuz (\xF6r. todo.example.com)",
  "settings.api-token": "API anahtar\u0131",
  "settings.api-token-desc": "Ayarlar \u2192 Entegrasyonlar \u2192 API anahtarlar\u0131'ndan tam eri\u015Fim anahtar\u0131",
  "settings.connect": "Ba\u011Flant\u0131",
  "settings.connect-desc": "Ba\u011Flant\u0131y\u0131 test et ve senkronizasyonu ba\u015Flat",
  "settings.connect-btn": "Ba\u011Flan"
};
var templates9 = {
  "show-more": (n) => `Daha fazla g\xF6ster (${n})`,
  "task-count": (open, done) => {
    let s = `${open} g\xF6rev`;
    if (done > 0) s += ` \xB7 ${done} tamamland\u0131`;
    return s;
  },
  "render-error": (msg) => `G\xF6r\xFCnt\xFCleme hatas\u0131: ${msg}`,
  "filter-error": (msg) => `Filtre hatas\u0131: ${msg}`,
  "task-created": (title) => `G\xF6rev olu\u015Fturuldu: ${title}`,
  "create-failed": (msg) => `Olu\u015Fturma ba\u015Far\u0131s\u0131z: ${msg}`,
  "connect-failed": (msg) => `Ba\u011Flant\u0131 ba\u015Far\u0131s\u0131z: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: ba\u011Flant\u0131 ba\u015Far\u0131s\u0131z \u2014 ${msg}`,
  "connected": (version) => `OpenTodo ${version} ile ba\u011Fland\u0131`,
  "settings.connected-desc": (url, user, version) => `${url} adresine ${user} olarak ba\u011Fland\u0131 \xB7 OpenTodo ${version}`
};

// src/i18n/ru.ts
var strings10 = {
  "loading": "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430\u2026",
  "empty": "\u041D\u0435\u0442 \u0437\u0430\u0434\u0430\u0447, \u0441\u043E\u043E\u0442\u0432\u0435\u0442\u0441\u0442\u0432\u0443\u044E\u0449\u0438\u0445 \u044D\u0442\u043E\u043C\u0443 \u0444\u0438\u043B\u044C\u0442\u0440\u0443.",
  "refresh": "\u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C",
  "add-task": "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443\u2026",
  "settings.connected": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E",
  "settings.disconnect": "\u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F",
  "settings.disconnect-desc": "\u0422\u043E\u043A\u0435\u043D, \u043A\u044D\u0448\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0435 \u043F\u0440\u043E\u0435\u043A\u0442\u044B \u0438 \u043C\u0435\u0442\u043A\u0438 \u0431\u0443\u0434\u0443\u0442 \u0443\u0434\u0430\u043B\u0435\u043D\u044B \u0441 \u044D\u0442\u043E\u0433\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430.",
  "settings.disconnect-btn": "\u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C",
  "settings.default-project": "\u041F\u0440\u043E\u0435\u043A\u0442 \u043F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E",
  "settings.default-project-desc": "\u041F\u0440\u043E\u0435\u043A\u0442 \u0434\u043B\u044F \u0437\u0430\u0434\u0430\u0447, \u0441\u043E\u0437\u0434\u0430\u043D\u043D\u044B\u0445 \u0431\u0435\u0437 \u0444\u0438\u043B\u044C\u0442\u0440\u0430 \u043F\u0440\u043E\u0435\u043A\u0442\u0430 (\u043F\u0443\u0441\u0442\u043E = Inbox)",
  "settings.server-url": "\u0410\u0434\u0440\u0435\u0441 \u0441\u0435\u0440\u0432\u0435\u0440\u0430",
  "settings.server-url-desc": "\u0412\u0430\u0448 \u0441\u0435\u0440\u0432\u0435\u0440 OpenTodo (\u043D\u0430\u043F\u0440. todo.example.com)",
  "settings.api-token": "API-\u0442\u043E\u043A\u0435\u043D",
  "settings.api-token-desc": "\u0422\u043E\u043A\u0435\u043D \u043F\u043E\u043B\u043D\u043E\u0433\u043E \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u0438\u0437 \u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u2192 \u0418\u043D\u0442\u0435\u0433\u0440\u0430\u0446\u0438\u0438 \u2192 API-\u0442\u043E\u043A\u0435\u043D\u044B",
  "settings.connect": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435",
  "settings.connect-desc": "\u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u0438 \u0437\u0430\u043F\u0443\u0441\u0442\u0438\u0442\u044C \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0430\u0446\u0438\u044E",
  "settings.connect-btn": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C"
};
var templates10 = {
  "show-more": (n) => `\u041F\u043E\u043A\u0430\u0437\u0430\u0442\u044C \u0435\u0449\u0451 (${n})`,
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
  "connect-failed": (msg) => `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: \u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F \u2014 ${msg}`,
  "connected": (version) => `\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E \u043A OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E \u043A ${url} \u043A\u0430\u043A ${user} \xB7 OpenTodo ${version}`
};

// src/i18n/ro.ts
var strings11 = {
  "loading": "Se \xEEncarc\u0103\u2026",
  "empty": "Nicio sarcin\u0103 nu corespunde acestui filtru.",
  "refresh": "Re\xEEmprosp\u0103tare",
  "add-task": "Adaug\u0103 o sarcin\u0103\u2026",
  "settings.connected": "Conectat",
  "settings.disconnect": "Deconectare",
  "settings.disconnect-desc": "Tokenul, proiectele \u0219i etichetele din cache vor fi \u0219terse de pe acest dispozitiv.",
  "settings.disconnect-btn": "Deconecteaz\u0103",
  "settings.default-project": "Proiect implicit",
  "settings.default-project-desc": "Proiect pentru sarcinile create f\u0103r\u0103 filtru de proiect (gol = Inbox)",
  "settings.server-url": "Adresa serverului",
  "settings.server-url-desc": "Serverul dumneavoastr\u0103 OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acces complet din Set\u0103ri \u2192 Integr\u0103ri \u2192 Tokenuri API",
  "settings.connect": "Conectare",
  "settings.connect-desc": "Testeaz\u0103 conexiunea \u0219i porne\u0219te sincronizarea",
  "settings.connect-btn": "Conecteaz\u0103"
};
var templates11 = {
  "show-more": (n) => `Arat\u0103 mai multe (${n})`,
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
  "connect-failed": (msg) => `Conexiune e\u0219uat\u0103: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: conexiune e\u0219uat\u0103 \u2014 ${msg}`,
  "connected": (version) => `Conectat la OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `Conectat la ${url} ca ${user} \xB7 OpenTodo ${version}`
};

// src/i18n/ja.ts
var strings12 = {
  "loading": "\u8AAD\u307F\u8FBC\u307F\u4E2D\u2026",
  "empty": "\u3053\u306E\u30D5\u30A3\u30EB\u30BF\u30FC\u306B\u4E00\u81F4\u3059\u308B\u30BF\u30B9\u30AF\u306F\u3042\u308A\u307E\u305B\u3093\u3002",
  "refresh": "\u66F4\u65B0",
  "add-task": "\u30BF\u30B9\u30AF\u3092\u8FFD\u52A0\u2026",
  "settings.connected": "\u63A5\u7D9A\u6E08\u307F",
  "settings.disconnect": "\u5207\u65AD",
  "settings.disconnect-desc": "\u30C8\u30FC\u30AF\u30F3\u3001\u30AD\u30E3\u30C3\u30B7\u30E5\u3055\u308C\u305F\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3068\u30E9\u30D9\u30EB\u304C\u3053\u306E\u30C7\u30D0\u30A4\u30B9\u304B\u3089\u524A\u9664\u3055\u308C\u307E\u3059\u3002",
  "settings.disconnect-btn": "\u5207\u65AD\u3059\u308B",
  "settings.default-project": "\u30C7\u30D5\u30A9\u30EB\u30C8\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8",
  "settings.default-project-desc": "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u30D5\u30A3\u30EB\u30BF\u30FC\u306A\u3057\u3067\u4F5C\u6210\u3055\u308C\u305F\u30BF\u30B9\u30AF\u7528\u306E\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\uFF08\u7A7A = Inbox\uFF09",
  "settings.server-url": "\u30B5\u30FC\u30D0\u30FC\u30A2\u30C9\u30EC\u30B9",
  "settings.server-url-desc": "OpenTodo\u30B5\u30FC\u30D0\u30FC\uFF08\u4F8B\uFF1Atodo.example.com\uFF09",
  "settings.api-token": "API\u30C8\u30FC\u30AF\u30F3",
  "settings.api-token-desc": "\u8A2D\u5B9A \u2192 \u9023\u643A \u2192 API\u30C8\u30FC\u30AF\u30F3\u304B\u3089\u30D5\u30EB\u30A2\u30AF\u30BB\u30B9\u30C8\u30FC\u30AF\u30F3\u3092\u53D6\u5F97",
  "settings.connect": "\u63A5\u7D9A",
  "settings.connect-desc": "\u63A5\u7D9A\u3092\u30C6\u30B9\u30C8\u3057\u3066\u540C\u671F\u3092\u958B\u59CB\u3059\u308B",
  "settings.connect-btn": "\u63A5\u7D9A\u3059\u308B"
};
var templates12 = {
  "show-more": (n) => `\u3055\u3089\u306B\u8868\u793A\uFF08${n}\uFF09`,
  "task-count": (open, done) => {
    let s = `${open}\u4EF6\u306E\u30BF\u30B9\u30AF`;
    if (done > 0) s += ` \xB7 ${done}\u4EF6\u5B8C\u4E86`;
    return s;
  },
  "render-error": (msg) => `\u8868\u793A\u30A8\u30E9\u30FC\uFF1A${msg}`,
  "filter-error": (msg) => `\u30D5\u30A3\u30EB\u30BF\u30FC\u30A8\u30E9\u30FC\uFF1A${msg}`,
  "task-created": (title) => `\u30BF\u30B9\u30AF\u3092\u4F5C\u6210\u3057\u307E\u3057\u305F\uFF1A${title}`,
  "create-failed": (msg) => `\u4F5C\u6210\u306B\u5931\u6557\u3057\u307E\u3057\u305F\uFF1A${msg}`,
  "connect-failed": (msg) => `\u63A5\u7D9A\u306B\u5931\u6557\u3057\u307E\u3057\u305F\uFF1A${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes\uFF1A\u63A5\u7D9A\u306B\u5931\u6557\u3057\u307E\u3057\u305F \u2014 ${msg}`,
  "connected": (version) => `OpenTodo ${version} \u306B\u63A5\u7D9A\u3057\u307E\u3057\u305F`,
  "settings.connected-desc": (url, user, version) => `${url} \u306B ${user} \u3068\u3057\u3066\u63A5\u7D9A\u6E08\u307F \xB7 OpenTodo ${version}`
};

// src/i18n/zh-TW.ts
var strings13 = {
  "loading": "\u8F09\u5165\u4E2D\u2026",
  "empty": "\u6C92\u6709\u7B26\u5408\u6B64\u7BE9\u9078\u689D\u4EF6\u7684\u4EFB\u52D9\u3002",
  "refresh": "\u91CD\u65B0\u6574\u7406",
  "add-task": "\u65B0\u589E\u4EFB\u52D9\u2026",
  "settings.connected": "\u5DF2\u9023\u7DDA",
  "settings.disconnect": "\u4E2D\u65B7\u9023\u7DDA",
  "settings.disconnect-desc": "\u6B0A\u6756\u3001\u5FEB\u53D6\u7684\u5C08\u6848\u548C\u6A19\u7C64\u5C07\u5F9E\u6B64\u88DD\u7F6E\u4E2D\u79FB\u9664\u3002",
  "settings.disconnect-btn": "\u4E2D\u65B7\u9023\u7DDA",
  "settings.default-project": "\u9810\u8A2D\u5C08\u6848",
  "settings.default-project-desc": "\u672A\u6307\u5B9A\u5C08\u6848\u7BE9\u9078\u6642\u5EFA\u7ACB\u4EFB\u52D9\u6240\u7528\u7684\u5C08\u6848\uFF08\u7A7A\u767D = Inbox\uFF09",
  "settings.server-url": "\u4F3A\u670D\u5668\u4F4D\u5740",
  "settings.server-url-desc": "\u60A8\u7684 OpenTodo \u4F3A\u670D\u5668\uFF08\u4F8B\u5982 todo.example.com\uFF09",
  "settings.api-token": "API \u6B0A\u6756",
  "settings.api-token-desc": "\u5F9E\u8A2D\u5B9A \u2192 \u6574\u5408 \u2192 API \u6B0A\u6756\u53D6\u5F97\u5B8C\u6574\u5B58\u53D6\u6B0A\u6756",
  "settings.connect": "\u9023\u7DDA",
  "settings.connect-desc": "\u6E2C\u8A66\u9023\u7DDA\u4E26\u958B\u59CB\u540C\u6B65",
  "settings.connect-btn": "\u9023\u7DDA"
};
var templates13 = {
  "show-more": (n) => `\u986F\u793A\u66F4\u591A\uFF08${n}\uFF09`,
  "task-count": (open, done) => {
    let s = `${open} \u500B\u4EFB\u52D9`;
    if (done > 0) s += ` \xB7 ${done} \u500B\u5DF2\u5B8C\u6210`;
    return s;
  },
  "render-error": (msg) => `\u986F\u793A\u932F\u8AA4\uFF1A${msg}`,
  "filter-error": (msg) => `\u7BE9\u9078\u932F\u8AA4\uFF1A${msg}`,
  "task-created": (title) => `\u5DF2\u5EFA\u7ACB\u4EFB\u52D9\uFF1A${title}`,
  "create-failed": (msg) => `\u5EFA\u7ACB\u5931\u6557\uFF1A${msg}`,
  "connect-failed": (msg) => `\u9023\u7DDA\u5931\u6557\uFF1A${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes\uFF1A\u9023\u7DDA\u5931\u6557 \u2014 ${msg}`,
  "connected": (version) => `\u5DF2\u9023\u7DDA\u81F3 OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) => `\u5DF2\u9023\u7DDA\u81F3 ${url}\uFF0C\u4F7F\u7528\u8005 ${user} \xB7 OpenTodo ${version}`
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
  try {
    const stored = window.localStorage.getItem("language");
    if (stored) return stored.slice(0, 2);
  } catch {
  }
  return navigator.language.slice(0, 2);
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
      el.createDiv({ cls: "opentodo-loading", text: t("loading") });
      return;
    }
    const allTasks = Array.from(this.engine.tasks.values());
    let matched = evaluateFilter(this.filter, allTasks, this.engine);
    matched = matched.filter((t2) => !t2.parent_id);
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
      switch (this.sortMode) {
        case "due":
          if (a.due && b.due) return a.due.date.localeCompare(b.due.date);
          if (a.due && !b.due) return -1;
          if (!a.due && b.due) return 1;
          return 0;
        case "created":
          return a.created_at - b.created_at;
        case "title":
          return a.title.localeCompare(b.title);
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
    const openCount = matched.filter((t2) => !t2.completed_at).length;
    const doneCount = matched.filter((t2) => t2.completed_at).length;
    const countEl = header.createSpan({ cls: "ot-count" });
    countEl.setText(tf("task-count")(openCount, doneCount));
    const sep = header.createSpan({ cls: "ot-header-sep", text: "\xB7" });
    const refreshBtn = header.createEl("button", { cls: "ot-refresh-btn" });
    (0, import_obsidian2.setIcon)(refreshBtn, "refresh-cw");
    refreshBtn.setAttribute("aria-label", t("refresh"));
    refreshBtn.addEventListener("click", () => this.render());
    this.renderNewTaskInput(el);
    if (matched.length === 0) {
      el.createDiv({ cls: "ot-empty", text: t("empty") });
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
    if (depth > 0) {
      row.addClass("ot-task--subtask");
    }
    if (children && children.length > 0) {
      row.addClass("ot-task--has-subtasks");
    }
    if (task.completed_at) row.addClass("ot-task--done");
    if (task.due && !task.completed_at) {
      const todayStr3 = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
      if (task.due.date < todayStr3) {
        row.addClass("ot-task--overdue");
      } else if (task.due.date === todayStr3) {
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
      placeholder: t("add-task")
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
    setLocale();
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
      new import_obsidian3.Notice(tf("sync-failed")(msg));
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
      new import_obsidian3.Notice(tf("task-created")(task.title));
      return task;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      new import_obsidian3.Notice(tf("create-failed")(msg));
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
    const statusSetting = new import_obsidian3.Setting(containerEl).setName(t("settings.connected")).setDesc(tf("settings.connected-desc")(serverUrl, user, version));
    statusSetting.descEl.addClass("opentodo-connected-status");
    new import_obsidian3.Setting(containerEl).setName(t("settings.disconnect")).setDesc(t("settings.disconnect-desc")).addButton(
      (btn) => btn.setButtonText(t("settings.disconnect-btn")).setWarning().onClick(async () => {
        await this.plugin.disconnect();
        this.display();
      })
    );
    new import_obsidian3.Setting(containerEl).setName(t("settings.default-project")).setDesc(t("settings.default-project-desc")).addText(
      (text) => text.setPlaceholder("Inbox").setValue(this.plugin.settings.defaultProjectId ?? "").onChange(async (value) => {
        this.plugin.settings.defaultProjectId = value || null;
        await this.plugin.saveSettings();
      })
    );
  }
  displayLoginForm(containerEl) {
    new import_obsidian3.Setting(containerEl).setName(t("settings.server-url")).setDesc(t("settings.server-url-desc")).addText(
      (text) => text.setPlaceholder("todo.example.com").setValue(this.plugin.settings.serverUrl).onChange(async (value) => {
        this.plugin.settings.serverUrl = value;
        await this.plugin.saveSettings();
      })
    );
    new import_obsidian3.Setting(containerEl).setName(t("settings.api-token")).setDesc(t("settings.api-token-desc")).addText((text) => {
      text.setPlaceholder("ot_\u2026").setValue(this.plugin.settings.apiToken).onChange(async (value) => {
        this.plugin.settings.apiToken = value;
        await this.plugin.saveSettings();
      });
      text.inputEl.type = "password";
    });
    new import_obsidian3.Setting(containerEl).setName(t("settings.connect")).setDesc(t("settings.connect-desc")).addButton(
      (btn) => btn.setButtonText(t("settings.connect-btn")).onClick(async () => {
        this.plugin.api.updateCredentials(
          this.plugin.settings.serverUrl,
          this.plugin.settings.apiToken
        );
        try {
          const [health, me] = await Promise.all([
            this.plugin.api.healthz(),
            this.plugin.api.me()
          ]);
          const userName = me.user?.name ?? me.user?.email ?? "?";
          this.plugin.settings.connectedUser = userName;
          this.plugin.settings.connectedVersion = `v${health.version}`;
          await this.plugin.saveSettings();
          new import_obsidian3.Notice(tf("connected")(health.version));
          await this.plugin.restartSync();
          this.display();
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          new import_obsidian3.Notice(tf("connect-failed")(msg));
        }
      })
    );
  }
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL21haW4udHMiLCAic3JjL3R5cGVzLnRzIiwgInNyYy9hcGkudHMiLCAic3JjL3N5bmMudHMiLCAic3JjL3JlbmRlcmVyLnRzIiwgInNyYy9maWx0ZXIvcGFyc2VyLnRzIiwgInNyYy9maWx0ZXIvZXZhbHVhdG9yLnRzIiwgInNyYy9maWx0ZXIvZGVmYXVsdHMudHMiLCAic3JjL3F1aWNrYWRkLnRzIiwgInNyYy9pMThuL2ZyLnRzIiwgInNyYy9pMThuL2VuLnRzIiwgInNyYy9pMThuL2RlLnRzIiwgInNyYy9pMThuL2VzLnRzIiwgInNyYy9pMThuL2l0LnRzIiwgInNyYy9pMThuL25sLnRzIiwgInNyYy9pMThuL3BsLnRzIiwgInNyYy9pMThuL3B0LnRzIiwgInNyYy9pMThuL3RyLnRzIiwgInNyYy9pMThuL3J1LnRzIiwgInNyYy9pMThuL3JvLnRzIiwgInNyYy9pMThuL2phLnRzIiwgInNyYy9pMThuL3poLVRXLnRzIiwgInNyYy9pMThuL2luZGV4LnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJpbXBvcnQgeyBQbHVnaW4sIFBsdWdpblNldHRpbmdUYWIsIFNldHRpbmcsIE5vdGljZSwgQXBwIH0gZnJvbSBcIm9ic2lkaWFuXCI7XG5pbXBvcnQgdHlwZSB7IFBsdWdpblNldHRpbmdzLCBUYXNrLCBEdWVEYXRlIH0gZnJvbSBcIi4vdHlwZXNcIjtcbmltcG9ydCB7IERFRkFVTFRfU0VUVElOR1MgfSBmcm9tIFwiLi90eXBlc1wiO1xuaW1wb3J0IHsgT3BlblRvZG9BUEkgfSBmcm9tIFwiLi9hcGlcIjtcbmltcG9ydCB7IFN5bmNFbmdpbmUgfSBmcm9tIFwiLi9zeW5jXCI7XG5pbXBvcnQgeyBTaG9ydGNvZGVSZW5kZXJlciB9IGZyb20gXCIuL3JlbmRlcmVyXCI7XG5pbXBvcnQgeyBleHRyYWN0RGVmYXVsdHMgfSBmcm9tIFwiLi9maWx0ZXIvZGVmYXVsdHNcIjtcbmltcG9ydCB7IHQsIHRmLCBzZXRMb2NhbGUgfSBmcm9tIFwiLi9pMThuXCI7XG5cbmV4cG9ydCBkZWZhdWx0IGNsYXNzIE9wZW5Ub2RvU2hvcnRjb2Rlc1BsdWdpbiBleHRlbmRzIFBsdWdpbiB7XG4gIHNldHRpbmdzOiBQbHVnaW5TZXR0aW5ncyA9IHsgLi4uREVGQVVMVF9TRVRUSU5HUyB9O1xuICBhcGkhOiBPcGVuVG9kb0FQSTtcbiAgc3luYyE6IFN5bmNFbmdpbmU7XG4gIHByaXZhdGUgc3RhcnRlZCA9IGZhbHNlO1xuXG4gIGFzeW5jIG9ubG9hZCgpIHtcbiAgICBhd2FpdCB0aGlzLmxvYWRTZXR0aW5ncygpO1xuICAgIHNldExvY2FsZSgpO1xuXG4gICAgdGhpcy5hcGkgPSBuZXcgT3BlblRvZG9BUEkodGhpcy5zZXR0aW5ncy5zZXJ2ZXJVcmwsIHRoaXMuc2V0dGluZ3MuYXBpVG9rZW4pO1xuICAgIHRoaXMuc3luYyA9IG5ldyBTeW5jRW5naW5lKHRoaXMuYXBpLCB7XG4gICAgICBwb2xsSW50ZXJ2YWxDb25uZWN0ZWQ6IHRoaXMuc2V0dGluZ3MucG9sbEludGVydmFsQ29ubmVjdGVkLFxuICAgICAgcG9sbEludGVydmFsRGlzY29ubmVjdGVkOiB0aGlzLnNldHRpbmdzLnBvbGxJbnRlcnZhbERpc2Nvbm5lY3RlZCxcbiAgICB9KTtcblxuICAgIHRoaXMucmVnaXN0ZXJNYXJrZG93bkNvZGVCbG9ja1Byb2Nlc3NvcihcIm9wZW50b2RvXCIsIChzb3VyY2UsIGVsLCBjdHgpID0+IHtcbiAgICAgIGNvbnN0IHJlbmRlcmVyID0gbmV3IFNob3J0Y29kZVJlbmRlcmVyKFxuICAgICAgICBlbCxcbiAgICAgICAgc291cmNlLFxuICAgICAgICB0aGlzLnN5bmMsXG4gICAgICAgIHRoaXMuc2VydmVyQmFzZVVybCgpLFxuICAgICAgICAodGl0bGUsIGRlZmF1bHRzLCBsYWJlbHMsIHByaW9yaXR5KSA9PiB0aGlzLmNyZWF0ZVRhc2sodGl0bGUsIHsgLi4uZGVmYXVsdHMsIHNvdXJjZVBhdGg6IGN0eC5zb3VyY2VQYXRoIH0sIGxhYmVscywgcHJpb3JpdHkpLFxuICAgICAgICBjdHguc291cmNlUGF0aCxcbiAgICAgICAgdGhpcy5hcHAudmF1bHQuZ2V0TmFtZSgpLFxuICAgICAgKTtcbiAgICAgIGN0eC5hZGRDaGlsZChyZW5kZXJlcik7XG4gICAgfSk7XG5cbiAgICB0aGlzLmFkZFNldHRpbmdUYWIobmV3IE9wZW5Ub2RvU2V0dGluZ3NUYWIodGhpcy5hcHAsIHRoaXMpKTtcblxuICAgIGlmICh0aGlzLmFwaS5jb25maWd1cmVkKSB7XG4gICAgICB0aGlzLnN0YXJ0U3luYygpO1xuICAgIH1cbiAgfVxuXG4gIG9udW5sb2FkKCkge1xuICAgIHRoaXMuc3luYy5zdG9wKCk7XG4gICAgdGhpcy5zdGFydGVkID0gZmFsc2U7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIHN0YXJ0U3luYygpIHtcbiAgICBpZiAodGhpcy5zdGFydGVkKSByZXR1cm47XG4gICAgdGhpcy5zdGFydGVkID0gdHJ1ZTtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgdGhpcy5zeW5jLnN0YXJ0KCk7XG4gICAgfSBjYXRjaCAoZTogdW5rbm93bikge1xuICAgICAgY29uc3QgbXNnID0gZSBpbnN0YW5jZW9mIEVycm9yID8gZS5tZXNzYWdlIDogU3RyaW5nKGUpO1xuICAgICAgbmV3IE5vdGljZSh0ZihcInN5bmMtZmFpbGVkXCIpKG1zZykpO1xuICAgICAgdGhpcy5zdGFydGVkID0gZmFsc2U7XG4gICAgfVxuICB9XG5cbiAgYXN5bmMgcmVzdGFydFN5bmMoKSB7XG4gICAgdGhpcy5zeW5jLnN0b3AoKTtcbiAgICB0aGlzLnN0YXJ0ZWQgPSBmYWxzZTtcbiAgICB0aGlzLmFwaS51cGRhdGVDcmVkZW50aWFscyh0aGlzLnNldHRpbmdzLnNlcnZlclVybCwgdGhpcy5zZXR0aW5ncy5hcGlUb2tlbik7XG4gICAgdGhpcy5zeW5jID0gbmV3IFN5bmNFbmdpbmUodGhpcy5hcGksIHtcbiAgICAgIHBvbGxJbnRlcnZhbENvbm5lY3RlZDogdGhpcy5zZXR0aW5ncy5wb2xsSW50ZXJ2YWxDb25uZWN0ZWQsXG4gICAgICBwb2xsSW50ZXJ2YWxEaXNjb25uZWN0ZWQ6IHRoaXMuc2V0dGluZ3MucG9sbEludGVydmFsRGlzY29ubmVjdGVkLFxuICAgIH0pO1xuICAgIGlmICh0aGlzLmFwaS5jb25maWd1cmVkKSB7XG4gICAgICBhd2FpdCB0aGlzLnN0YXJ0U3luYygpO1xuICAgIH1cbiAgfVxuXG4gIGFzeW5jIGRpc2Nvbm5lY3QoKSB7XG4gICAgdGhpcy5zeW5jLnN0b3AoKTtcbiAgICB0aGlzLnN0YXJ0ZWQgPSBmYWxzZTtcbiAgICB0aGlzLnNldHRpbmdzLnNlcnZlclVybCA9IFwiXCI7XG4gICAgdGhpcy5zZXR0aW5ncy5hcGlUb2tlbiA9IFwiXCI7XG4gICAgdGhpcy5zZXR0aW5ncy5jb25uZWN0ZWRVc2VyID0gbnVsbDtcbiAgICB0aGlzLnNldHRpbmdzLmNvbm5lY3RlZFZlcnNpb24gPSBudWxsO1xuICAgIGF3YWl0IHRoaXMuc2F2ZVNldHRpbmdzKCk7XG4gICAgdGhpcy5hcGkudXBkYXRlQ3JlZGVudGlhbHMoXCJcIiwgXCJcIik7XG4gIH1cblxuICBzZXJ2ZXJCYXNlVXJsKCk6IHN0cmluZyB7XG4gICAgbGV0IHVybCA9IHRoaXMuc2V0dGluZ3Muc2VydmVyVXJsLnRyaW0oKTtcbiAgICBpZiAoIXVybC5zdGFydHNXaXRoKFwiaHR0cDovL1wiKSAmJiAhdXJsLnN0YXJ0c1dpdGgoXCJodHRwczovL1wiKSkge1xuICAgICAgdXJsID0gXCJodHRwczovL1wiICsgdXJsO1xuICAgIH1cbiAgICByZXR1cm4gdXJsLnJlcGxhY2UoL1xcLyskLywgXCJcIik7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGNyZWF0ZVRhc2soXG4gICAgdGl0bGU6IHN0cmluZyxcbiAgICBkZWZhdWx0czogeyBwcm9qZWN0SWQ6IHN0cmluZyB8IG51bGw7IGR1ZTogRHVlRGF0ZSB8IG51bGw7IHNvdXJjZVBhdGg/OiBzdHJpbmcgfSxcbiAgICBsYWJlbHM/OiBzdHJpbmdbXSxcbiAgICBwcmlvcml0eT86IG51bWJlciB8IG51bGwsXG4gICk6IFByb21pc2U8VGFzayB8IG51bGw+IHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgcGF5bG9hZDogUGFydGlhbDxUYXNrPiAmIHsgdGl0bGU6IHN0cmluZyB9ID0geyB0aXRsZSB9O1xuICAgICAgaWYgKGRlZmF1bHRzLnByb2plY3RJZCkgcGF5bG9hZC5wcm9qZWN0X2lkID0gZGVmYXVsdHMucHJvamVjdElkO1xuICAgICAgaWYgKGRlZmF1bHRzLmR1ZSkgcGF5bG9hZC5kdWUgPSBkZWZhdWx0cy5kdWU7XG4gICAgICBpZiAobGFiZWxzICYmIGxhYmVscy5sZW5ndGggPiAwKSBwYXlsb2FkLmxhYmVscyA9IGxhYmVscztcbiAgICAgIGlmIChwcmlvcml0eSAhPSBudWxsKSBwYXlsb2FkLnByaW9yaXR5ID0gcHJpb3JpdHk7XG4gICAgICBpZiAoZGVmYXVsdHMuc291cmNlUGF0aCkge1xuICAgICAgICBjb25zdCB2YXVsdE5hbWUgPSB0aGlzLmFwcC52YXVsdC5nZXROYW1lKCk7XG4gICAgICAgIHBheWxvYWQub3JpZ2luID0ge1xuICAgICAgICAgIGtpbmQ6IFwib2JzaWRpYW5cIixcbiAgICAgICAgICBpZDogZGVmYXVsdHMuc291cmNlUGF0aCxcbiAgICAgICAgICB1cmw6IGBvYnNpZGlhbjovL29wZW4/dmF1bHQ9JHtlbmNvZGVVUklDb21wb25lbnQodmF1bHROYW1lKX0mZmlsZT0ke2VuY29kZVVSSUNvbXBvbmVudChkZWZhdWx0cy5zb3VyY2VQYXRoKX1gLFxuICAgICAgICB9O1xuICAgICAgfVxuICAgICAgY29uc3QgdGFzayA9IGF3YWl0IHRoaXMuc3luYy5wdXNoQ3JlYXRlVGFzayhwYXlsb2FkKTtcbiAgICAgIG5ldyBOb3RpY2UodGYoXCJ0YXNrLWNyZWF0ZWRcIikodGFzay50aXRsZSkpO1xuICAgICAgcmV0dXJuIHRhc2s7XG4gICAgfSBjYXRjaCAoZTogdW5rbm93bikge1xuICAgICAgY29uc3QgbXNnID0gZSBpbnN0YW5jZW9mIEVycm9yID8gZS5tZXNzYWdlIDogU3RyaW5nKGUpO1xuICAgICAgbmV3IE5vdGljZSh0ZihcImNyZWF0ZS1mYWlsZWRcIikobXNnKSk7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG4gIH1cblxuICBhc3luYyBsb2FkU2V0dGluZ3MoKSB7XG4gICAgdGhpcy5zZXR0aW5ncyA9IE9iamVjdC5hc3NpZ24oe30sIERFRkFVTFRfU0VUVElOR1MsIGF3YWl0IHRoaXMubG9hZERhdGEoKSk7XG4gIH1cblxuICBhc3luYyBzYXZlU2V0dGluZ3MoKSB7XG4gICAgYXdhaXQgdGhpcy5zYXZlRGF0YSh0aGlzLnNldHRpbmdzKTtcbiAgfVxufVxuXG5jbGFzcyBPcGVuVG9kb1NldHRpbmdzVGFiIGV4dGVuZHMgUGx1Z2luU2V0dGluZ1RhYiB7XG4gIHBsdWdpbjogT3BlblRvZG9TaG9ydGNvZGVzUGx1Z2luO1xuXG4gIGNvbnN0cnVjdG9yKGFwcDogQXBwLCBwbHVnaW46IE9wZW5Ub2RvU2hvcnRjb2Rlc1BsdWdpbikge1xuICAgIHN1cGVyKGFwcCwgcGx1Z2luKTtcbiAgICB0aGlzLnBsdWdpbiA9IHBsdWdpbjtcbiAgfVxuXG4gIGRpc3BsYXkoKTogdm9pZCB7XG4gICAgY29uc3QgeyBjb250YWluZXJFbCB9ID0gdGhpcztcbiAgICBjb250YWluZXJFbC5lbXB0eSgpO1xuXG4gICAgY29uc3QgaXNDb25uZWN0ZWQgPSB0aGlzLnBsdWdpbi5hcGkuY29uZmlndXJlZCAmJiB0aGlzLnBsdWdpbi5zZXR0aW5ncy5jb25uZWN0ZWRVc2VyO1xuXG4gICAgaWYgKGlzQ29ubmVjdGVkKSB7XG4gICAgICB0aGlzLmRpc3BsYXlDb25uZWN0ZWRTdGF0ZShjb250YWluZXJFbCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMuZGlzcGxheUxvZ2luRm9ybShjb250YWluZXJFbCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBkaXNwbGF5Q29ubmVjdGVkU3RhdGUoY29udGFpbmVyRWw6IEhUTUxFbGVtZW50KSB7XG4gICAgY29uc3Qgc2VydmVyVXJsID0gdGhpcy5wbHVnaW4uc2VydmVyQmFzZVVybCgpO1xuICAgIGNvbnN0IHVzZXIgPSB0aGlzLnBsdWdpbi5zZXR0aW5ncy5jb25uZWN0ZWRVc2VyID8/IFwiXCI7XG4gICAgY29uc3QgdmVyc2lvbiA9IHRoaXMucGx1Z2luLnNldHRpbmdzLmNvbm5lY3RlZFZlcnNpb24gPz8gXCJcIjtcblxuICAgIGNvbnN0IHN0YXR1c1NldHRpbmcgPSBuZXcgU2V0dGluZyhjb250YWluZXJFbClcbiAgICAgIC5zZXROYW1lKHQoXCJzZXR0aW5ncy5jb25uZWN0ZWRcIikpXG4gICAgICAuc2V0RGVzYyh0ZihcInNldHRpbmdzLmNvbm5lY3RlZC1kZXNjXCIpKHNlcnZlclVybCwgdXNlciwgdmVyc2lvbikpO1xuICAgIHN0YXR1c1NldHRpbmcuZGVzY0VsLmFkZENsYXNzKFwib3BlbnRvZG8tY29ubmVjdGVkLXN0YXR1c1wiKTtcblxuICAgIG5ldyBTZXR0aW5nKGNvbnRhaW5lckVsKVxuICAgICAgLnNldE5hbWUodChcInNldHRpbmdzLmRpc2Nvbm5lY3RcIikpXG4gICAgICAuc2V0RGVzYyh0KFwic2V0dGluZ3MuZGlzY29ubmVjdC1kZXNjXCIpKVxuICAgICAgLmFkZEJ1dHRvbigoYnRuKSA9PlxuICAgICAgICBidG5cbiAgICAgICAgICAuc2V0QnV0dG9uVGV4dCh0KFwic2V0dGluZ3MuZGlzY29ubmVjdC1idG5cIikpXG4gICAgICAgICAgLnNldFdhcm5pbmcoKVxuICAgICAgICAgIC5vbkNsaWNrKGFzeW5jICgpID0+IHtcbiAgICAgICAgICAgIGF3YWl0IHRoaXMucGx1Z2luLmRpc2Nvbm5lY3QoKTtcbiAgICAgICAgICAgIHRoaXMuZGlzcGxheSgpO1xuICAgICAgICAgIH0pLFxuICAgICAgKTtcblxuICAgIG5ldyBTZXR0aW5nKGNvbnRhaW5lckVsKVxuICAgICAgLnNldE5hbWUodChcInNldHRpbmdzLmRlZmF1bHQtcHJvamVjdFwiKSlcbiAgICAgIC5zZXREZXNjKHQoXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3QtZGVzY1wiKSlcbiAgICAgIC5hZGRUZXh0KCh0ZXh0KSA9PlxuICAgICAgICB0ZXh0XG4gICAgICAgICAgLnNldFBsYWNlaG9sZGVyKFwiSW5ib3hcIilcbiAgICAgICAgICAuc2V0VmFsdWUodGhpcy5wbHVnaW4uc2V0dGluZ3MuZGVmYXVsdFByb2plY3RJZCA/PyBcIlwiKVxuICAgICAgICAgIC5vbkNoYW5nZShhc3luYyAodmFsdWUpID0+IHtcbiAgICAgICAgICAgIHRoaXMucGx1Z2luLnNldHRpbmdzLmRlZmF1bHRQcm9qZWN0SWQgPSB2YWx1ZSB8fCBudWxsO1xuICAgICAgICAgICAgYXdhaXQgdGhpcy5wbHVnaW4uc2F2ZVNldHRpbmdzKCk7XG4gICAgICAgICAgfSksXG4gICAgICApO1xuICB9XG5cbiAgcHJpdmF0ZSBkaXNwbGF5TG9naW5Gb3JtKGNvbnRhaW5lckVsOiBIVE1MRWxlbWVudCkge1xuICAgIG5ldyBTZXR0aW5nKGNvbnRhaW5lckVsKVxuICAgICAgLnNldE5hbWUodChcInNldHRpbmdzLnNlcnZlci11cmxcIikpXG4gICAgICAuc2V0RGVzYyh0KFwic2V0dGluZ3Muc2VydmVyLXVybC1kZXNjXCIpKVxuICAgICAgLmFkZFRleHQoKHRleHQpID0+XG4gICAgICAgIHRleHRcbiAgICAgICAgICAuc2V0UGxhY2Vob2xkZXIoXCJ0b2RvLmV4YW1wbGUuY29tXCIpXG4gICAgICAgICAgLnNldFZhbHVlKHRoaXMucGx1Z2luLnNldHRpbmdzLnNlcnZlclVybClcbiAgICAgICAgICAub25DaGFuZ2UoYXN5bmMgKHZhbHVlKSA9PiB7XG4gICAgICAgICAgICB0aGlzLnBsdWdpbi5zZXR0aW5ncy5zZXJ2ZXJVcmwgPSB2YWx1ZTtcbiAgICAgICAgICAgIGF3YWl0IHRoaXMucGx1Z2luLnNhdmVTZXR0aW5ncygpO1xuICAgICAgICAgIH0pLFxuICAgICAgKTtcblxuICAgIG5ldyBTZXR0aW5nKGNvbnRhaW5lckVsKVxuICAgICAgLnNldE5hbWUodChcInNldHRpbmdzLmFwaS10b2tlblwiKSlcbiAgICAgIC5zZXREZXNjKHQoXCJzZXR0aW5ncy5hcGktdG9rZW4tZGVzY1wiKSlcbiAgICAgIC5hZGRUZXh0KCh0ZXh0KSA9PiB7XG4gICAgICAgIHRleHRcbiAgICAgICAgICAuc2V0UGxhY2Vob2xkZXIoXCJvdF9cdTIwMjZcIilcbiAgICAgICAgICAuc2V0VmFsdWUodGhpcy5wbHVnaW4uc2V0dGluZ3MuYXBpVG9rZW4pXG4gICAgICAgICAgLm9uQ2hhbmdlKGFzeW5jICh2YWx1ZSkgPT4ge1xuICAgICAgICAgICAgdGhpcy5wbHVnaW4uc2V0dGluZ3MuYXBpVG9rZW4gPSB2YWx1ZTtcbiAgICAgICAgICAgIGF3YWl0IHRoaXMucGx1Z2luLnNhdmVTZXR0aW5ncygpO1xuICAgICAgICAgIH0pO1xuICAgICAgICB0ZXh0LmlucHV0RWwudHlwZSA9IFwicGFzc3dvcmRcIjtcbiAgICAgIH0pO1xuXG4gICAgbmV3IFNldHRpbmcoY29udGFpbmVyRWwpXG4gICAgICAuc2V0TmFtZSh0KFwic2V0dGluZ3MuY29ubmVjdFwiKSlcbiAgICAgIC5zZXREZXNjKHQoXCJzZXR0aW5ncy5jb25uZWN0LWRlc2NcIikpXG4gICAgICAuYWRkQnV0dG9uKChidG4pID0+XG4gICAgICAgIGJ0bi5zZXRCdXR0b25UZXh0KHQoXCJzZXR0aW5ncy5jb25uZWN0LWJ0blwiKSkub25DbGljayhhc3luYyAoKSA9PiB7XG4gICAgICAgICAgdGhpcy5wbHVnaW4uYXBpLnVwZGF0ZUNyZWRlbnRpYWxzKFxuICAgICAgICAgICAgdGhpcy5wbHVnaW4uc2V0dGluZ3Muc2VydmVyVXJsLFxuICAgICAgICAgICAgdGhpcy5wbHVnaW4uc2V0dGluZ3MuYXBpVG9rZW4sXG4gICAgICAgICAgKTtcbiAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgY29uc3QgW2hlYWx0aCwgbWVdID0gYXdhaXQgUHJvbWlzZS5hbGwoW1xuICAgICAgICAgICAgICB0aGlzLnBsdWdpbi5hcGkuaGVhbHRoeigpLFxuICAgICAgICAgICAgICB0aGlzLnBsdWdpbi5hcGkubWUoKSxcbiAgICAgICAgICAgIF0pO1xuICAgICAgICAgICAgY29uc3QgdXNlck5hbWUgPSAobWUudXNlciBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik/Lm5hbWUgYXMgc3RyaW5nXG4gICAgICAgICAgICAgID8/IChtZS51c2VyIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KT8uZW1haWwgYXMgc3RyaW5nXG4gICAgICAgICAgICAgID8/IFwiP1wiO1xuICAgICAgICAgICAgdGhpcy5wbHVnaW4uc2V0dGluZ3MuY29ubmVjdGVkVXNlciA9IHVzZXJOYW1lO1xuICAgICAgICAgICAgdGhpcy5wbHVnaW4uc2V0dGluZ3MuY29ubmVjdGVkVmVyc2lvbiA9IGB2JHtoZWFsdGgudmVyc2lvbn1gO1xuICAgICAgICAgICAgYXdhaXQgdGhpcy5wbHVnaW4uc2F2ZVNldHRpbmdzKCk7XG5cbiAgICAgICAgICAgIG5ldyBOb3RpY2UodGYoXCJjb25uZWN0ZWRcIikoaGVhbHRoLnZlcnNpb24pKTtcbiAgICAgICAgICAgIGF3YWl0IHRoaXMucGx1Z2luLnJlc3RhcnRTeW5jKCk7XG4gICAgICAgICAgICB0aGlzLmRpc3BsYXkoKTtcbiAgICAgICAgICB9IGNhdGNoIChlOiB1bmtub3duKSB7XG4gICAgICAgICAgICBjb25zdCBtc2cgPSBlIGluc3RhbmNlb2YgRXJyb3IgPyBlLm1lc3NhZ2UgOiBTdHJpbmcoZSk7XG4gICAgICAgICAgICBuZXcgTm90aWNlKHRmKFwiY29ubmVjdC1mYWlsZWRcIikobXNnKSk7XG4gICAgICAgICAgfVxuICAgICAgICB9KSxcbiAgICAgICk7XG4gIH1cbn1cbiIsICJleHBvcnQgaW50ZXJmYWNlIER1ZURhdGUge1xuICBkYXRlOiBzdHJpbmc7IC8vIFlZWVktTU0tRERcbiAgdGltZT86IHN0cmluZzsgLy8gSEg6TU1cbiAgdHo/OiBzdHJpbmc7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgVGFza09yaWdpbiB7XG4gIGtpbmQ6IFwidXJsXCIgfCBcImVtYWlsXCIgfCBcImlzc3VlXCIgfCBcImltcG9ydFwiIHwgXCJvYnNpZGlhblwiO1xuICBpZD86IHN0cmluZztcbiAgdXJsPzogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFRhc2sge1xuICBpZDogc3RyaW5nO1xuICB0aXRsZTogc3RyaW5nO1xuICBkZXNjcmlwdGlvbj86IHN0cmluZztcbiAgcHJvamVjdF9pZDogc3RyaW5nIHwgbnVsbDtcbiAgcGFyZW50X2lkPzogc3RyaW5nIHwgbnVsbDtcbiAgc2VjdGlvbl9pZD86IHN0cmluZyB8IG51bGw7XG4gIHByaW9yaXR5OiBudW1iZXI7IC8vIDEtNCwgMT1oaWdoZXN0LCA0PWRlZmF1bHRcbiAgZHVlOiBEdWVEYXRlIHwgbnVsbDtcbiAgbGFiZWxzOiBzdHJpbmdbXTtcbiAgZXN0aW1hdGVfbWludXRlcz86IG51bWJlciB8IG51bGw7XG4gIGRlYWRsaW5lPzogc3RyaW5nIHwgbnVsbDsgLy8gWVlZWS1NTS1ERFxuICBzdGFydD86IHN0cmluZyB8IG51bGw7IC8vIFwic29tZWRheVwiLCBZWVlZLU1NLURELCBvciBudWxsXG4gIGV2ZW5pbmc/OiBib29sZWFuO1xuICBkYXlfcGFydD86IFwibW9ybmluZ1wiIHwgXCJhZnRlcm5vb25cIiB8IG51bGw7XG4gIGVuZXJneT86IFwiZGVlcFwiIHwgXCJtZWRpdW1cIiB8IFwibG93XCIgfCBudWxsO1xuICBibG9ja2VkX2J5Pzogc3RyaW5nW107XG4gIHJlY3VycmVuY2U/OiBzdHJpbmcgfCBudWxsO1xuICBoYWJpdD86IGJvb2xlYW47XG4gIGFzc2lnbmVlX2lkPzogc3RyaW5nIHwgbnVsbDtcbiAgb3JpZ2luPzogVGFza09yaWdpbiB8IG51bGw7XG4gIGZpZWxkcz86IFJlY29yZDxzdHJpbmcsIHVua25vd24+O1xuICBjb21wbGV0ZWRfYXQ6IG51bWJlciB8IG51bGw7IC8vIHVuaXggbXNcbiAgZGVsZXRlZF9hdDogbnVtYmVyIHwgbnVsbDsgLy8gdW5peCBtc1xuICBjcmVhdGVkX2F0OiBudW1iZXI7IC8vIHVuaXggbXNcbiAgcG9zaXRpb24/OiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgUHJvamVjdCB7XG4gIGlkOiBzdHJpbmc7XG4gIG5hbWU6IHN0cmluZztcbiAgcGFyZW50X2lkOiBzdHJpbmcgfCBudWxsO1xuICBhcmNoaXZlZD86IGJvb2xlYW47XG4gIGRlbGV0ZWRfYXQ6IG51bWJlciB8IG51bGw7XG4gIHBvc2l0aW9uPzogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIExhYmVsIHtcbiAgaWQ6IHN0cmluZztcbiAgbmFtZTogc3RyaW5nO1xuICBjb2xvcj86IHN0cmluZztcbiAgZGVsZXRlZF9hdDogbnVtYmVyIHwgbnVsbDtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBTZWN0aW9uIHtcbiAgaWQ6IHN0cmluZztcbiAgbmFtZTogc3RyaW5nO1xuICBwcm9qZWN0X2lkOiBzdHJpbmc7XG4gIGRlbGV0ZWRfYXQ6IG51bWJlciB8IG51bGw7XG4gIHBvc2l0aW9uPzogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFN5bmNPcCB7XG4gIGlkOiBzdHJpbmc7XG4gIGVudGl0eTogc3RyaW5nO1xuICBlbnRpdHlJZDogc3RyaW5nO1xuICBmaWVsZDogc3RyaW5nO1xuICB2YWx1ZTogdW5rbm93bjtcbiAgdHM6IG51bWJlcjtcbiAgZGV2aWNlOiBzdHJpbmc7XG4gIGFjdG9yPzogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFN5bmNSZXF1ZXN0IHtcbiAgZGV2aWNlOiBzdHJpbmc7XG4gIGN1cnNvcjogbnVtYmVyO1xuICBvcHM6IFN5bmNPcFtdO1xuICBmZWF0dXJlcz86IHN0cmluZ1tdO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFN5bmNSZXNwb25zZSB7XG4gIGFwcGxpZWQ6IG51bWJlcjtcbiAgZHVwbGljYXRlczogbnVtYmVyO1xuICBvcHM6IFN5bmNPcFtdO1xuICBjdXJzb3I6IG51bWJlcjtcbiAgaGFzTW9yZTogYm9vbGVhbjtcbiAgc2VydmVyVGltZTogbnVtYmVyO1xuICBnZW5lcmF0aW9uPzogc3RyaW5nO1xuICByZWplY3RlZD86IEFycmF5PHsgb3A6IHN0cmluZzsgcmVhc29uOiBzdHJpbmcgfT47XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgUGx1Z2luU2V0dGluZ3Mge1xuICBzZXJ2ZXJVcmw6IHN0cmluZztcbiAgYXBpVG9rZW46IHN0cmluZztcbiAgcG9sbEludGVydmFsQ29ubmVjdGVkOiBudW1iZXI7XG4gIHBvbGxJbnRlcnZhbERpc2Nvbm5lY3RlZDogbnVtYmVyO1xuICBkZWZhdWx0UHJvamVjdElkOiBzdHJpbmcgfCBudWxsO1xuICBjb25uZWN0ZWRVc2VyOiBzdHJpbmcgfCBudWxsO1xuICBjb25uZWN0ZWRWZXJzaW9uOiBzdHJpbmcgfCBudWxsO1xufVxuXG5leHBvcnQgY29uc3QgREVGQVVMVF9TRVRUSU5HUzogUGx1Z2luU2V0dGluZ3MgPSB7XG4gIHNlcnZlclVybDogXCJcIixcbiAgYXBpVG9rZW46IFwiXCIsXG4gIHBvbGxJbnRlcnZhbENvbm5lY3RlZDogMzAwXzAwMCxcbiAgcG9sbEludGVydmFsRGlzY29ubmVjdGVkOiAzMF8wMDAsXG4gIGRlZmF1bHRQcm9qZWN0SWQ6IG51bGwsXG4gIGNvbm5lY3RlZFVzZXI6IG51bGwsXG4gIGNvbm5lY3RlZFZlcnNpb246IG51bGwsXG59O1xuIiwgImltcG9ydCB7IHJlcXVlc3RVcmwsIFJlcXVlc3RVcmxQYXJhbSB9IGZyb20gXCJvYnNpZGlhblwiO1xuaW1wb3J0IHR5cGUgeyBUYXNrLCBQcm9qZWN0LCBMYWJlbCwgU2VjdGlvbiwgU3luY1JlcXVlc3QsIFN5bmNSZXNwb25zZSB9IGZyb20gXCIuL3R5cGVzXCI7XG5cbmV4cG9ydCBjbGFzcyBPcGVuVG9kb0FQSSB7XG4gIGNvbnN0cnVjdG9yKFxuICAgIHByaXZhdGUgc2VydmVyVXJsOiBzdHJpbmcsXG4gICAgcHJpdmF0ZSB0b2tlbjogc3RyaW5nLFxuICApIHt9XG5cbiAgdXBkYXRlQ3JlZGVudGlhbHMoc2VydmVyVXJsOiBzdHJpbmcsIHRva2VuOiBzdHJpbmcpIHtcbiAgICB0aGlzLnNlcnZlclVybCA9IHNlcnZlclVybDtcbiAgICB0aGlzLnRva2VuID0gdG9rZW47XG4gIH1cblxuICBnZXQgY29uZmlndXJlZCgpOiBib29sZWFuIHtcbiAgICByZXR1cm4gdGhpcy5zZXJ2ZXJVcmwubGVuZ3RoID4gMCAmJiB0aGlzLnRva2VuLmxlbmd0aCA+IDA7XG4gIH1cblxuICBwcml2YXRlIGJhc2VVcmwoKTogc3RyaW5nIHtcbiAgICBsZXQgdXJsID0gdGhpcy5zZXJ2ZXJVcmwudHJpbSgpO1xuICAgIGlmICghdXJsLnN0YXJ0c1dpdGgoXCJodHRwOi8vXCIpICYmICF1cmwuc3RhcnRzV2l0aChcImh0dHBzOi8vXCIpKSB7XG4gICAgICB1cmwgPSBcImh0dHBzOi8vXCIgKyB1cmw7XG4gICAgfVxuICAgIHJldHVybiB1cmwucmVwbGFjZSgvXFwvKyQvLCBcIlwiKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgcmVxdWVzdDxUPihwYXRoOiBzdHJpbmcsIG9wdGlvbnM6IFBhcnRpYWw8UmVxdWVzdFVybFBhcmFtPiA9IHt9KTogUHJvbWlzZTxUPiB7XG4gICAgY29uc3QgdXJsID0gdGhpcy5iYXNlVXJsKCkgKyBwYXRoO1xuICAgIGNvbnN0IHJlc3AgPSBhd2FpdCByZXF1ZXN0VXJsKHtcbiAgICAgIHVybCxcbiAgICAgIG1ldGhvZDogb3B0aW9ucy5tZXRob2QgPz8gXCJHRVRcIixcbiAgICAgIGhlYWRlcnM6IHtcbiAgICAgICAgQXV0aG9yaXphdGlvbjogYEJlYXJlciAke3RoaXMudG9rZW59YCxcbiAgICAgICAgXCJDb250ZW50LVR5cGVcIjogXCJhcHBsaWNhdGlvbi9qc29uXCIsXG4gICAgICAgIC4uLm9wdGlvbnMuaGVhZGVycyxcbiAgICAgIH0sXG4gICAgICBib2R5OiBvcHRpb25zLmJvZHksXG4gICAgICB0aHJvdzogZmFsc2UsXG4gICAgfSk7XG4gICAgaWYgKHJlc3Auc3RhdHVzID49IDQwMCkge1xuICAgICAgY29uc3QgbXNnID0gcmVzcC5qc29uPy5lcnJvcj8ubWVzc2FnZSA/PyByZXNwLnRleHQgPz8gYEhUVFAgJHtyZXNwLnN0YXR1c31gO1xuICAgICAgdGhyb3cgbmV3IEVycm9yKGBPcGVuVG9kbyBBUEkgJHtyZXNwLnN0YXR1c306ICR7bXNnfWApO1xuICAgIH1cbiAgICByZXR1cm4gcmVzcC5qc29uIGFzIFQ7XG4gIH1cblxuICBhc3luYyBoZWFsdGh6KCk6IFByb21pc2U8eyB2ZXJzaW9uOiBzdHJpbmcgfT4ge1xuICAgIHJldHVybiB0aGlzLnJlcXVlc3QoXCIvaGVhbHRoelwiKTtcbiAgfVxuXG4gIGFzeW5jIG1lKCk6IFByb21pc2U8UmVjb3JkPHN0cmluZywgdW5rbm93bj4+IHtcbiAgICByZXR1cm4gdGhpcy5yZXF1ZXN0KFwiL2FwaS92MS9tZVwiKTtcbiAgfVxuXG4gIGFzeW5jIGdldFRhc2tzKHBhcmFtcz86IHsgY29tcGxldGVkX2FmdGVyPzogc3RyaW5nOyBjb21wbGV0ZWRfYmVmb3JlPzogc3RyaW5nIH0pOiBQcm9taXNlPFRhc2tbXT4ge1xuICAgIGxldCBxcyA9IFwiXCI7XG4gICAgaWYgKHBhcmFtcykge1xuICAgICAgY29uc3QgcGFydHM6IHN0cmluZ1tdID0gW107XG4gICAgICBpZiAocGFyYW1zLmNvbXBsZXRlZF9hZnRlcikgcGFydHMucHVzaChgY29tcGxldGVkX2FmdGVyPSR7ZW5jb2RlVVJJQ29tcG9uZW50KHBhcmFtcy5jb21wbGV0ZWRfYWZ0ZXIpfWApO1xuICAgICAgaWYgKHBhcmFtcy5jb21wbGV0ZWRfYmVmb3JlKSBwYXJ0cy5wdXNoKGBjb21wbGV0ZWRfYmVmb3JlPSR7ZW5jb2RlVVJJQ29tcG9uZW50KHBhcmFtcy5jb21wbGV0ZWRfYmVmb3JlKX1gKTtcbiAgICAgIGlmIChwYXJ0cy5sZW5ndGgpIHFzID0gXCI/XCIgKyBwYXJ0cy5qb2luKFwiJlwiKTtcbiAgICB9XG4gICAgY29uc3QgcmVzcCA9IGF3YWl0IHRoaXMucmVxdWVzdDx7IHRhc2tzOiBUYXNrW10gfT4oYC9hcGkvdjEvdGFza3Mke3FzfWApO1xuICAgIHJldHVybiByZXNwLnRhc2tzO1xuICB9XG5cbiAgYXN5bmMgZ2V0UHJvamVjdHMoKTogUHJvbWlzZTxQcm9qZWN0W10+IHtcbiAgICBjb25zdCByZXNwID0gYXdhaXQgdGhpcy5yZXF1ZXN0PHsgcHJvamVjdHM6IFByb2plY3RbXSB9PihcIi9hcGkvdjEvcHJvamVjdHNcIik7XG4gICAgcmV0dXJuIHJlc3AucHJvamVjdHM7XG4gIH1cblxuICBhc3luYyBnZXRMYWJlbHMoKTogUHJvbWlzZTxMYWJlbFtdPiB7XG4gICAgY29uc3QgcmVzcCA9IGF3YWl0IHRoaXMucmVxdWVzdDx7IGxhYmVsczogTGFiZWxbXSB9PihcIi9hcGkvdjEvbGFiZWxzXCIpO1xuICAgIHJldHVybiByZXNwLmxhYmVscztcbiAgfVxuXG4gIGFzeW5jIGdldFNlY3Rpb25zKCk6IFByb21pc2U8U2VjdGlvbltdPiB7XG4gICAgY29uc3QgcmVzcCA9IGF3YWl0IHRoaXMucmVxdWVzdDx7IHNlY3Rpb25zOiBTZWN0aW9uW10gfT4oXCIvYXBpL3YxL3NlY3Rpb25zXCIpO1xuICAgIHJldHVybiByZXNwLnNlY3Rpb25zO1xuICB9XG5cbiAgYXN5bmMgY3JlYXRlVGFzayh0YXNrOiBQYXJ0aWFsPFRhc2s+ICYgeyB0aXRsZTogc3RyaW5nIH0pOiBQcm9taXNlPFRhc2s+IHtcbiAgICByZXR1cm4gdGhpcy5yZXF1ZXN0PFRhc2s+KFwiL2FwaS92MS90YXNrc1wiLCB7XG4gICAgICBtZXRob2Q6IFwiUE9TVFwiLFxuICAgICAgYm9keTogSlNPTi5zdHJpbmdpZnkodGFzayksXG4gICAgfSk7XG4gIH1cblxuICBhc3luYyB1cGRhdGVUYXNrKGlkOiBzdHJpbmcsIHBhdGNoOiBQYXJ0aWFsPFRhc2s+KTogUHJvbWlzZTxUYXNrPiB7XG4gICAgcmV0dXJuIHRoaXMucmVxdWVzdDxUYXNrPihgL2FwaS92MS90YXNrcy8ke2VuY29kZVVSSUNvbXBvbmVudChpZCl9YCwge1xuICAgICAgbWV0aG9kOiBcIlBBVENIXCIsXG4gICAgICBib2R5OiBKU09OLnN0cmluZ2lmeShwYXRjaCksXG4gICAgfSk7XG4gIH1cblxuICBhc3luYyBzeW5jKHJlcTogU3luY1JlcXVlc3QpOiBQcm9taXNlPFN5bmNSZXNwb25zZT4ge1xuICAgIHJldHVybiB0aGlzLnJlcXVlc3Q8U3luY1Jlc3BvbnNlPihcIi9hcGkvdjEvc3luY1wiLCB7XG4gICAgICBtZXRob2Q6IFwiUE9TVFwiLFxuICAgICAgYm9keTogSlNPTi5zdHJpbmdpZnkocmVxKSxcbiAgICB9KTtcbiAgfVxuXG4gIHNzZVVybChkZXZpY2VJZDogc3RyaW5nKTogc3RyaW5nIHtcbiAgICByZXR1cm4gYCR7dGhpcy5iYXNlVXJsKCl9L2FwaS92MS9zeW5jL2V2ZW50cz9kZXZpY2U9JHtlbmNvZGVVUklDb21wb25lbnQoZGV2aWNlSWQpfWA7XG4gIH1cblxuICBnZXQgYXV0aEhlYWRlcigpOiBzdHJpbmcge1xuICAgIHJldHVybiBgQmVhcmVyICR7dGhpcy50b2tlbn1gO1xuICB9XG59XG4iLCAiaW1wb3J0IHR5cGUgeyBPcGVuVG9kb0FQSSB9IGZyb20gXCIuL2FwaVwiO1xuaW1wb3J0IHR5cGUgeyBUYXNrLCBQcm9qZWN0LCBMYWJlbCwgU2VjdGlvbiwgU3luY09wIH0gZnJvbSBcIi4vdHlwZXNcIjtcblxudHlwZSBFbnRpdHkgPSBUYXNrIHwgUHJvamVjdCB8IExhYmVsIHwgU2VjdGlvbjtcblxuZXhwb3J0IGNsYXNzIFN5bmNFbmdpbmUge1xuICBwcml2YXRlIGN1cnNvciA9IDA7XG4gIHByaXZhdGUgZ2VuZXJhdGlvbjogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gIHJlYWRvbmx5IGRldmljZUlkOiBzdHJpbmc7XG4gIHByaXZhdGUgc3NlQWJvcnQ6IEFib3J0Q29udHJvbGxlciB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIHBvbGxUaW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD4gfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBzc2VDb25uZWN0ZWQgPSBmYWxzZTtcbiAgcHJpdmF0ZSByZXRyeURlbGF5ID0gMTAwMDtcbiAgcHJpdmF0ZSBtYXhSZXRyeURlbGF5ID0gMzBfMDAwO1xuXG4gIGxvYWRlZCA9IGZhbHNlO1xuICB0YXNrczogTWFwPHN0cmluZywgVGFzaz4gPSBuZXcgTWFwKCk7XG4gIHByb2plY3RzOiBNYXA8c3RyaW5nLCBQcm9qZWN0PiA9IG5ldyBNYXAoKTtcbiAgbGFiZWxzOiBNYXA8c3RyaW5nLCBMYWJlbD4gPSBuZXcgTWFwKCk7XG4gIHNlY3Rpb25zOiBNYXA8c3RyaW5nLCBTZWN0aW9uPiA9IG5ldyBNYXAoKTtcblxuICBwcml2YXRlIGxpc3RlbmVyczogU2V0PCgpID0+IHZvaWQ+ID0gbmV3IFNldCgpO1xuICBwcml2YXRlIGFwaTogT3BlblRvZG9BUEk7XG4gIHByaXZhdGUgcG9sbEludGVydmFsQ29ubmVjdGVkOiBudW1iZXI7XG4gIHByaXZhdGUgcG9sbEludGVydmFsRGlzY29ubmVjdGVkOiBudW1iZXI7XG5cbiAgY29uc3RydWN0b3IoXG4gICAgYXBpOiBPcGVuVG9kb0FQSSxcbiAgICBvcHRzOiB7IHBvbGxJbnRlcnZhbENvbm5lY3RlZDogbnVtYmVyOyBwb2xsSW50ZXJ2YWxEaXNjb25uZWN0ZWQ6IG51bWJlciB9LFxuICApIHtcbiAgICB0aGlzLmFwaSA9IGFwaTtcbiAgICB0aGlzLmRldmljZUlkID0gYG9ic2lkaWFuLXNob3J0Y29kZXM6JHtjcnlwdG8ucmFuZG9tVVVJRCgpfWA7XG4gICAgdGhpcy5wb2xsSW50ZXJ2YWxDb25uZWN0ZWQgPSBvcHRzLnBvbGxJbnRlcnZhbENvbm5lY3RlZDtcbiAgICB0aGlzLnBvbGxJbnRlcnZhbERpc2Nvbm5lY3RlZCA9IG9wdHMucG9sbEludGVydmFsRGlzY29ubmVjdGVkO1xuICB9XG5cbiAgYWRkTGlzdGVuZXIoY2I6ICgpID0+IHZvaWQpIHtcbiAgICB0aGlzLmxpc3RlbmVycy5hZGQoY2IpO1xuICB9XG5cbiAgcmVtb3ZlTGlzdGVuZXIoY2I6ICgpID0+IHZvaWQpIHtcbiAgICB0aGlzLmxpc3RlbmVycy5kZWxldGUoY2IpO1xuICB9XG5cbiAgcHJpdmF0ZSBub3RpZnlMaXN0ZW5lcnMoKSB7XG4gICAgZm9yIChjb25zdCBjYiBvZiB0aGlzLmxpc3RlbmVycykgY2IoKTtcbiAgfVxuXG4gIGFzeW5jIHN0YXJ0KCkge1xuICAgIGF3YWl0IHRoaXMuaW5pdGlhbExvYWQoKTtcbiAgICB0aGlzLmNvbm5lY3RTU0UoKTtcbiAgICB0aGlzLnNjaGVkdWxlUG9sbCgpO1xuICB9XG5cbiAgc3RvcCgpIHtcbiAgICB0aGlzLnNzZUFib3J0Py5hYm9ydCgpO1xuICAgIHRoaXMuc3NlQWJvcnQgPSBudWxsO1xuICAgIGlmICh0aGlzLnBvbGxUaW1lcikge1xuICAgICAgY2xlYXJUaW1lb3V0KHRoaXMucG9sbFRpbWVyKTtcbiAgICAgIHRoaXMucG9sbFRpbWVyID0gbnVsbDtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGluaXRpYWxMb2FkKCkge1xuICAgIGNvbnN0IFt0YXNrcywgcHJvamVjdHMsIGxhYmVscywgc2VjdGlvbnNdID0gYXdhaXQgUHJvbWlzZS5hbGwoW1xuICAgICAgdGhpcy5hcGkuZ2V0VGFza3MoKSxcbiAgICAgIHRoaXMuYXBpLmdldFByb2plY3RzKCksXG4gICAgICB0aGlzLmFwaS5nZXRMYWJlbHMoKSxcbiAgICAgIHRoaXMuYXBpLmdldFNlY3Rpb25zKCksXG4gICAgXSk7XG4gICAgdGhpcy50YXNrcy5jbGVhcigpO1xuICAgIGZvciAoY29uc3QgdCBvZiB0YXNrcykgdGhpcy50YXNrcy5zZXQodC5pZCwgdCk7XG4gICAgdGhpcy5wcm9qZWN0cy5jbGVhcigpO1xuICAgIGZvciAoY29uc3QgcCBvZiBwcm9qZWN0cykgdGhpcy5wcm9qZWN0cy5zZXQocC5pZCwgcCk7XG4gICAgdGhpcy5sYWJlbHMuY2xlYXIoKTtcbiAgICBmb3IgKGNvbnN0IGwgb2YgbGFiZWxzKSB0aGlzLmxhYmVscy5zZXQobC5pZCwgbCk7XG4gICAgdGhpcy5zZWN0aW9ucy5jbGVhcigpO1xuICAgIGZvciAoY29uc3QgcyBvZiBzZWN0aW9ucykgdGhpcy5zZWN0aW9ucy5zZXQocy5pZCwgcyk7XG5cbiAgICAvLyBEbyBhbiBpbml0aWFsIHN5bmMgZXhjaGFuZ2UgdG8gZ2V0IGEgY3Vyc29yXG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHJlc3AgPSBhd2FpdCB0aGlzLmFwaS5zeW5jKHtcbiAgICAgICAgZGV2aWNlOiB0aGlzLmRldmljZUlkLFxuICAgICAgICBjdXJzb3I6IDAsXG4gICAgICAgIG9wczogW10sXG4gICAgICAgIGZlYXR1cmVzOiBbXCJjbG9ja19za2V3XCJdLFxuICAgICAgfSk7XG4gICAgICAvLyBQdWxsIGFsbCByZW1haW5pbmcgb3BzXG4gICAgICB0aGlzLmFwcGx5T3BzKHJlc3Aub3BzKTtcbiAgICAgIHRoaXMuY3Vyc29yID0gcmVzcC5jdXJzb3I7XG4gICAgICBpZiAocmVzcC5nZW5lcmF0aW9uKSB0aGlzLmdlbmVyYXRpb24gPSByZXNwLmdlbmVyYXRpb247XG4gICAgICBsZXQgaGFzTW9yZSA9IHJlc3AuaGFzTW9yZTtcbiAgICAgIHdoaWxlIChoYXNNb3JlKSB7XG4gICAgICAgIGNvbnN0IG5leHQgPSBhd2FpdCB0aGlzLmFwaS5zeW5jKHtcbiAgICAgICAgICBkZXZpY2U6IHRoaXMuZGV2aWNlSWQsXG4gICAgICAgICAgY3Vyc29yOiB0aGlzLmN1cnNvcixcbiAgICAgICAgICBvcHM6IFtdLFxuICAgICAgICAgIGZlYXR1cmVzOiBbXCJjbG9ja19za2V3XCJdLFxuICAgICAgICB9KTtcbiAgICAgICAgdGhpcy5hcHBseU9wcyhuZXh0Lm9wcyk7XG4gICAgICAgIHRoaXMuY3Vyc29yID0gbmV4dC5jdXJzb3I7XG4gICAgICAgIGhhc01vcmUgPSBuZXh0Lmhhc01vcmU7XG4gICAgICB9XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBJZiBzeW5jIGV4Y2hhbmdlIGZhaWxzLCB3ZSBzdGlsbCBoYXZlIFJFU1QgZGF0YVxuICAgIH1cbiAgICB0aGlzLmxvYWRlZCA9IHRydWU7XG4gICAgdGhpcy5ub3RpZnlMaXN0ZW5lcnMoKTtcbiAgfVxuXG4gIHByaXZhdGUgYXBwbHlPcHMob3BzOiBTeW5jT3BbXSkge1xuICAgIGZvciAoY29uc3Qgb3Agb2Ygb3BzKSB7XG4gICAgICB0aGlzLmFwcGx5T3Aob3ApO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgYXBwbHlPcChvcDogU3luY09wKSB7XG4gICAgc3dpdGNoIChvcC5lbnRpdHkpIHtcbiAgICAgIGNhc2UgXCJ0YXNrXCI6XG4gICAgICAgIHRoaXMuYXBwbHlFbnRpdHlPcCh0aGlzLnRhc2tzLCBvcCk7XG4gICAgICAgIGJyZWFrO1xuICAgICAgY2FzZSBcInByb2plY3RcIjpcbiAgICAgICAgdGhpcy5hcHBseUVudGl0eU9wKHRoaXMucHJvamVjdHMsIG9wKTtcbiAgICAgICAgYnJlYWs7XG4gICAgICBjYXNlIFwibGFiZWxcIjpcbiAgICAgICAgdGhpcy5hcHBseUVudGl0eU9wKHRoaXMubGFiZWxzLCBvcCk7XG4gICAgICAgIGJyZWFrO1xuICAgICAgY2FzZSBcInNlY3Rpb25cIjpcbiAgICAgICAgdGhpcy5hcHBseUVudGl0eU9wKHRoaXMuc2VjdGlvbnMsIG9wKTtcbiAgICAgICAgYnJlYWs7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBhcHBseUVudGl0eU9wPFQgZXh0ZW5kcyBFbnRpdHk+KG1hcDogTWFwPHN0cmluZywgVD4sIG9wOiBTeW5jT3ApIHtcbiAgICBsZXQgZW50aXR5ID0gbWFwLmdldChvcC5lbnRpdHlJZCk7XG4gICAgaWYgKCFlbnRpdHkpIHtcbiAgICAgIGVudGl0eSA9IHsgaWQ6IG9wLmVudGl0eUlkIH0gYXMgVDtcbiAgICAgIG1hcC5zZXQob3AuZW50aXR5SWQsIGVudGl0eSk7XG4gICAgfVxuICAgIChlbnRpdHkgYXMgdW5rbm93biBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilbb3AuZmllbGRdID0gb3AudmFsdWU7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGRvU3luY0V4Y2hhbmdlKCkge1xuICAgIHRyeSB7XG4gICAgICBjb25zdCByZXNwID0gYXdhaXQgdGhpcy5hcGkuc3luYyh7XG4gICAgICAgIGRldmljZTogdGhpcy5kZXZpY2VJZCxcbiAgICAgICAgY3Vyc29yOiB0aGlzLmN1cnNvcixcbiAgICAgICAgb3BzOiBbXSxcbiAgICAgICAgZmVhdHVyZXM6IFtcImNsb2NrX3NrZXdcIl0sXG4gICAgICB9KTtcbiAgICAgIGlmIChyZXNwLmdlbmVyYXRpb24gJiYgdGhpcy5nZW5lcmF0aW9uICYmIHJlc3AuZ2VuZXJhdGlvbiAhPT0gdGhpcy5nZW5lcmF0aW9uKSB7XG4gICAgICAgIGF3YWl0IHRoaXMuaW5pdGlhbExvYWQoKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgaWYgKHJlc3Aub3BzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgdGhpcy5hcHBseU9wcyhyZXNwLm9wcyk7XG4gICAgICAgIHRoaXMuY3Vyc29yID0gcmVzcC5jdXJzb3I7XG4gICAgICAgIGlmIChyZXNwLmdlbmVyYXRpb24pIHRoaXMuZ2VuZXJhdGlvbiA9IHJlc3AuZ2VuZXJhdGlvbjtcbiAgICAgICAgbGV0IGhhc01vcmUgPSByZXNwLmhhc01vcmU7XG4gICAgICAgIHdoaWxlIChoYXNNb3JlKSB7XG4gICAgICAgICAgY29uc3QgbmV4dCA9IGF3YWl0IHRoaXMuYXBpLnN5bmMoe1xuICAgICAgICAgICAgZGV2aWNlOiB0aGlzLmRldmljZUlkLFxuICAgICAgICAgICAgY3Vyc29yOiB0aGlzLmN1cnNvcixcbiAgICAgICAgICAgIG9wczogW10sXG4gICAgICAgICAgICBmZWF0dXJlczogW1wiY2xvY2tfc2tld1wiXSxcbiAgICAgICAgICB9KTtcbiAgICAgICAgICB0aGlzLmFwcGx5T3BzKG5leHQub3BzKTtcbiAgICAgICAgICB0aGlzLmN1cnNvciA9IG5leHQuY3Vyc29yO1xuICAgICAgICAgIGhhc01vcmUgPSBuZXh0Lmhhc01vcmU7XG4gICAgICAgIH1cbiAgICAgICAgdGhpcy5ub3RpZnlMaXN0ZW5lcnMoKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHRoaXMuY3Vyc29yID0gcmVzcC5jdXJzb3I7XG4gICAgICB9XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBXaWxsIHJldHJ5IG9uIG5leHQgcG9sbCBvciBTU0UgZXZlbnRcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGNvbm5lY3RTU0UoKSB7XG4gICAgaWYgKCF0aGlzLmFwaS5jb25maWd1cmVkKSByZXR1cm47XG5cbiAgICB0aGlzLnNzZUFib3J0Py5hYm9ydCgpO1xuICAgIGNvbnN0IGFib3J0ID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICAgIHRoaXMuc3NlQWJvcnQgPSBhYm9ydDtcblxuICAgIGNvbnN0IHVybCA9IHRoaXMuYXBpLnNzZVVybCh0aGlzLmRldmljZUlkKTtcblxuICAgIHRoaXMuc3RhcnRTU0UodXJsLCBhYm9ydC5zaWduYWwpO1xuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyBzdGFydFNTRSh1cmw6IHN0cmluZywgc2lnbmFsOiBBYm9ydFNpZ25hbCkge1xuICAgIHRyeSB7XG4gICAgICBjb25zdCByZXNwID0gYXdhaXQgZmV0Y2godXJsLCB7XG4gICAgICAgIGhlYWRlcnM6IHtcbiAgICAgICAgICBBdXRob3JpemF0aW9uOiB0aGlzLmFwaS5hdXRoSGVhZGVyLFxuICAgICAgICAgIEFjY2VwdDogXCJ0ZXh0L2V2ZW50LXN0cmVhbVwiLFxuICAgICAgICAgIFwiQ2FjaGUtQ29udHJvbFwiOiBcIm5vLWNhY2hlXCIsXG4gICAgICAgIH0sXG4gICAgICAgIHNpZ25hbCxcbiAgICAgIH0pO1xuXG4gICAgICBpZiAoIXJlc3Aub2sgfHwgIXJlc3AuYm9keSkge1xuICAgICAgICB0aGlzLnNzZUNvbm5lY3RlZCA9IGZhbHNlO1xuICAgICAgICB0aGlzLnNjaGVkdWxlU1NFUmV0cnkoc2lnbmFsKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuXG4gICAgICB0aGlzLnNzZUNvbm5lY3RlZCA9IHRydWU7XG4gICAgICB0aGlzLnJldHJ5RGVsYXkgPSAxMDAwO1xuXG4gICAgICBjb25zdCByZWFkZXIgPSByZXNwLmJvZHkuZ2V0UmVhZGVyKCk7XG4gICAgICBjb25zdCBkZWNvZGVyID0gbmV3IFRleHREZWNvZGVyKCk7XG4gICAgICBsZXQgYnVmZmVyID0gXCJcIjtcblxuICAgICAgd2hpbGUgKHRydWUpIHtcbiAgICAgICAgY29uc3QgeyBkb25lLCB2YWx1ZSB9ID0gYXdhaXQgcmVhZGVyLnJlYWQoKTtcbiAgICAgICAgaWYgKGRvbmUgfHwgc2lnbmFsLmFib3J0ZWQpIGJyZWFrO1xuXG4gICAgICAgIGJ1ZmZlciArPSBkZWNvZGVyLmRlY29kZSh2YWx1ZSwgeyBzdHJlYW06IHRydWUgfSk7XG4gICAgICAgIGNvbnN0IGxpbmVzID0gYnVmZmVyLnNwbGl0KFwiXFxuXCIpO1xuICAgICAgICBidWZmZXIgPSBsaW5lcy5wb3AoKSA/PyBcIlwiO1xuXG4gICAgICAgIGZvciAoY29uc3QgbGluZSBvZiBsaW5lcykge1xuICAgICAgICAgIGlmIChsaW5lLnN0YXJ0c1dpdGgoXCJldmVudDogb3BzXCIpIHx8IGxpbmUuc3RhcnRzV2l0aChcImRhdGE6IHtcIikpIHtcbiAgICAgICAgICAgIHRoaXMuZG9TeW5jRXhjaGFuZ2UoKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgaWYgKCFzaWduYWwuYWJvcnRlZCkge1xuICAgICAgICB0aGlzLnNzZUNvbm5lY3RlZCA9IGZhbHNlO1xuICAgICAgICB0aGlzLnNjaGVkdWxlU1NFUmV0cnkoc2lnbmFsKTtcbiAgICAgIH1cbiAgICB9IGNhdGNoIHtcbiAgICAgIGlmIChzaWduYWwuYWJvcnRlZCkgcmV0dXJuO1xuICAgICAgdGhpcy5zc2VDb25uZWN0ZWQgPSBmYWxzZTtcbiAgICAgIHRoaXMuc2NoZWR1bGVTU0VSZXRyeShzaWduYWwpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgc2NoZWR1bGVTU0VSZXRyeShzaWduYWw6IEFib3J0U2lnbmFsKSB7XG4gICAgY29uc3Qgaml0dGVyID0gTWF0aC5yYW5kb20oKSAqIHRoaXMucmV0cnlEZWxheSAqIDAuNTtcbiAgICBjb25zdCBkZWxheSA9IHRoaXMucmV0cnlEZWxheSArIGppdHRlcjtcbiAgICB0aGlzLnJldHJ5RGVsYXkgPSBNYXRoLm1pbih0aGlzLnJldHJ5RGVsYXkgKiAyLCB0aGlzLm1heFJldHJ5RGVsYXkpO1xuICAgIHNldFRpbWVvdXQoKCkgPT4ge1xuICAgICAgaWYgKCFzaWduYWwuYWJvcnRlZCkge1xuICAgICAgICB0aGlzLnN0YXJ0U1NFKHRoaXMuYXBpLnNzZVVybCh0aGlzLmRldmljZUlkKSwgc2lnbmFsKTtcbiAgICAgIH1cbiAgICB9LCBkZWxheSk7XG4gIH1cblxuICBwcml2YXRlIHNjaGVkdWxlUG9sbCgpIHtcbiAgICBpZiAodGhpcy5wb2xsVGltZXIpIGNsZWFyVGltZW91dCh0aGlzLnBvbGxUaW1lcik7XG4gICAgY29uc3QgaW50ZXJ2YWwgPSB0aGlzLnNzZUNvbm5lY3RlZFxuICAgICAgPyB0aGlzLnBvbGxJbnRlcnZhbENvbm5lY3RlZFxuICAgICAgOiB0aGlzLnBvbGxJbnRlcnZhbERpc2Nvbm5lY3RlZDtcbiAgICB0aGlzLnBvbGxUaW1lciA9IHNldFRpbWVvdXQoYXN5bmMgKCkgPT4ge1xuICAgICAgYXdhaXQgdGhpcy5kb1N5bmNFeGNoYW5nZSgpO1xuICAgICAgdGhpcy5zY2hlZHVsZVBvbGwoKTtcbiAgICB9LCBpbnRlcnZhbCk7XG4gIH1cblxuICAvLyAtLS0gV3JpdGUgb3BlcmF0aW9ucyAtLS1cblxuICBhc3luYyBwdXNoQ3JlYXRlVGFzayh0YXNrOiBQYXJ0aWFsPFRhc2s+ICYgeyB0aXRsZTogc3RyaW5nIH0pOiBQcm9taXNlPFRhc2s+IHtcbiAgICBjb25zdCBjcmVhdGVkID0gYXdhaXQgdGhpcy5hcGkuY3JlYXRlVGFzayh0YXNrKTtcbiAgICB0aGlzLnRhc2tzLnNldChjcmVhdGVkLmlkLCBjcmVhdGVkKTtcbiAgICB0aGlzLm5vdGlmeUxpc3RlbmVycygpO1xuICAgIHJldHVybiBjcmVhdGVkO1xuICB9XG5cbiAgYXN5bmMgcHVzaENvbXBsZXRlVGFzayhpZDogc3RyaW5nKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgdGFzayA9IHRoaXMudGFza3MuZ2V0KGlkKTtcbiAgICBpZiAoIXRhc2spIHJldHVybjtcbiAgICBjb25zdCBub3cgPSBEYXRlLm5vdygpO1xuICAgIGF3YWl0IHRoaXMuYXBpLnVwZGF0ZVRhc2soaWQsIHsgY29tcGxldGVkX2F0OiBub3cgfSk7XG4gICAgdGFzay5jb21wbGV0ZWRfYXQgPSBub3c7XG4gICAgdGhpcy5ub3RpZnlMaXN0ZW5lcnMoKTtcbiAgfVxuXG4gIGFzeW5jIHB1c2hSZW9wZW5UYXNrKGlkOiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjb25zdCB0YXNrID0gdGhpcy50YXNrcy5nZXQoaWQpO1xuICAgIGlmICghdGFzaykgcmV0dXJuO1xuICAgIGF3YWl0IHRoaXMuYXBpLnVwZGF0ZVRhc2soaWQsIHsgY29tcGxldGVkX2F0OiBudWxsIH0pO1xuICAgIHRhc2suY29tcGxldGVkX2F0ID0gbnVsbDtcbiAgICB0aGlzLm5vdGlmeUxpc3RlbmVycygpO1xuICB9XG5cbiAgLy8gSGVscGVycyBmb3IgZmlsdGVyIGV2YWx1YXRpb25cbiAgZ2V0UHJvamVjdE5hbWUoaWQ6IHN0cmluZyB8IG51bGwpOiBzdHJpbmcgfCBudWxsIHtcbiAgICBpZiAoIWlkKSByZXR1cm4gbnVsbDtcbiAgICByZXR1cm4gdGhpcy5wcm9qZWN0cy5nZXQoaWQpPy5uYW1lID8/IG51bGw7XG4gIH1cblxuICBnZXRMYWJlbE5hbWUoaWQ6IHN0cmluZyk6IHN0cmluZyB8IG51bGwge1xuICAgIHJldHVybiB0aGlzLmxhYmVscy5nZXQoaWQpPy5uYW1lID8/IG51bGw7XG4gIH1cblxuICBnZXRTZWN0aW9uTmFtZShpZDogc3RyaW5nIHwgbnVsbCk6IHN0cmluZyB8IG51bGwge1xuICAgIGlmICghaWQpIHJldHVybiBudWxsO1xuICAgIHJldHVybiB0aGlzLnNlY3Rpb25zLmdldChpZCk/Lm5hbWUgPz8gbnVsbDtcbiAgfVxuXG4gIGdldFByb2plY3RBbmNlc3RvcnMocHJvamVjdElkOiBzdHJpbmcpOiBzdHJpbmdbXSB7XG4gICAgY29uc3QgaWRzOiBzdHJpbmdbXSA9IFtwcm9qZWN0SWRdO1xuICAgIGxldCBjdXJyZW50ID0gdGhpcy5wcm9qZWN0cy5nZXQocHJvamVjdElkKTtcbiAgICB3aGlsZSAoY3VycmVudD8ucGFyZW50X2lkKSB7XG4gICAgICBpZHMucHVzaChjdXJyZW50LnBhcmVudF9pZCk7XG4gICAgICBjdXJyZW50ID0gdGhpcy5wcm9qZWN0cy5nZXQoY3VycmVudC5wYXJlbnRfaWQpO1xuICAgIH1cbiAgICByZXR1cm4gaWRzO1xuICB9XG5cbiAgZmluZFByb2plY3RCeU5hbWUobmFtZTogc3RyaW5nKTogUHJvamVjdCB8IHVuZGVmaW5lZCB7XG4gICAgZm9yIChjb25zdCBwIG9mIHRoaXMucHJvamVjdHMudmFsdWVzKCkpIHtcbiAgICAgIGlmIChwLm5hbWUudG9Mb3dlckNhc2UoKSA9PT0gbmFtZS50b0xvd2VyQ2FzZSgpICYmICFwLmRlbGV0ZWRfYXQpIHJldHVybiBwO1xuICAgIH1cbiAgICByZXR1cm4gdW5kZWZpbmVkO1xuICB9XG5cbiAgZmluZExhYmVsQnlOYW1lKG5hbWU6IHN0cmluZyk6IExhYmVsIHwgdW5kZWZpbmVkIHtcbiAgICBmb3IgKGNvbnN0IGwgb2YgdGhpcy5sYWJlbHMudmFsdWVzKCkpIHtcbiAgICAgIGlmIChsLm5hbWUudG9Mb3dlckNhc2UoKSA9PT0gbmFtZS50b0xvd2VyQ2FzZSgpICYmICFsLmRlbGV0ZWRfYXQpIHJldHVybiBsO1xuICAgIH1cbiAgICByZXR1cm4gdW5kZWZpbmVkO1xuICB9XG59XG4iLCAiaW1wb3J0IHsgTWFya2Rvd25SZW5kZXJDaGlsZCwgc2V0SWNvbiB9IGZyb20gXCJvYnNpZGlhblwiO1xuaW1wb3J0IHR5cGUgeyBUYXNrLCBEdWVEYXRlIH0gZnJvbSBcIi4vdHlwZXNcIjtcbmltcG9ydCB0eXBlIHsgU3luY0VuZ2luZSB9IGZyb20gXCIuL3N5bmNcIjtcbmltcG9ydCB7IHBhcnNlRmlsdGVyLCB0eXBlIEZpbHRlck5vZGUgfSBmcm9tIFwiLi9maWx0ZXIvcGFyc2VyXCI7XG5pbXBvcnQgeyBldmFsdWF0ZUZpbHRlciB9IGZyb20gXCIuL2ZpbHRlci9ldmFsdWF0b3JcIjtcbmltcG9ydCB7IGV4dHJhY3REZWZhdWx0cyB9IGZyb20gXCIuL2ZpbHRlci9kZWZhdWx0c1wiO1xuaW1wb3J0IHsgcGFyc2VRdWlja0FkZCB9IGZyb20gXCIuL3F1aWNrYWRkXCI7XG5pbXBvcnQgeyB0LCB0ZiB9IGZyb20gXCIuL2kxOG5cIjtcblxudHlwZSBTb3J0TW9kZSA9IFwicHJpb3JpdHlcIiB8IFwiZHVlXCIgfCBcImNyZWF0ZWRcIiB8IFwidGl0bGVcIjtcblxuaW50ZXJmYWNlIEJsb2NrT3B0aW9ucyB7XG4gIGZpbHRlclNvdXJjZTogc3RyaW5nO1xuICBzb3J0TW9kZTogU29ydE1vZGUgfCBudWxsO1xuICBsaW1pdDogbnVtYmVyIHwgbnVsbDtcbiAgbW9yZTogbnVtYmVyIHwgbnVsbDtcbiAgc3VidGFza3M6IGJvb2xlYW47XG4gIHNlY3Rpb25zOiBib29sZWFuO1xufVxuXG5mdW5jdGlvbiBwYXJzZUJsb2NrT3B0aW9ucyhzb3VyY2U6IHN0cmluZyk6IEJsb2NrT3B0aW9ucyB7XG4gIGNvbnN0IGxpbmVzID0gc291cmNlLnNwbGl0KFwiXFxuXCIpO1xuICBsZXQgc29ydE1vZGU6IFNvcnRNb2RlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBsaW1pdDogbnVtYmVyIHwgbnVsbCA9IG51bGw7XG4gIGxldCBtb3JlOiBudW1iZXIgfCBudWxsID0gbnVsbDtcbiAgbGV0IHN1YnRhc2tzID0gZmFsc2U7XG4gIGxldCBzZWN0aW9ucyA9IGZhbHNlO1xuICBjb25zdCBmaWx0ZXJMaW5lczogc3RyaW5nW10gPSBbXTtcblxuICBmb3IgKGNvbnN0IGxpbmUgb2YgbGluZXMpIHtcbiAgICBjb25zdCB0cmltbWVkID0gbGluZS50cmltKCkudG9Mb3dlckNhc2UoKTtcbiAgICBpZiAodHJpbW1lZCA9PT0gXCJzdWJ0YXNrc1wiKSB7XG4gICAgICBzdWJ0YXNrcyA9IHRydWU7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgaWYgKHRyaW1tZWQgPT09IFwic2VjdGlvbnNcIikge1xuICAgICAgc2VjdGlvbnMgPSB0cnVlO1xuICAgICAgY29udGludWU7XG4gICAgfVxuICAgIGNvbnN0IHNvcnRNYXRjaCA9IGxpbmUudHJpbSgpLm1hdGNoKC9ec29ydDpcXHMqKC4rKSQvaSk7XG4gICAgaWYgKHNvcnRNYXRjaCkge1xuICAgICAgY29uc3QgdmFsID0gc29ydE1hdGNoWzFdLnRyaW0oKS50b0xvd2VyQ2FzZSgpO1xuICAgICAgaWYgKHZhbCA9PT0gXCJwcmlvcml0eVwiIHx8IHZhbCA9PT0gXCJkdWVcIiB8fCB2YWwgPT09IFwiY3JlYXRlZFwiIHx8IHZhbCA9PT0gXCJ0aXRsZVwiKSB7XG4gICAgICAgIHNvcnRNb2RlID0gdmFsO1xuICAgICAgfVxuICAgICAgY29udGludWU7XG4gICAgfVxuICAgIGNvbnN0IGxpbWl0TWF0Y2ggPSBsaW5lLnRyaW0oKS5tYXRjaCgvXmxpbWl0OlxccyooXFxkKykkL2kpO1xuICAgIGlmIChsaW1pdE1hdGNoKSB7XG4gICAgICBsaW1pdCA9IHBhcnNlSW50KGxpbWl0TWF0Y2hbMV0pO1xuICAgICAgY29udGludWU7XG4gICAgfVxuICAgIGNvbnN0IG1vcmVNYXRjaCA9IGxpbmUudHJpbSgpLm1hdGNoKC9ebW9yZTpcXHMqKFxcZCspJC9pKTtcbiAgICBpZiAobW9yZU1hdGNoKSB7XG4gICAgICBtb3JlID0gcGFyc2VJbnQobW9yZU1hdGNoWzFdKTtcbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cbiAgICBmaWx0ZXJMaW5lcy5wdXNoKGxpbmUpO1xuICB9XG5cbiAgcmV0dXJuIHsgZmlsdGVyU291cmNlOiBmaWx0ZXJMaW5lcy5qb2luKFwiXFxuXCIpLnRyaW0oKSwgc29ydE1vZGUsIGxpbWl0LCBtb3JlLCBzdWJ0YXNrcywgc2VjdGlvbnMgfTtcbn1cblxuY29uc3QgUFJJT1JJVFlfQ1NTX1ZBUlM6IFJlY29yZDxudW1iZXIsIHN0cmluZz4gPSB7XG4gIDE6IFwidmFyKC0tb3QtcDEpXCIsXG4gIDI6IFwidmFyKC0tb3QtcDIpXCIsXG4gIDM6IFwidmFyKC0tb3QtcDMpXCIsXG4gIDQ6IFwidmFyKC0tb3QtcDQpXCIsXG59O1xuXG5mdW5jdGlvbiBmb3JtYXREdWVMYWJlbChkYXRlU3RyOiBzdHJpbmcpOiBzdHJpbmcge1xuICBjb25zdCB0b2RheSA9IG5ldyBEYXRlKCk7XG4gIGNvbnN0IHRvZGF5U3RyID0gdG9kYXkudG9JU09TdHJpbmcoKS5zbGljZSgwLCAxMCk7XG4gIGNvbnN0IHRvbW9ycm93ID0gbmV3IERhdGUodG9kYXkpO1xuICB0b21vcnJvdy5zZXREYXRlKHRvbW9ycm93LmdldERhdGUoKSArIDEpO1xuICBjb25zdCB0b21vcnJvd1N0ciA9IHRvbW9ycm93LnRvSVNPU3RyaW5nKCkuc2xpY2UoMCwgMTApO1xuICBjb25zdCB5ZXN0ZXJkYXkgPSBuZXcgRGF0ZSh0b2RheSk7XG4gIHllc3RlcmRheS5zZXREYXRlKHllc3RlcmRheS5nZXREYXRlKCkgLSAxKTtcbiAgY29uc3QgeWVzdGVyZGF5U3RyID0geWVzdGVyZGF5LnRvSVNPU3RyaW5nKCkuc2xpY2UoMCwgMTApO1xuXG4gIGNvbnN0IGxhbmcgPSBuYXZpZ2F0b3IubGFuZ3VhZ2UgPz8gXCJmci1GUlwiO1xuXG4gIGlmIChkYXRlU3RyID09PSB0b2RheVN0cikge1xuICAgIHJldHVybiBuZXcgSW50bC5SZWxhdGl2ZVRpbWVGb3JtYXQobGFuZywgeyBudW1lcmljOiBcImF1dG9cIiB9KS5mb3JtYXQoMCwgXCJkYXlcIik7XG4gIH1cbiAgaWYgKGRhdGVTdHIgPT09IHRvbW9ycm93U3RyKSB7XG4gICAgcmV0dXJuIG5ldyBJbnRsLlJlbGF0aXZlVGltZUZvcm1hdChsYW5nLCB7IG51bWVyaWM6IFwiYXV0b1wiIH0pLmZvcm1hdCgxLCBcImRheVwiKTtcbiAgfVxuICBpZiAoZGF0ZVN0ciA9PT0geWVzdGVyZGF5U3RyKSB7XG4gICAgcmV0dXJuIG5ldyBJbnRsLlJlbGF0aXZlVGltZUZvcm1hdChsYW5nLCB7IG51bWVyaWM6IFwiYXV0b1wiIH0pLmZvcm1hdCgtMSwgXCJkYXlcIik7XG4gIH1cblxuICBjb25zdCBkID0gbmV3IERhdGUoZGF0ZVN0ciArIFwiVDAwOjAwOjAwXCIpO1xuICBjb25zdCBkaWZmRGF5cyA9IE1hdGgucm91bmQoKGQuZ2V0VGltZSgpIC0gdG9kYXkuZ2V0VGltZSgpKSAvIDg2NDAwMDAwKTtcbiAgaWYgKGRpZmZEYXlzID4gMCAmJiBkaWZmRGF5cyA8PSA2KSB7XG4gICAgcmV0dXJuIGQudG9Mb2NhbGVEYXRlU3RyaW5nKGxhbmcsIHsgd2Vla2RheTogXCJsb25nXCIgfSk7XG4gIH1cblxuICByZXR1cm4gZC50b0xvY2FsZURhdGVTdHJpbmcobGFuZywgeyBkYXk6IFwibnVtZXJpY1wiLCBtb250aDogXCJzaG9ydFwiIH0pO1xufVxuXG5leHBvcnQgY2xhc3MgU2hvcnRjb2RlUmVuZGVyZXIgZXh0ZW5kcyBNYXJrZG93blJlbmRlckNoaWxkIHtcbiAgcHJpdmF0ZSBmaWx0ZXI6IEZpbHRlck5vZGUgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBwYXJzZUVycm9yOiBzdHJpbmcgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSB1bnN1YnNjcmliZTogKCgpID0+IHZvaWQpIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgc29ydE1vZGU6IFNvcnRNb2RlIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgbGltaXQ6IG51bWJlciB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIG1vcmU6IG51bWJlciB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIHNob3dTdWJ0YXNrcyA9IGZhbHNlO1xuICBwcml2YXRlIHNob3dTZWN0aW9ucyA9IGZhbHNlO1xuICBwcml2YXRlIHZpc2libGVDb3VudCA9IDA7XG4gIHByaXZhdGUgc2VjdGlvblZpc2libGVDb3VudHM6IE1hcDxzdHJpbmcsIG51bWJlcj4gPSBuZXcgTWFwKCk7XG5cbiAgY29uc3RydWN0b3IoXG4gICAgY29udGFpbmVyRWw6IEhUTUxFbGVtZW50LFxuICAgIHByaXZhdGUgc291cmNlOiBzdHJpbmcsXG4gICAgcHJpdmF0ZSBlbmdpbmU6IFN5bmNFbmdpbmUsXG4gICAgcHJpdmF0ZSBzZXJ2ZXJVcmw6IHN0cmluZyxcbiAgICBwcml2YXRlIG9uQ3JlYXRlVGFzazogKHRpdGxlOiBzdHJpbmcsIGRlZmF1bHRzOiB7IHByb2plY3RJZDogc3RyaW5nIHwgbnVsbDsgZHVlOiBEdWVEYXRlIHwgbnVsbCB9LCBsYWJlbHM/OiBzdHJpbmdbXSwgcHJpb3JpdHk/OiBudW1iZXIgfCBudWxsKSA9PiBQcm9taXNlPFRhc2sgfCBudWxsPixcbiAgICBwcml2YXRlIHNvdXJjZVBhdGg6IHN0cmluZyxcbiAgICBwcml2YXRlIHZhdWx0TmFtZTogc3RyaW5nLFxuICApIHtcbiAgICBzdXBlcihjb250YWluZXJFbCk7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IG9wdHMgPSBwYXJzZUJsb2NrT3B0aW9ucyhzb3VyY2UpO1xuICAgICAgdGhpcy5zb3J0TW9kZSA9IG9wdHMuc29ydE1vZGU7XG4gICAgICB0aGlzLmxpbWl0ID0gb3B0cy5saW1pdDtcbiAgICAgIHRoaXMubW9yZSA9IG9wdHMubW9yZTtcbiAgICAgIHRoaXMuc2hvd1N1YnRhc2tzID0gb3B0cy5zdWJ0YXNrcztcbiAgICAgIHRoaXMuc2hvd1NlY3Rpb25zID0gb3B0cy5zZWN0aW9ucztcbiAgICAgIHRoaXMudmlzaWJsZUNvdW50ID0gdGhpcy5tb3JlID8/IDA7XG4gICAgICB0aGlzLmZpbHRlciA9IHBhcnNlRmlsdGVyKG9wdHMuZmlsdGVyU291cmNlKTtcbiAgICB9IGNhdGNoIChlOiB1bmtub3duKSB7XG4gICAgICB0aGlzLnBhcnNlRXJyb3IgPSBlIGluc3RhbmNlb2YgRXJyb3IgPyBlLm1lc3NhZ2UgOiBTdHJpbmcoZSk7XG4gICAgfVxuICB9XG5cbiAgb25sb2FkKCkge1xuICAgIHRoaXMucmVuZGVyKCk7XG4gICAgY29uc3QgY2IgPSAoKSA9PiB0aGlzLnJlbmRlcigpO1xuICAgIHRoaXMuZW5naW5lLmFkZExpc3RlbmVyKGNiKTtcbiAgICB0aGlzLnVuc3Vic2NyaWJlID0gKCkgPT4gdGhpcy5lbmdpbmUucmVtb3ZlTGlzdGVuZXIoY2IpO1xuICB9XG5cbiAgb251bmxvYWQoKSB7XG4gICAgdGhpcy51bnN1YnNjcmliZT8uKCk7XG4gIH1cblxuICBwcml2YXRlIHJlbmRlcigpIHtcbiAgICBjb25zdCBlbCA9IHRoaXMuY29udGFpbmVyRWw7XG4gICAgZWwuZW1wdHkoKTtcbiAgICBlbC5hZGRDbGFzcyhcIm9wZW50b2RvLXNob3J0Y29kZVwiKTtcbiAgICB0cnkge1xuICAgICAgdGhpcy5yZW5kZXJJbm5lcihlbCk7XG4gICAgfSBjYXRjaCAoZTogdW5rbm93bikge1xuICAgICAgY29uc3QgbXNnID0gZSBpbnN0YW5jZW9mIEVycm9yID8gZS5tZXNzYWdlIDogU3RyaW5nKGUpO1xuICAgICAgZWwuY3JlYXRlRGl2KHsgY2xzOiBcIm9wZW50b2RvLWVycm9yXCIsIHRleHQ6IHRmKFwicmVuZGVyLWVycm9yXCIpKG1zZykgfSk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJJbm5lcihlbDogSFRNTEVsZW1lbnQpIHtcbiAgICBpZiAodGhpcy5wYXJzZUVycm9yKSB7XG4gICAgICBlbC5jcmVhdGVEaXYoeyBjbHM6IFwib3BlbnRvZG8tZXJyb3JcIiwgdGV4dDogdGYoXCJmaWx0ZXItZXJyb3JcIikodGhpcy5wYXJzZUVycm9yKSB9KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBpZiAoIXRoaXMuZmlsdGVyKSByZXR1cm47XG5cbiAgICBpZiAoIXRoaXMuZW5naW5lLmxvYWRlZCkge1xuICAgICAgZWwuY3JlYXRlRGl2KHsgY2xzOiBcIm9wZW50b2RvLWxvYWRpbmdcIiwgdGV4dDogdChcImxvYWRpbmdcIikgfSk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgYWxsVGFza3MgPSBBcnJheS5mcm9tKHRoaXMuZW5naW5lLnRhc2tzLnZhbHVlcygpKTtcbiAgICBsZXQgbWF0Y2hlZCA9IGV2YWx1YXRlRmlsdGVyKHRoaXMuZmlsdGVyLCBhbGxUYXNrcywgdGhpcy5lbmdpbmUpO1xuXG4gICAgbWF0Y2hlZCA9IG1hdGNoZWQuZmlsdGVyKCh0KSA9PiAhdC5wYXJlbnRfaWQpO1xuXG4gICAgaWYgKHRoaXMuc2hvd1N1YnRhc2tzKSB7XG4gICAgICBjb25zdCBtYXRjaGVkSWRzID0gbmV3IFNldChtYXRjaGVkLm1hcCgodCkgPT4gdC5pZCkpO1xuICAgICAgY29uc3Qgc3VidGFza3MgPSBhbGxUYXNrcy5maWx0ZXIoXG4gICAgICAgICh0KSA9PiB0LnBhcmVudF9pZCAmJiBtYXRjaGVkSWRzLmhhcyh0LnBhcmVudF9pZCkgJiYgIXQuZGVsZXRlZF9hdCxcbiAgICAgICk7XG4gICAgICBtYXRjaGVkID0gWy4uLm1hdGNoZWQsIC4uLnN1YnRhc2tzXTtcbiAgICB9XG5cbiAgICBtYXRjaGVkLnNvcnQoKGEsIGIpID0+IHtcbiAgICAgIGlmIChhLmNvbXBsZXRlZF9hdCAmJiAhYi5jb21wbGV0ZWRfYXQpIHJldHVybiAxO1xuICAgICAgaWYgKCFhLmNvbXBsZXRlZF9hdCAmJiBiLmNvbXBsZXRlZF9hdCkgcmV0dXJuIC0xO1xuXG4gICAgICBzd2l0Y2ggKHRoaXMuc29ydE1vZGUpIHtcbiAgICAgICAgY2FzZSBcImR1ZVwiOlxuICAgICAgICAgIGlmIChhLmR1ZSAmJiBiLmR1ZSkgcmV0dXJuIGEuZHVlLmRhdGUubG9jYWxlQ29tcGFyZShiLmR1ZS5kYXRlKTtcbiAgICAgICAgICBpZiAoYS5kdWUgJiYgIWIuZHVlKSByZXR1cm4gLTE7XG4gICAgICAgICAgaWYgKCFhLmR1ZSAmJiBiLmR1ZSkgcmV0dXJuIDE7XG4gICAgICAgICAgcmV0dXJuIDA7XG4gICAgICAgIGNhc2UgXCJjcmVhdGVkXCI6XG4gICAgICAgICAgcmV0dXJuIGEuY3JlYXRlZF9hdCAtIGIuY3JlYXRlZF9hdDtcbiAgICAgICAgY2FzZSBcInRpdGxlXCI6XG4gICAgICAgICAgcmV0dXJuIGEudGl0bGUubG9jYWxlQ29tcGFyZShiLnRpdGxlKTtcbiAgICAgICAgY2FzZSBcInByaW9yaXR5XCI6XG4gICAgICAgIGRlZmF1bHQ6XG4gICAgICAgICAgaWYgKChhLnByaW9yaXR5ID8/IDQpICE9PSAoYi5wcmlvcml0eSA/PyA0KSkgcmV0dXJuIChhLnByaW9yaXR5ID8/IDQpIC0gKGIucHJpb3JpdHkgPz8gNCk7XG4gICAgICAgICAgaWYgKGEuZHVlICYmIGIuZHVlKSByZXR1cm4gYS5kdWUuZGF0ZS5sb2NhbGVDb21wYXJlKGIuZHVlLmRhdGUpO1xuICAgICAgICAgIGlmIChhLmR1ZSAmJiAhYi5kdWUpIHJldHVybiAtMTtcbiAgICAgICAgICBpZiAoIWEuZHVlICYmIGIuZHVlKSByZXR1cm4gMTtcbiAgICAgICAgICByZXR1cm4gMDtcbiAgICAgIH1cbiAgICB9KTtcblxuICAgIC8vIEhlYWRlcjogY291bnQgKyByZWZyZXNoXG4gICAgY29uc3QgaGVhZGVyID0gZWwuY3JlYXRlRGl2KHsgY2xzOiBcIm90LWhlYWRlclwiIH0pO1xuICAgIGNvbnN0IG9wZW5Db3VudCA9IG1hdGNoZWQuZmlsdGVyKCh0KSA9PiAhdC5jb21wbGV0ZWRfYXQpLmxlbmd0aDtcbiAgICBjb25zdCBkb25lQ291bnQgPSBtYXRjaGVkLmZpbHRlcigodCkgPT4gdC5jb21wbGV0ZWRfYXQpLmxlbmd0aDtcbiAgICBjb25zdCBjb3VudEVsID0gaGVhZGVyLmNyZWF0ZVNwYW4oeyBjbHM6IFwib3QtY291bnRcIiB9KTtcbiAgICBjb3VudEVsLnNldFRleHQodGYoXCJ0YXNrLWNvdW50XCIpKG9wZW5Db3VudCwgZG9uZUNvdW50KSk7XG5cbiAgICBjb25zdCBzZXAgPSBoZWFkZXIuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1oZWFkZXItc2VwXCIsIHRleHQ6IFwiXHUwMEI3XCIgfSk7XG4gICAgY29uc3QgcmVmcmVzaEJ0biA9IGhlYWRlci5jcmVhdGVFbChcImJ1dHRvblwiLCB7IGNsczogXCJvdC1yZWZyZXNoLWJ0blwiIH0pO1xuICAgIHNldEljb24ocmVmcmVzaEJ0biwgXCJyZWZyZXNoLWN3XCIpO1xuICAgIHJlZnJlc2hCdG4uc2V0QXR0cmlidXRlKFwiYXJpYS1sYWJlbFwiLCB0KFwicmVmcmVzaFwiKSk7XG4gICAgcmVmcmVzaEJ0bi5hZGRFdmVudExpc3RlbmVyKFwiY2xpY2tcIiwgKCkgPT4gdGhpcy5yZW5kZXIoKSk7XG5cbiAgICAvLyBOZXcgdGFzayBpbnB1dFxuICAgIHRoaXMucmVuZGVyTmV3VGFza0lucHV0KGVsKTtcblxuICAgIC8vIFRhc2sgbGlzdFxuICAgIGlmIChtYXRjaGVkLmxlbmd0aCA9PT0gMCkge1xuICAgICAgZWwuY3JlYXRlRGl2KHsgY2xzOiBcIm90LWVtcHR5XCIsIHRleHQ6IHQoXCJlbXB0eVwiKSB9KTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuc2hvd1NlY3Rpb25zKSB7XG4gICAgICB0aGlzLnJlbmRlcldpdGhTZWN0aW9ucyhlbCwgbWF0Y2hlZCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMucmVuZGVyVGFza0xpc3QoZWwsIG1hdGNoZWQpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyVGFza0xpc3QoZWw6IEhUTUxFbGVtZW50LCB0YXNrczogVGFza1tdKSB7XG4gICAgbGV0IGRpc3BsYXlUYXNrczogVGFza1tdO1xuICAgIGxldCBzaG93TW9yZUJ0biA9IGZhbHNlO1xuXG4gICAgaWYgKHRoaXMubGltaXQgIT09IG51bGwpIHtcbiAgICAgIGRpc3BsYXlUYXNrcyA9IHRhc2tzLnNsaWNlKDAsIHRoaXMubGltaXQpO1xuICAgIH0gZWxzZSBpZiAodGhpcy5tb3JlICE9PSBudWxsKSB7XG4gICAgICBpZiAodGhpcy52aXNpYmxlQ291bnQgPD0gMCkgdGhpcy52aXNpYmxlQ291bnQgPSB0aGlzLm1vcmU7XG4gICAgICBkaXNwbGF5VGFza3MgPSB0YXNrcy5zbGljZSgwLCB0aGlzLnZpc2libGVDb3VudCk7XG4gICAgICBzaG93TW9yZUJ0biA9IHRoaXMudmlzaWJsZUNvdW50IDwgdGFza3MubGVuZ3RoO1xuICAgIH0gZWxzZSB7XG4gICAgICBkaXNwbGF5VGFza3MgPSB0YXNrcztcbiAgICB9XG5cbiAgICBjb25zdCBsaXN0RWwgPSBlbC5jcmVhdGVEaXYoeyBjbHM6IFwib3QtdGFzay1saXN0XCIgfSk7XG4gICAgdGhpcy5yZW5kZXJUYXNrSXRlbXMobGlzdEVsLCBkaXNwbGF5VGFza3MpO1xuXG4gICAgaWYgKHNob3dNb3JlQnRuKSB7XG4gICAgICBjb25zdCByZW1haW5pbmcgPSB0YXNrcy5sZW5ndGggLSB0aGlzLnZpc2libGVDb3VudDtcbiAgICAgIGNvbnN0IGJ0biA9IGVsLmNyZWF0ZUVsKFwiYnV0dG9uXCIsIHtcbiAgICAgICAgY2xzOiBcIm90LW1vcmUtYnRuXCIsXG4gICAgICAgIHRleHQ6IHRmKFwic2hvdy1tb3JlXCIpKHJlbWFpbmluZyksXG4gICAgICB9KTtcbiAgICAgIGJ0bi5hZGRFdmVudExpc3RlbmVyKFwiY2xpY2tcIiwgKCkgPT4ge1xuICAgICAgICB0aGlzLnZpc2libGVDb3VudCArPSB0aGlzLm1vcmUhO1xuICAgICAgICB0aGlzLnJlbmRlcigpO1xuICAgICAgfSk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJXaXRoU2VjdGlvbnMoZWw6IEhUTUxFbGVtZW50LCB0YXNrczogVGFza1tdKSB7XG4gICAgY29uc3Qgc2VjdGlvbk1hcCA9IG5ldyBNYXA8c3RyaW5nLCBUYXNrW10+KCk7XG4gICAgY29uc3Qgbm9TZWN0aW9uOiBUYXNrW10gPSBbXTtcbiAgICBjb25zdCBzZWN0aW9uT3JkZXI6IHN0cmluZ1tdID0gW107XG5cbiAgICBmb3IgKGNvbnN0IHRhc2sgb2YgdGFza3MpIHtcbiAgICAgIGlmICh0YXNrLnBhcmVudF9pZCkgY29udGludWU7XG4gICAgICBjb25zdCBzaWQgPSB0YXNrLnNlY3Rpb25faWQgPz8gXCJcIjtcbiAgICAgIGlmICghc2lkKSB7XG4gICAgICAgIG5vU2VjdGlvbi5wdXNoKHRhc2spO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgaWYgKCFzZWN0aW9uTWFwLmhhcyhzaWQpKSB7XG4gICAgICAgICAgc2VjdGlvbk1hcC5zZXQoc2lkLCBbXSk7XG4gICAgICAgICAgc2VjdGlvbk9yZGVyLnB1c2goc2lkKTtcbiAgICAgICAgfVxuICAgICAgICBzZWN0aW9uTWFwLmdldChzaWQpIS5wdXNoKHRhc2spO1xuICAgICAgfVxuICAgIH1cblxuICAgIGNvbnN0IHN1YnRhc2tzQnlQYXJlbnQgPSBuZXcgTWFwPHN0cmluZywgVGFza1tdPigpO1xuICAgIGlmICh0aGlzLnNob3dTdWJ0YXNrcykge1xuICAgICAgZm9yIChjb25zdCB0YXNrIG9mIHRhc2tzKSB7XG4gICAgICAgIGlmICghdGFzay5wYXJlbnRfaWQpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBsaXN0ID0gc3VidGFza3NCeVBhcmVudC5nZXQodGFzay5wYXJlbnRfaWQpID8/IFtdO1xuICAgICAgICBsaXN0LnB1c2godGFzayk7XG4gICAgICAgIHN1YnRhc2tzQnlQYXJlbnQuc2V0KHRhc2sucGFyZW50X2lkLCBsaXN0KTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICBpZiAobm9TZWN0aW9uLmxlbmd0aCA+IDApIHtcbiAgICAgIHRoaXMucmVuZGVyU2VjdGlvbkJsb2NrKGVsLCBudWxsLCBub1NlY3Rpb24sIHN1YnRhc2tzQnlQYXJlbnQpO1xuICAgIH1cbiAgICBmb3IgKGNvbnN0IHNpZCBvZiBzZWN0aW9uT3JkZXIpIHtcbiAgICAgIGNvbnN0IHNlY3Rpb25UYXNrcyA9IHNlY3Rpb25NYXAuZ2V0KHNpZCkhO1xuICAgICAgdGhpcy5yZW5kZXJTZWN0aW9uQmxvY2soZWwsIHNpZCwgc2VjdGlvblRhc2tzLCBzdWJ0YXNrc0J5UGFyZW50KTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHJlbmRlclNlY3Rpb25CbG9jayhcbiAgICBlbDogSFRNTEVsZW1lbnQsXG4gICAgc2VjdGlvbklkOiBzdHJpbmcgfCBudWxsLFxuICAgIHRhc2tzOiBUYXNrW10sXG4gICAgc3VidGFza3NCeVBhcmVudDogTWFwPHN0cmluZywgVGFza1tdPixcbiAgKSB7XG4gICAgY29uc3Qgc2VjdGlvbktleSA9IHNlY3Rpb25JZCA/PyBcIl9fbm9uZV9fXCI7XG4gICAgY29uc3Qgc2VjdGlvbk5hbWUgPSBzZWN0aW9uSWQgPyAodGhpcy5lbmdpbmUuZ2V0U2VjdGlvbk5hbWUoc2VjdGlvbklkKSA/PyBzZWN0aW9uSWQpIDogbnVsbDtcblxuICAgIGNvbnN0IHdyYXBwZXIgPSBlbC5jcmVhdGVEaXYoeyBjbHM6IFwib3Qtc2VjdGlvblwiIH0pO1xuXG4gICAgaWYgKHNlY3Rpb25OYW1lKSB7XG4gICAgICB3cmFwcGVyLmNyZWF0ZURpdih7IGNsczogXCJvdC1zZWN0aW9uLWhlYWRlclwiLCB0ZXh0OiBzZWN0aW9uTmFtZSB9KTtcbiAgICB9XG5cbiAgICBsZXQgZGlzcGxheVRhc2tzOiBUYXNrW107XG4gICAgbGV0IHNob3dNb3JlQnRuID0gZmFsc2U7XG5cbiAgICBpZiAodGhpcy5saW1pdCAhPT0gbnVsbCkge1xuICAgICAgZGlzcGxheVRhc2tzID0gdGFza3Muc2xpY2UoMCwgdGhpcy5saW1pdCk7XG4gICAgfSBlbHNlIGlmICh0aGlzLm1vcmUgIT09IG51bGwpIHtcbiAgICAgIGNvbnN0IHZpc2libGUgPSB0aGlzLnNlY3Rpb25WaXNpYmxlQ291bnRzLmdldChzZWN0aW9uS2V5KSA/PyB0aGlzLm1vcmU7XG4gICAgICBkaXNwbGF5VGFza3MgPSB0YXNrcy5zbGljZSgwLCB2aXNpYmxlKTtcbiAgICAgIHNob3dNb3JlQnRuID0gdmlzaWJsZSA8IHRhc2tzLmxlbmd0aDtcbiAgICB9IGVsc2Uge1xuICAgICAgZGlzcGxheVRhc2tzID0gdGFza3M7XG4gICAgfVxuXG4gICAgY29uc3QgbGlzdEVsID0gd3JhcHBlci5jcmVhdGVEaXYoeyBjbHM6IFwib3QtdGFzay1saXN0XCIgfSk7XG5cbiAgICBpZiAodGhpcy5zaG93U3VidGFza3MpIHtcbiAgICAgIGZvciAoY29uc3QgdGFzayBvZiBkaXNwbGF5VGFza3MpIHtcbiAgICAgICAgY29uc3QgY2hpbGRyZW4gPSBzdWJ0YXNrc0J5UGFyZW50LmdldCh0YXNrLmlkKTtcbiAgICAgICAgdGhpcy5yZW5kZXJUYXNrKGxpc3RFbCwgdGFzaywgMCwgY2hpbGRyZW4pO1xuICAgICAgICBpZiAoY2hpbGRyZW4pIHtcbiAgICAgICAgICBjb25zdCBzdWJMaXN0ID0gbGlzdEVsLmNyZWF0ZURpdih7IGNsczogXCJvdC1zdWJ0YXNrLWdyb3VwXCIgfSk7XG4gICAgICAgICAgZm9yIChjb25zdCBjaGlsZCBvZiBjaGlsZHJlbikge1xuICAgICAgICAgICAgdGhpcy5yZW5kZXJUYXNrKHN1Ykxpc3QsIGNoaWxkLCAxKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9IGVsc2Uge1xuICAgICAgZm9yIChjb25zdCB0YXNrIG9mIGRpc3BsYXlUYXNrcykge1xuICAgICAgICB0aGlzLnJlbmRlclRhc2sobGlzdEVsLCB0YXNrLCAwKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICBpZiAoc2hvd01vcmVCdG4pIHtcbiAgICAgIGNvbnN0IHZpc2libGUgPSB0aGlzLnNlY3Rpb25WaXNpYmxlQ291bnRzLmdldChzZWN0aW9uS2V5KSA/PyB0aGlzLm1vcmUhO1xuICAgICAgY29uc3QgcmVtYWluaW5nID0gdGFza3MubGVuZ3RoIC0gdmlzaWJsZTtcbiAgICAgIGNvbnN0IGJ0biA9IHdyYXBwZXIuY3JlYXRlRWwoXCJidXR0b25cIiwge1xuICAgICAgICBjbHM6IFwib3QtbW9yZS1idG5cIixcbiAgICAgICAgdGV4dDogdGYoXCJzaG93LW1vcmVcIikocmVtYWluaW5nKSxcbiAgICAgIH0pO1xuICAgICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoXCJjbGlja1wiLCAoKSA9PiB7XG4gICAgICAgIGNvbnN0IGN1ciA9IHRoaXMuc2VjdGlvblZpc2libGVDb3VudHMuZ2V0KHNlY3Rpb25LZXkpID8/IHRoaXMubW9yZSE7XG4gICAgICAgIHRoaXMuc2VjdGlvblZpc2libGVDb3VudHMuc2V0KHNlY3Rpb25LZXksIGN1ciArIHRoaXMubW9yZSEpO1xuICAgICAgICB0aGlzLnJlbmRlcigpO1xuICAgICAgfSk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJUYXNrSXRlbXMobGlzdEVsOiBIVE1MRWxlbWVudCwgZGlzcGxheVRhc2tzOiBUYXNrW10pIHtcbiAgICBpZiAodGhpcy5zaG93U3VidGFza3MpIHtcbiAgICAgIGNvbnN0IHBhcmVudElkcyA9IG5ldyBTZXQoZGlzcGxheVRhc2tzLmZpbHRlcigodCkgPT4gIXQucGFyZW50X2lkKS5tYXAoKHQpID0+IHQuaWQpKTtcbiAgICAgIGNvbnN0IGNoaWxkcmVuT2YgPSBuZXcgTWFwPHN0cmluZywgVGFza1tdPigpO1xuICAgICAgY29uc3Qgcm9vdHM6IFRhc2tbXSA9IFtdO1xuICAgICAgZm9yIChjb25zdCB0YXNrIG9mIGRpc3BsYXlUYXNrcykge1xuICAgICAgICBpZiAodGFzay5wYXJlbnRfaWQgJiYgcGFyZW50SWRzLmhhcyh0YXNrLnBhcmVudF9pZCkpIHtcbiAgICAgICAgICBjb25zdCBsaXN0ID0gY2hpbGRyZW5PZi5nZXQodGFzay5wYXJlbnRfaWQpID8/IFtdO1xuICAgICAgICAgIGxpc3QucHVzaCh0YXNrKTtcbiAgICAgICAgICBjaGlsZHJlbk9mLnNldCh0YXNrLnBhcmVudF9pZCwgbGlzdCk7XG4gICAgICAgIH0gZWxzZSBpZiAoIXRhc2sucGFyZW50X2lkKSB7XG4gICAgICAgICAgcm9vdHMucHVzaCh0YXNrKTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICByb290cy5wdXNoKHRhc2spO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICBmb3IgKGNvbnN0IHRhc2sgb2Ygcm9vdHMpIHtcbiAgICAgICAgY29uc3QgY2hpbGRyZW4gPSBjaGlsZHJlbk9mLmdldCh0YXNrLmlkKTtcbiAgICAgICAgdGhpcy5yZW5kZXJUYXNrKGxpc3RFbCwgdGFzaywgMCwgY2hpbGRyZW4pO1xuICAgICAgICBpZiAoY2hpbGRyZW4pIHtcbiAgICAgICAgICBjb25zdCBzdWJMaXN0ID0gbGlzdEVsLmNyZWF0ZURpdih7IGNsczogXCJvdC1zdWJ0YXNrLWdyb3VwXCIgfSk7XG4gICAgICAgICAgZm9yIChjb25zdCBjaGlsZCBvZiBjaGlsZHJlbikge1xuICAgICAgICAgICAgdGhpcy5yZW5kZXJUYXNrKHN1Ykxpc3QsIGNoaWxkLCAxKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9IGVsc2Uge1xuICAgICAgZm9yIChjb25zdCB0YXNrIG9mIGRpc3BsYXlUYXNrcykge1xuICAgICAgICB0aGlzLnJlbmRlclRhc2sobGlzdEVsLCB0YXNrLCAwKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHJlbmRlclRhc2sobGlzdEVsOiBIVE1MRWxlbWVudCwgdGFzazogVGFzaywgZGVwdGggPSAwLCBjaGlsZHJlbj86IFRhc2tbXSwgaXNMYXN0Q2hpbGQgPSBmYWxzZSkge1xuICAgIGNvbnN0IHJvdyA9IGxpc3RFbC5jcmVhdGVEaXYoeyBjbHM6IFwib3QtdGFza1wiIH0pO1xuICAgIGlmIChkZXB0aCA+IDApIHtcbiAgICAgIHJvdy5hZGRDbGFzcyhcIm90LXRhc2stLXN1YnRhc2tcIik7XG4gICAgfVxuICAgIGlmIChjaGlsZHJlbiAmJiBjaGlsZHJlbi5sZW5ndGggPiAwKSB7XG4gICAgICByb3cuYWRkQ2xhc3MoXCJvdC10YXNrLS1oYXMtc3VidGFza3NcIik7XG4gICAgfVxuICAgIGlmICh0YXNrLmNvbXBsZXRlZF9hdCkgcm93LmFkZENsYXNzKFwib3QtdGFzay0tZG9uZVwiKTtcblxuICAgIGlmICh0YXNrLmR1ZSAmJiAhdGFzay5jb21wbGV0ZWRfYXQpIHtcbiAgICAgIGNvbnN0IHRvZGF5U3RyID0gbmV3IERhdGUoKS50b0lTT1N0cmluZygpLnNsaWNlKDAsIDEwKTtcbiAgICAgIGlmICh0YXNrLmR1ZS5kYXRlIDwgdG9kYXlTdHIpIHtcbiAgICAgICAgcm93LmFkZENsYXNzKFwib3QtdGFzay0tb3ZlcmR1ZVwiKTtcbiAgICAgIH0gZWxzZSBpZiAodGFzay5kdWUuZGF0ZSA9PT0gdG9kYXlTdHIpIHtcbiAgICAgICAgcm93LmFkZENsYXNzKFwib3QtdGFzay0tZHVlLXRvZGF5XCIpO1xuICAgICAgfVxuICAgIH1cblxuICAgIGNvbnN0IHByaW8gPSB0YXNrLnByaW9yaXR5ID8/IDQ7XG4gICAgY29uc3QgY29sb3IgPSBQUklPUklUWV9DU1NfVkFSU1twcmlvXSA/PyBQUklPUklUWV9DU1NfVkFSU1s0XTtcblxuICAgIC8vIENoZWNrYm94IChyb3VuZCwgY29sb3JlZCBieSBwcmlvcml0eSlcbiAgICBjb25zdCBjaGVja1dyYXAgPSByb3cuY3JlYXRlRGl2KHsgY2xzOiBcIm90LWNoZWNrLXdyYXBcIiB9KTtcbiAgICBjb25zdCBjaGVja0J0biA9IGNoZWNrV3JhcC5jcmVhdGVFbChcImJ1dHRvblwiLCB7IGNsczogXCJvdC1jaGVja1wiIH0pO1xuICAgIGNoZWNrQnRuLnN0eWxlLnNldFByb3BlcnR5KFwiLS1vdC1wcmlvLWNvbG9yXCIsIGNvbG9yKTtcbiAgICBpZiAodGFzay5jb21wbGV0ZWRfYXQpIHtcbiAgICAgIGNoZWNrQnRuLmFkZENsYXNzKFwib3QtY2hlY2stLWRvbmVcIik7XG4gICAgICBzZXRJY29uKGNoZWNrQnRuLCBcImNoZWNrXCIpO1xuICAgIH1cbiAgICBjaGVja0J0bi5hZGRFdmVudExpc3RlbmVyKFwiY2xpY2tcIiwgYXN5bmMgKCkgPT4ge1xuICAgICAgY2hlY2tCdG4uc2V0QXR0cmlidXRlKFwiZGlzYWJsZWRcIiwgXCJ0cnVlXCIpO1xuICAgICAgdHJ5IHtcbiAgICAgICAgaWYgKHRhc2suY29tcGxldGVkX2F0KSB7XG4gICAgICAgICAgYXdhaXQgdGhpcy5lbmdpbmUucHVzaFJlb3BlblRhc2sodGFzay5pZCk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgYXdhaXQgdGhpcy5lbmdpbmUucHVzaENvbXBsZXRlVGFzayh0YXNrLmlkKTtcbiAgICAgICAgfVxuICAgICAgfSBjYXRjaCB7IC8qIHdpbGwgcmVmcmVzaCBvbiBuZXh0IHN5bmMgKi8gfVxuICAgIH0pO1xuXG4gICAgY29uc3QgYm9keSA9IHJvdy5jcmVhdGVEaXYoeyBjbHM6IFwib3QtdGFzay1ib2R5XCIgfSk7XG5cbiAgICAvLyBMaW5lIDE6IHRpdGxlXG4gICAgY29uc3QgdGl0bGVFbCA9IGJvZHkuY3JlYXRlRWwoXCJhXCIsIHtcbiAgICAgIGNsczogXCJvdC10aXRsZVwiLFxuICAgICAgdGV4dDogdGFzay50aXRsZSxcbiAgICAgIGhyZWY6IGAke3RoaXMuc2VydmVyVXJsfS8/dGFzaz0ke2VuY29kZVVSSUNvbXBvbmVudCh0YXNrLmlkKX1gLFxuICAgIH0pO1xuICAgIHRpdGxlRWwuc2V0QXR0cmlidXRlKFwidGFyZ2V0XCIsIFwiX2JsYW5rXCIpO1xuICAgIHRpdGxlRWwuc2V0QXR0cmlidXRlKFwicmVsXCIsIFwibm9vcGVuZXJcIik7XG5cbiAgICAvLyBMaW5lIDI6IG1ldGFkYXRhXG4gICAgY29uc3QgaGFzQ2hpbGRyZW4gPSBjaGlsZHJlbiAmJiBjaGlsZHJlbi5sZW5ndGggPiAwO1xuICAgIGNvbnN0IGhhc01ldGEgPSB0YXNrLmR1ZSB8fCBwcmlvIDwgNCB8fCB0YXNrLnByb2plY3RfaWQgfHwgKHRhc2subGFiZWxzID8/IFtdKS5sZW5ndGggPiAwIHx8IGhhc0NoaWxkcmVuO1xuICAgIGlmIChoYXNNZXRhKSB7XG4gICAgICBjb25zdCBtZXRhID0gYm9keS5jcmVhdGVEaXYoeyBjbHM6IFwib3QtbWV0YVwiIH0pO1xuXG4gICAgICAvLyBEdWUgZGF0ZVxuICAgICAgaWYgKHRhc2suZHVlKSB7XG4gICAgICAgIGNvbnN0IGR1ZUVsID0gbWV0YS5jcmVhdGVTcGFuKHsgY2xzOiBcIm90LWR1ZVwiIH0pO1xuICAgICAgICBjb25zdCB0b2RheSA9IG5ldyBEYXRlKCkudG9JU09TdHJpbmcoKS5zbGljZSgwLCAxMCk7XG4gICAgICAgIGlmICh0YXNrLmR1ZS5kYXRlIDwgdG9kYXkgJiYgIXRhc2suY29tcGxldGVkX2F0KSB7XG4gICAgICAgICAgZHVlRWwuYWRkQ2xhc3MoXCJvdC1kdWUtLW92ZXJkdWVcIik7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgaWNvbiA9IGR1ZUVsLmNyZWF0ZVNwYW4oeyBjbHM6IFwib3QtZHVlLWljb25cIiB9KTtcbiAgICAgICAgc2V0SWNvbihpY29uLCBcImNhbGVuZGFyXCIpO1xuICAgICAgICBjb25zdCBsYWJlbCA9IGZvcm1hdER1ZUxhYmVsKHRhc2suZHVlLmRhdGUpO1xuICAgICAgICBkdWVFbC5jcmVhdGVTcGFuKHsgdGV4dDogdGFzay5kdWUudGltZSA/IGAke2xhYmVsfSAke3Rhc2suZHVlLnRpbWV9YCA6IGxhYmVsIH0pO1xuICAgICAgfVxuXG4gICAgICAvLyBQcmlvcml0eVxuICAgICAgaWYgKHByaW8gPCA0KSB7XG4gICAgICAgIGNvbnN0IHByaW9FbCA9IG1ldGEuY3JlYXRlU3Bhbih7IGNsczogYG90LXByaW8gb3QtcHJpby0tJHtwcmlvfWAgfSk7XG4gICAgICAgIGNvbnN0IHByaW9JY29uID0gcHJpb0VsLmNyZWF0ZVNwYW4oeyBjbHM6IFwib3QtcHJpby1pY29uXCIgfSk7XG4gICAgICAgIHNldEljb24ocHJpb0ljb24sIFwiYmFyLWNoYXJ0LTJcIik7XG4gICAgICAgIHByaW9FbC5jcmVhdGVTcGFuKHsgdGV4dDogYFAke3ByaW99YCB9KTtcbiAgICAgIH1cblxuICAgICAgLy8gUHJvamVjdFxuICAgICAgaWYgKHRhc2sucHJvamVjdF9pZCkge1xuICAgICAgICBjb25zdCBwcm9qTmFtZSA9IHRoaXMuZW5naW5lLmdldFByb2plY3ROYW1lKHRhc2sucHJvamVjdF9pZCk7XG4gICAgICAgIGlmIChwcm9qTmFtZSkge1xuICAgICAgICAgIGNvbnN0IHByb2pFbCA9IG1ldGEuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1wcm9qZWN0XCIgfSk7XG4gICAgICAgICAgY29uc3QgcHJvakljb24gPSBwcm9qRWwuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1wcm9qZWN0LWljb25cIiB9KTtcbiAgICAgICAgICBzZXRJY29uKHByb2pJY29uLCBcImZvbGRlclwiKTtcbiAgICAgICAgICBwcm9qRWwuY3JlYXRlU3Bhbih7IHRleHQ6IHByb2pOYW1lIH0pO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIC8vIFN1YnRhc2sgY291bnRcbiAgICAgIGlmIChoYXNDaGlsZHJlbikge1xuICAgICAgICBjb25zdCBkb25lID0gY2hpbGRyZW4hLmZpbHRlcigoYykgPT4gYy5jb21wbGV0ZWRfYXQpLmxlbmd0aDtcbiAgICAgICAgY29uc3QgdG90YWwgPSBjaGlsZHJlbiEubGVuZ3RoO1xuICAgICAgICBjb25zdCBzdWJFbCA9IG1ldGEuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1zdWJ0YXNrLWNvdW50XCIgfSk7XG4gICAgICAgIGNvbnN0IHN1Ykljb24gPSBzdWJFbC5jcmVhdGVTcGFuKHsgY2xzOiBcIm90LXN1YnRhc2staWNvblwiIH0pO1xuICAgICAgICBzZXRJY29uKHN1Ykljb24sIFwiZ2l0LW1lcmdlXCIpO1xuICAgICAgICBzdWJFbC5jcmVhdGVTcGFuKHsgdGV4dDogYCR7ZG9uZX0vJHt0b3RhbH1gIH0pO1xuICAgICAgfVxuXG4gICAgICAvLyBMYWJlbHNcbiAgICAgIGZvciAoY29uc3QgbGlkIG9mIHRhc2subGFiZWxzID8/IFtdKSB7XG4gICAgICAgIGNvbnN0IGxuYW1lID0gdGhpcy5lbmdpbmUuZ2V0TGFiZWxOYW1lKGxpZCk7XG4gICAgICAgIGlmIChsbmFtZSkge1xuICAgICAgICAgIG1ldGEuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1sYWJlbFwiLCB0ZXh0OiBsbmFtZSB9KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyTmV3VGFza0lucHV0KGVsOiBIVE1MRWxlbWVudCkge1xuICAgIGNvbnN0IHJvdyA9IGVsLmNyZWF0ZURpdih7IGNsczogXCJvdC1uZXctdGFza1wiIH0pO1xuXG4gICAgY29uc3QgcGx1c0ljb24gPSByb3cuY3JlYXRlU3Bhbih7IGNsczogXCJvdC1uZXctcGx1c1wiIH0pO1xuICAgIHNldEljb24ocGx1c0ljb24sIFwicGx1c1wiKTtcblxuICAgIGNvbnN0IGlucHV0ID0gcm93LmNyZWF0ZUVsKFwiaW5wdXRcIiwge1xuICAgICAgdHlwZTogXCJ0ZXh0XCIsXG4gICAgICBjbHM6IFwib3QtbmV3LWlucHV0XCIsXG4gICAgICBwbGFjZWhvbGRlcjogdChcImFkZC10YXNrXCIpLFxuICAgIH0pO1xuXG4gICAgaW5wdXQuYWRkRXZlbnRMaXN0ZW5lcihcImtleWRvd25cIiwgYXN5bmMgKGU6IEtleWJvYXJkRXZlbnQpID0+IHtcbiAgICAgIGlmIChlLmtleSA9PT0gXCJFbnRlclwiICYmIGlucHV0LnZhbHVlLnRyaW0oKSkge1xuICAgICAgICBpbnB1dC5kaXNhYmxlZCA9IHRydWU7XG5cbiAgICAgICAgY29uc3QgcWEgPSBwYXJzZVF1aWNrQWRkKGlucHV0LnZhbHVlLnRyaW0oKSwgdGhpcy5lbmdpbmUpO1xuXG4gICAgICAgIGNvbnN0IGZpbHRlckRlZmF1bHRzID0gdGhpcy5maWx0ZXJcbiAgICAgICAgICA/IGV4dHJhY3REZWZhdWx0cyh0aGlzLmZpbHRlciwgdGhpcy5lbmdpbmUpXG4gICAgICAgICAgOiB7IHByb2plY3RJZDogbnVsbCwgZHVlOiBudWxsIH07XG5cbiAgICAgICAgY29uc3QgbWVyZ2VkID0ge1xuICAgICAgICAgIHByb2plY3RJZDogcWEucHJvamVjdElkID8/IGZpbHRlckRlZmF1bHRzLnByb2plY3RJZCxcbiAgICAgICAgICBkdWU6IHFhLmR1ZSA/PyBmaWx0ZXJEZWZhdWx0cy5kdWUsXG4gICAgICAgIH07XG5cbiAgICAgICAgY29uc3QgY3JlYXRlZCA9IGF3YWl0IHRoaXMub25DcmVhdGVUYXNrKFxuICAgICAgICAgIHFhLnRpdGxlLFxuICAgICAgICAgIG1lcmdlZCxcbiAgICAgICAgICBxYS5sYWJlbHMsXG4gICAgICAgICAgcWEucHJpb3JpdHksXG4gICAgICAgICk7XG4gICAgICAgIGlmIChjcmVhdGVkKSB7XG4gICAgICAgICAgaW5wdXQudmFsdWUgPSBcIlwiO1xuICAgICAgICB9XG4gICAgICAgIGlucHV0LmRpc2FibGVkID0gZmFsc2U7XG4gICAgICAgIGlucHV0LmZvY3VzKCk7XG4gICAgICB9XG4gICAgfSk7XG4gIH1cbn1cbiIsICJleHBvcnQgdHlwZSBGaWx0ZXJOb2RlID1cbiAgfCB7IHR5cGU6IFwiYW5kXCI7IGxlZnQ6IEZpbHRlck5vZGU7IHJpZ2h0OiBGaWx0ZXJOb2RlIH1cbiAgfCB7IHR5cGU6IFwib3JcIjsgbGVmdDogRmlsdGVyTm9kZTsgcmlnaHQ6IEZpbHRlck5vZGUgfVxuICB8IHsgdHlwZTogXCJub3RcIjsgY2hpbGQ6IEZpbHRlck5vZGUgfVxuICB8IHsgdHlwZTogXCJwcm9qZWN0XCI7IG5hbWU6IHN0cmluZzsgcmVjdXJzaXZlOiBib29sZWFuIH1cbiAgfCB7IHR5cGU6IFwibGFiZWxcIjsgbmFtZTogc3RyaW5nIH1cbiAgfCB7IHR5cGU6IFwicHJpb3JpdHlcIjsgdmFsdWU6IG51bWJlciB9XG4gIHwgeyB0eXBlOiBcImNvbXBhcmlzb25cIjsgZmllbGQ6IHN0cmluZzsgb3A6IENvbXBhcmVPcDsgdmFsdWU6IERhdGVWYWx1ZSB9XG4gIHwgeyB0eXBlOiBcImtleXdvcmRcIjsgbmFtZTogc3RyaW5nIH1cbiAgfCB7IHR5cGU6IFwic2VhcmNoXCI7IGZpZWxkOiBcInRpdGxlXCIgfCBcIm5vdGVzXCIgfCBcImJvdGhcIjsgdGV4dDogc3RyaW5nIH1cbiAgfCB7IHR5cGU6IFwic2VjdGlvblwiOyBuYW1lOiBzdHJpbmcgfVxuICB8IHsgdHlwZTogXCJlbmVyZ3lcIjsgdmFsdWU6IFwiZGVlcFwiIHwgXCJtZWRpdW1cIiB8IFwibG93XCIgfVxuICB8IHsgdHlwZTogXCJub0ZpZWxkXCI7IGZpZWxkOiBzdHJpbmcgfTtcblxuZXhwb3J0IHR5cGUgQ29tcGFyZU9wID0gXCI8XCIgfCBcIjw9XCIgfCBcIj1cIiB8IFwiPj1cIiB8IFwiPlwiIHwgXCJiZWZvcmVcIiB8IFwiYWZ0ZXJcIjtcblxuZXhwb3J0IHR5cGUgRGF0ZVZhbHVlID1cbiAgfCB7IGtpbmQ6IFwicmVsYXRpdmVcIjsgbmFtZTogc3RyaW5nIH0gLy8gdG9kYXksIHRvbW9ycm93LCB5ZXN0ZXJkYXksIHdlZWtkYXlcbiAgfCB7IGtpbmQ6IFwiYWJzb2x1dGVcIjsgZGF0ZTogc3RyaW5nIH0gLy8gWVlZWS1NTS1ERFxuICB8IHsga2luZDogXCJvZmZzZXRcIjsgZGF5czogbnVtYmVyOyBkaXJlY3Rpb246IFwiZnV0dXJlXCIgfCBcInBhc3RcIiB9IC8vIE4gZGF5cywgTiBkYXlzIGFnb1xuICB8IHsga2luZDogXCJwZXJpb2RcIjsgbmFtZTogc3RyaW5nIH07IC8vIHRoaXMgd2VlaywgbGFzdCBtb250aCwgZXRjLlxuXG5jb25zdCBLRVlXT1JEUyA9IG5ldyBTZXQoW1xuICBcIm92ZXJkdWVcIiwgXCJ0b2RheVwiLCBcInRvbW9ycm93XCIsIFwibm8gZGF0ZVwiLCBcIm5vIHRpbWVcIiwgXCJubyBkZWFkbGluZVwiLFxuICBcIm5vIHN0YXJ0XCIsIFwibm8gcHJvamVjdFwiLCBcIm5vIGxhYmVsc1wiLCBcInNvbWVkYXlcIiwgXCJkZWZlcnJlZFwiLCBcImV2ZW5pbmdcIixcbiAgXCJtb3JuaW5nXCIsIFwiYWZ0ZXJub29uXCIsIFwiYmxvY2tlZFwiLCBcInVuYmxvY2tlZFwiLCBcImF2YWlsYWJsZVwiLCBcImhhYml0XCIsXG4gIFwicmVjdXJyaW5nXCIsIFwic3VidGFza1wiLCBcImNvbXBsZXRlZFwiLCBcIm9wZW5cIixcbl0pO1xuXG5jb25zdCBDT01QQVJFX0ZJRUxEUyA9IG5ldyBTZXQoW1wiZHVlXCIsIFwiY3JlYXRlZFwiLCBcImRlYWRsaW5lXCIsIFwic3RhcnRcIiwgXCJjb21wbGV0ZWRcIl0pO1xuY29uc3QgQ09NUEFSRV9PUFMgPSBuZXcgU2V0KFtcIjxcIiwgXCI8PVwiLCBcIj1cIiwgXCI+PVwiLCBcIj5cIiwgXCJiZWZvcmVcIiwgXCJhZnRlclwiXSk7XG5cbmNvbnN0IFdFRUtEQVlTID0gbmV3IFNldChbXG4gIFwibW9uZGF5XCIsIFwidHVlc2RheVwiLCBcIndlZG5lc2RheVwiLCBcInRodXJzZGF5XCIsIFwiZnJpZGF5XCIsIFwic2F0dXJkYXlcIiwgXCJzdW5kYXlcIixcbl0pO1xuXG5jbGFzcyBQYXJzZUVycm9yIGV4dGVuZHMgRXJyb3Ige1xuICBjb25zdHJ1Y3RvcihcbiAgICBtZXNzYWdlOiBzdHJpbmcsXG4gICAgcHVibGljIHBvc2l0aW9uOiBudW1iZXIsXG4gICkge1xuICAgIHN1cGVyKG1lc3NhZ2UpO1xuICAgIHRoaXMubmFtZSA9IFwiUGFyc2VFcnJvclwiO1xuICB9XG59XG5cbmNsYXNzIFRva2VuU3RyZWFtIHtcbiAgcG9zID0gMDtcblxuICBjb25zdHJ1Y3Rvcihwcml2YXRlIGlucHV0OiBzdHJpbmcpIHt9XG5cbiAgc2tpcFdoaXRlc3BhY2UoKSB7XG4gICAgd2hpbGUgKHRoaXMucG9zIDwgdGhpcy5pbnB1dC5sZW5ndGggJiYgL1xccy8udGVzdCh0aGlzLmlucHV0W3RoaXMucG9zXSkpIHtcbiAgICAgIHRoaXMucG9zKys7XG4gICAgfVxuICB9XG5cbiAgcGVlaygpOiBzdHJpbmcgfCB1bmRlZmluZWQge1xuICAgIHRoaXMuc2tpcFdoaXRlc3BhY2UoKTtcbiAgICByZXR1cm4gdGhpcy5pbnB1dFt0aGlzLnBvc107XG4gIH1cblxuICBtYXRjaChzOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICB0aGlzLnNraXBXaGl0ZXNwYWNlKCk7XG4gICAgaWYgKHRoaXMuaW5wdXQuc3Vic3RyaW5nKHRoaXMucG9zLCB0aGlzLnBvcyArIHMubGVuZ3RoKS50b0xvd2VyQ2FzZSgpID09PSBzLnRvTG93ZXJDYXNlKCkpIHtcbiAgICAgIHRoaXMucG9zICs9IHMubGVuZ3RoO1xuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfVxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIG1hdGNoV29yZCh3b3JkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICB0aGlzLnNraXBXaGl0ZXNwYWNlKCk7XG4gICAgY29uc3QgcmVtYWluaW5nID0gdGhpcy5pbnB1dC5zdWJzdHJpbmcodGhpcy5wb3MpLnRvTG93ZXJDYXNlKCk7XG4gICAgaWYgKHJlbWFpbmluZy5zdGFydHNXaXRoKHdvcmQudG9Mb3dlckNhc2UoKSkpIHtcbiAgICAgIGNvbnN0IG5leHRDaGFyID0gdGhpcy5pbnB1dFt0aGlzLnBvcyArIHdvcmQubGVuZ3RoXTtcbiAgICAgIGlmICghbmV4dENoYXIgfHwgL1tcXHMmfCEoKT08Pl0vLnRlc3QobmV4dENoYXIpKSB7XG4gICAgICAgIHRoaXMucG9zICs9IHdvcmQubGVuZ3RoO1xuICAgICAgICByZXR1cm4gdHJ1ZTtcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgcmVhZE5hbWUoKTogc3RyaW5nIHtcbiAgICB0aGlzLnNraXBXaGl0ZXNwYWNlKCk7XG4gICAgaWYgKHRoaXMucG9zIDwgdGhpcy5pbnB1dC5sZW5ndGggJiYgdGhpcy5pbnB1dFt0aGlzLnBvc10gPT09ICdcIicpIHtcbiAgICAgIHJldHVybiB0aGlzLnJlYWRRdW90ZWROYW1lKCk7XG4gICAgfVxuICAgIGNvbnN0IHN0YXJ0ID0gdGhpcy5wb3M7XG4gICAgd2hpbGUgKHRoaXMucG9zIDwgdGhpcy5pbnB1dC5sZW5ndGggJiYgIS9bXFxzXCImfCEoKT08Pl0vLnRlc3QodGhpcy5pbnB1dFt0aGlzLnBvc10pKSB7XG4gICAgICB0aGlzLnBvcysrO1xuICAgIH1cbiAgICBpZiAodGhpcy5wb3MgPT09IHN0YXJ0KSB7XG4gICAgICB0aHJvdyBuZXcgUGFyc2VFcnJvcihcIkV4cGVjdGVkIGEgbmFtZVwiLCB0aGlzLnBvcyArIDEpO1xuICAgIH1cbiAgICByZXR1cm4gdGhpcy5pbnB1dC5zdWJzdHJpbmcoc3RhcnQsIHRoaXMucG9zKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVhZFF1b3RlZE5hbWUoKTogc3RyaW5nIHtcbiAgICB0aGlzLnBvcysrOyAvLyBza2lwIG9wZW5pbmcgcXVvdGVcbiAgICBsZXQgcmVzdWx0ID0gXCJcIjtcbiAgICB3aGlsZSAodGhpcy5wb3MgPCB0aGlzLmlucHV0Lmxlbmd0aCkge1xuICAgICAgY29uc3QgY2ggPSB0aGlzLmlucHV0W3RoaXMucG9zXTtcbiAgICAgIGlmIChjaCA9PT0gXCJcXFxcXCIpIHtcbiAgICAgICAgdGhpcy5wb3MrKztcbiAgICAgICAgaWYgKHRoaXMucG9zIDwgdGhpcy5pbnB1dC5sZW5ndGgpIHtcbiAgICAgICAgICByZXN1bHQgKz0gdGhpcy5pbnB1dFt0aGlzLnBvc107XG4gICAgICAgICAgdGhpcy5wb3MrKztcbiAgICAgICAgfVxuICAgICAgfSBlbHNlIGlmIChjaCA9PT0gJ1wiJykge1xuICAgICAgICB0aGlzLnBvcysrO1xuICAgICAgICByZXR1cm4gcmVzdWx0O1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgcmVzdWx0ICs9IGNoO1xuICAgICAgICB0aGlzLnBvcysrO1xuICAgICAgfVxuICAgIH1cbiAgICB0aHJvdyBuZXcgUGFyc2VFcnJvcihcIlVudGVybWluYXRlZCBxdW90ZWQgbmFtZVwiLCB0aGlzLnBvcyArIDEpO1xuICB9XG5cbiAgYXRFbmQoKTogYm9vbGVhbiB7XG4gICAgdGhpcy5za2lwV2hpdGVzcGFjZSgpO1xuICAgIHJldHVybiB0aGlzLnBvcyA+PSB0aGlzLmlucHV0Lmxlbmd0aDtcbiAgfVxuXG4gIHJlbWFpbmluZygpOiBzdHJpbmcge1xuICAgIHJldHVybiB0aGlzLmlucHV0LnN1YnN0cmluZyh0aGlzLnBvcyk7XG4gIH1cbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHBhcnNlRmlsdGVyKGlucHV0OiBzdHJpbmcpOiBGaWx0ZXJOb2RlIHtcbiAgY29uc3Qgc3RyZWFtID0gbmV3IFRva2VuU3RyZWFtKGlucHV0LnRyaW0oKSk7XG4gIGNvbnN0IG5vZGUgPSBwYXJzZU9yKHN0cmVhbSk7XG4gIGlmICghc3RyZWFtLmF0RW5kKCkpIHtcbiAgICB0aHJvdyBuZXcgUGFyc2VFcnJvcihgVW5leHBlY3RlZCB0ZXh0IGF0IHBvc2l0aW9uICR7c3RyZWFtLnBvcyArIDF9YCwgc3RyZWFtLnBvcyArIDEpO1xuICB9XG4gIHJldHVybiBub2RlO1xufVxuXG5mdW5jdGlvbiBwYXJzZU9yKHM6IFRva2VuU3RyZWFtKTogRmlsdGVyTm9kZSB7XG4gIGxldCBsZWZ0ID0gcGFyc2VBbmQocyk7XG4gIHdoaWxlIChzLm1hdGNoKFwifFwiKSkge1xuICAgIGNvbnN0IHJpZ2h0ID0gcGFyc2VBbmQocyk7XG4gICAgbGVmdCA9IHsgdHlwZTogXCJvclwiLCBsZWZ0LCByaWdodCB9O1xuICB9XG4gIHJldHVybiBsZWZ0O1xufVxuXG5mdW5jdGlvbiBwYXJzZUFuZChzOiBUb2tlblN0cmVhbSk6IEZpbHRlck5vZGUge1xuICBsZXQgbGVmdCA9IHBhcnNlVW5hcnkocyk7XG4gIHdoaWxlIChzLm1hdGNoKFwiJlwiKSkge1xuICAgIGNvbnN0IHJpZ2h0ID0gcGFyc2VVbmFyeShzKTtcbiAgICBsZWZ0ID0geyB0eXBlOiBcImFuZFwiLCBsZWZ0LCByaWdodCB9O1xuICB9XG4gIHJldHVybiBsZWZ0O1xufVxuXG5mdW5jdGlvbiBwYXJzZVVuYXJ5KHM6IFRva2VuU3RyZWFtKTogRmlsdGVyTm9kZSB7XG4gIGlmIChzLm1hdGNoKFwiIVwiKSkge1xuICAgIGNvbnN0IGNoaWxkID0gcGFyc2VVbmFyeShzKTtcbiAgICByZXR1cm4geyB0eXBlOiBcIm5vdFwiLCBjaGlsZCB9O1xuICB9XG4gIGlmIChzLm1hdGNoKFwiKFwiKSkge1xuICAgIGNvbnN0IG5vZGUgPSBwYXJzZU9yKHMpO1xuICAgIGlmICghcy5tYXRjaChcIilcIikpIHtcbiAgICAgIHRocm93IG5ldyBQYXJzZUVycm9yKFwiRXhwZWN0ZWQgY2xvc2luZyBwYXJlbnRoZXNpc1wiLCBzLnBvcyArIDEpO1xuICAgIH1cbiAgICByZXR1cm4gbm9kZTtcbiAgfVxuICByZXR1cm4gcGFyc2VBdG9tKHMpO1xufVxuXG5mdW5jdGlvbiBwYXJzZUF0b20oczogVG9rZW5TdHJlYW0pOiBGaWx0ZXJOb2RlIHtcbiAgcy5za2lwV2hpdGVzcGFjZSgpO1xuXG4gIC8vIFR3by13b3JkIGtleXdvcmRzOiBcIm5vIGRhdGVcIiwgXCJubyB0aW1lXCIsIGV0Yy5cbiAgZm9yIChjb25zdCBrdyBvZiBLRVlXT1JEUykge1xuICAgIGlmIChrdy5pbmNsdWRlcyhcIiBcIikgJiYgcy5tYXRjaFdvcmQoa3cpKSB7XG4gICAgICBpZiAoa3cuc3RhcnRzV2l0aChcIm5vIFwiKSkge1xuICAgICAgICByZXR1cm4geyB0eXBlOiBcIm5vRmllbGRcIiwgZmllbGQ6IGt3LnN1YnN0cmluZygzKSB9O1xuICAgICAgfVxuICAgICAgcmV0dXJuIHsgdHlwZTogXCJrZXl3b3JkXCIsIG5hbWU6IGt3IH07XG4gICAgfVxuICB9XG5cbiAgLy8gU2luZ2xlLXdvcmQga2V5d29yZHNcbiAgZm9yIChjb25zdCBrdyBvZiBLRVlXT1JEUykge1xuICAgIGlmICgha3cuaW5jbHVkZXMoXCIgXCIpICYmIHMubWF0Y2hXb3JkKGt3KSkge1xuICAgICAgcmV0dXJuIHsgdHlwZTogXCJrZXl3b3JkXCIsIG5hbWU6IGt3IH07XG4gICAgfVxuICB9XG5cbiAgLy8gc2VhcmNoOiAvIG5vdGVzOlxuICBpZiAocy5tYXRjaFdvcmQoXCJzZWFyY2g6XCIpKSB7XG4gICAgY29uc3QgdGV4dCA9IHMucmVhZE5hbWUoKTtcbiAgICByZXR1cm4geyB0eXBlOiBcInNlYXJjaFwiLCBmaWVsZDogXCJib3RoXCIsIHRleHQgfTtcbiAgfVxuICBpZiAocy5tYXRjaFdvcmQoXCJub3RlczpcIikpIHtcbiAgICBjb25zdCB0ZXh0ID0gcy5yZWFkTmFtZSgpO1xuICAgIHJldHVybiB7IHR5cGU6IFwic2VhcmNoXCIsIGZpZWxkOiBcIm5vdGVzXCIsIHRleHQgfTtcbiAgfVxuXG4gIC8vIGVuZXJneTpcbiAgaWYgKHMubWF0Y2hXb3JkKFwiZW5lcmd5OlwiKSkge1xuICAgIGNvbnN0IHZhbCA9IHMucmVhZE5hbWUoKS50b0xvd2VyQ2FzZSgpO1xuICAgIGlmICh2YWwgPT09IFwiZGVlcFwiIHx8IHZhbCA9PT0gXCJtZWRpdW1cIiB8fCB2YWwgPT09IFwibG93XCIpIHtcbiAgICAgIHJldHVybiB7IHR5cGU6IFwiZW5lcmd5XCIsIHZhbHVlOiB2YWwgfTtcbiAgICB9XG4gICAgdGhyb3cgbmV3IFBhcnNlRXJyb3IoYEludmFsaWQgZW5lcmd5IHZhbHVlOiAke3ZhbH1gLCBzLnBvcyArIDEpO1xuICB9XG5cbiAgLy8gc2VjdGlvbjpcbiAgaWYgKHMubWF0Y2hXb3JkKFwic2VjdGlvbjpcIikpIHtcbiAgICBjb25zdCBuYW1lID0gcy5yZWFkTmFtZSgpO1xuICAgIHJldHVybiB7IHR5cGU6IFwic2VjdGlvblwiLCBuYW1lIH07XG4gIH1cblxuICAvLyBEYXRlIGZpZWxkIGNvbXBhcmlzb25zOiBkdWUsIGNyZWF0ZWQsIGRlYWRsaW5lLCBzdGFydCwgY29tcGxldGVkXG4gIGZvciAoY29uc3QgZmllbGQgb2YgQ09NUEFSRV9GSUVMRFMpIHtcbiAgICBjb25zdCBzYXZlZFBvcyA9IHMucG9zO1xuICAgIGlmIChzLm1hdGNoV29yZChmaWVsZCkpIHtcbiAgICAgIHMuc2tpcFdoaXRlc3BhY2UoKTtcbiAgICAgIGNvbnN0IG9wID0gdHJ5UmVhZE9wKHMpO1xuICAgICAgaWYgKG9wKSB7XG4gICAgICAgIGNvbnN0IHZhbHVlID0gcmVhZERhdGVWYWx1ZShzKTtcbiAgICAgICAgcmV0dXJuIHsgdHlwZTogXCJjb21wYXJpc29uXCIsIGZpZWxkLCBvcCwgdmFsdWUgfTtcbiAgICAgIH1cbiAgICAgIC8vIE5vdCBhIGNvbXBhcmlzb24sIHJlc3RvcmUgcG9zaXRpb25cbiAgICAgIHMucG9zID0gc2F2ZWRQb3M7XG4gICAgfVxuICB9XG5cbiAgLy8gIyMgcHJvamVjdCAocmVjdXJzaXZlKVxuICBpZiAocy5tYXRjaChcIiMjXCIpKSB7XG4gICAgY29uc3QgbmFtZSA9IHMucmVhZE5hbWUoKTtcbiAgICByZXR1cm4geyB0eXBlOiBcInByb2plY3RcIiwgbmFtZSwgcmVjdXJzaXZlOiB0cnVlIH07XG4gIH1cblxuICAvLyAjIHByb2plY3RcbiAgaWYgKHMubWF0Y2goXCIjXCIpKSB7XG4gICAgY29uc3QgbmFtZSA9IHMucmVhZE5hbWUoKTtcbiAgICByZXR1cm4geyB0eXBlOiBcInByb2plY3RcIiwgbmFtZSwgcmVjdXJzaXZlOiBmYWxzZSB9O1xuICB9XG5cbiAgLy8gQCBsYWJlbFxuICBpZiAocy5tYXRjaChcIkBcIikpIHtcbiAgICBjb25zdCBuYW1lID0gcy5yZWFkTmFtZSgpO1xuICAgIHJldHVybiB7IHR5cGU6IFwibGFiZWxcIiwgbmFtZSB9O1xuICB9XG5cbiAgLy8gcDEtcDRcbiAgZm9yIChsZXQgaSA9IDE7IGkgPD0gNDsgaSsrKSB7XG4gICAgaWYgKHMubWF0Y2hXb3JkKGBwJHtpfWApKSB7XG4gICAgICByZXR1cm4geyB0eXBlOiBcInByaW9yaXR5XCIsIHZhbHVlOiBpIH07XG4gICAgfVxuICB9XG5cbiAgdGhyb3cgbmV3IFBhcnNlRXJyb3IoYFVua25vd24gdGVybSBhdCBwb3NpdGlvbiAke3MucG9zICsgMX1gLCBzLnBvcyArIDEpO1xufVxuXG5mdW5jdGlvbiB0cnlSZWFkT3AoczogVG9rZW5TdHJlYW0pOiBDb21wYXJlT3AgfCBudWxsIHtcbiAgcy5za2lwV2hpdGVzcGFjZSgpO1xuICBpZiAocy5tYXRjaChcIjw9XCIpKSByZXR1cm4gXCI8PVwiO1xuICBpZiAocy5tYXRjaChcIj49XCIpKSByZXR1cm4gXCI+PVwiO1xuICBpZiAocy5tYXRjaChcIjxcIikpIHJldHVybiBcIjxcIjtcbiAgaWYgKHMubWF0Y2goXCI+XCIpKSByZXR1cm4gXCI+XCI7XG4gIGlmIChzLm1hdGNoKFwiPVwiKSkgcmV0dXJuIFwiPVwiO1xuICBpZiAocy5tYXRjaFdvcmQoXCJiZWZvcmVcIikpIHJldHVybiBcImJlZm9yZVwiO1xuICBpZiAocy5tYXRjaFdvcmQoXCJhZnRlclwiKSkgcmV0dXJuIFwiYWZ0ZXJcIjtcbiAgcmV0dXJuIG51bGw7XG59XG5cbmZ1bmN0aW9uIHJlYWREYXRlVmFsdWUoczogVG9rZW5TdHJlYW0pOiBEYXRlVmFsdWUge1xuICBzLnNraXBXaGl0ZXNwYWNlKCk7XG5cbiAgaWYgKHMubWF0Y2hXb3JkKFwidG9kYXlcIikpIHJldHVybiB7IGtpbmQ6IFwicmVsYXRpdmVcIiwgbmFtZTogXCJ0b2RheVwiIH07XG4gIGlmIChzLm1hdGNoV29yZChcInRvbW9ycm93XCIpKSByZXR1cm4geyBraW5kOiBcInJlbGF0aXZlXCIsIG5hbWU6IFwidG9tb3Jyb3dcIiB9O1xuICBpZiAocy5tYXRjaFdvcmQoXCJ5ZXN0ZXJkYXlcIikpIHJldHVybiB7IGtpbmQ6IFwicmVsYXRpdmVcIiwgbmFtZTogXCJ5ZXN0ZXJkYXlcIiB9O1xuXG4gIC8vIFBlcmlvZHM6IHRoaXMvbGFzdC9uZXh0IHdlZWsvbW9udGgvcXVhcnRlclxuICBmb3IgKGNvbnN0IHByZWZpeCBvZiBbXCJ0aGlzXCIsIFwibGFzdFwiLCBcIm5leHRcIl0pIHtcbiAgICBpZiAocy5tYXRjaFdvcmQocHJlZml4KSkge1xuICAgICAgcy5za2lwV2hpdGVzcGFjZSgpO1xuICAgICAgZm9yIChjb25zdCB1bml0IG9mIFtcIndlZWtcIiwgXCJtb250aFwiLCBcInF1YXJ0ZXJcIl0pIHtcbiAgICAgICAgaWYgKHMubWF0Y2hXb3JkKHVuaXQpKSB7XG4gICAgICAgICAgcmV0dXJuIHsga2luZDogXCJwZXJpb2RcIiwgbmFtZTogYCR7cHJlZml4fSAke3VuaXR9YCB9O1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICB0aHJvdyBuZXcgUGFyc2VFcnJvcihgRXhwZWN0ZWQgd2VlaywgbW9udGgsIG9yIHF1YXJ0ZXIgYWZ0ZXIgXCIke3ByZWZpeH1cImAsIHMucG9zICsgMSk7XG4gICAgfVxuICB9XG5cbiAgLy8gTiBkYXlzIC8gTiBkYXlzIGFnbyAvIE4gd2Vla3MgYWdvIC8gTiBtb250aHMgYWdvXG4gIGNvbnN0IHNhdmVkUG9zID0gcy5wb3M7XG4gIGNvbnN0IG51bVN0ciA9IHJlYWROdW1iZXIocyk7XG4gIGlmIChudW1TdHIgIT09IG51bGwpIHtcbiAgICBzLnNraXBXaGl0ZXNwYWNlKCk7XG4gICAgaWYgKHMubWF0Y2hXb3JkKFwiZGF5c1wiKSkge1xuICAgICAgcy5za2lwV2hpdGVzcGFjZSgpO1xuICAgICAgaWYgKHMubWF0Y2hXb3JkKFwiYWdvXCIpKSB7XG4gICAgICAgIHJldHVybiB7IGtpbmQ6IFwib2Zmc2V0XCIsIGRheXM6IHBhcnNlSW50KG51bVN0ciksIGRpcmVjdGlvbjogXCJwYXN0XCIgfTtcbiAgICAgIH1cbiAgICAgIHJldHVybiB7IGtpbmQ6IFwib2Zmc2V0XCIsIGRheXM6IHBhcnNlSW50KG51bVN0ciksIGRpcmVjdGlvbjogXCJmdXR1cmVcIiB9O1xuICAgIH1cbiAgICAvLyBOb3QgYSByZWNvZ25pemVkIG9mZnNldCwgdHJ5IGFzIGRhdGVcbiAgICBzLnBvcyA9IHNhdmVkUG9zO1xuICB9XG5cbiAgLy8gREQvTU0vWVlZWVxuICBjb25zdCBkbXkgPSBzLnJlbWFpbmluZygpLm1hdGNoKC9eKFxcZHsyfSlcXC8oXFxkezJ9KVxcLyhcXGR7NH0pLyk7XG4gIGlmIChkbXkpIHtcbiAgICBzLnBvcyArPSBkbXlbMF0ubGVuZ3RoO1xuICAgIHJldHVybiB7IGtpbmQ6IFwiYWJzb2x1dGVcIiwgZGF0ZTogYCR7ZG15WzNdfS0ke2RteVsyXX0tJHtkbXlbMV19YCB9O1xuICB9XG5cbiAgLy8gWVlZWS1NTS1ERFxuICBjb25zdCBkYXRlTWF0Y2ggPSBzLnJlbWFpbmluZygpLm1hdGNoKC9eKFxcZHs0fS1cXGR7Mn0tXFxkezJ9KS8pO1xuICBpZiAoZGF0ZU1hdGNoKSB7XG4gICAgcy5wb3MgKz0gZGF0ZU1hdGNoWzFdLmxlbmd0aDtcbiAgICByZXR1cm4geyBraW5kOiBcImFic29sdXRlXCIsIGRhdGU6IGRhdGVNYXRjaFsxXSB9O1xuICB9XG5cbiAgLy8gV2Vla2RheSBuYW1lc1xuICBmb3IgKGNvbnN0IGRheSBvZiBXRUVLREFZUykge1xuICAgIGlmIChzLm1hdGNoV29yZChkYXkpKSB7XG4gICAgICByZXR1cm4geyBraW5kOiBcInJlbGF0aXZlXCIsIG5hbWU6IGRheSB9O1xuICAgIH1cbiAgfVxuXG4gIC8vIFlZWVktV3d3ICh3ZWVrKVxuICBjb25zdCB3ZWVrTWF0Y2ggPSBzLnJlbWFpbmluZygpLm1hdGNoKC9eKFxcZHs0fS1XXFxkezJ9KS9pKTtcbiAgaWYgKHdlZWtNYXRjaCkge1xuICAgIHMucG9zICs9IHdlZWtNYXRjaFsxXS5sZW5ndGg7XG4gICAgcmV0dXJuIHsga2luZDogXCJwZXJpb2RcIiwgbmFtZTogd2Vla01hdGNoWzFdIH07XG4gIH1cblxuICAvLyBZWVlZLU1NIChtb250aClcbiAgY29uc3QgbW9udGhNYXRjaCA9IHMucmVtYWluaW5nKCkubWF0Y2goL14oXFxkezR9LVxcZHsyfSkoPyFcXGQpLyk7XG4gIGlmIChtb250aE1hdGNoKSB7XG4gICAgcy5wb3MgKz0gbW9udGhNYXRjaFsxXS5sZW5ndGg7XG4gICAgcmV0dXJuIHsga2luZDogXCJwZXJpb2RcIiwgbmFtZTogbW9udGhNYXRjaFsxXSB9O1xuICB9XG5cbiAgdGhyb3cgbmV3IFBhcnNlRXJyb3IoYEV4cGVjdGVkIGEgZGF0ZSB2YWx1ZSBhdCBwb3NpdGlvbiAke3MucG9zICsgMX1gLCBzLnBvcyArIDEpO1xufVxuXG5mdW5jdGlvbiByZWFkTnVtYmVyKHM6IFRva2VuU3RyZWFtKTogc3RyaW5nIHwgbnVsbCB7XG4gIHMuc2tpcFdoaXRlc3BhY2UoKTtcbiAgY29uc3QgbWF0Y2ggPSBzLnJlbWFpbmluZygpLm1hdGNoKC9eKFxcZCspLyk7XG4gIGlmIChtYXRjaCkge1xuICAgIHMucG9zICs9IG1hdGNoWzFdLmxlbmd0aDtcbiAgICByZXR1cm4gbWF0Y2hbMV07XG4gIH1cbiAgcmV0dXJuIG51bGw7XG59XG4iLCAiaW1wb3J0IHR5cGUgeyBGaWx0ZXJOb2RlLCBDb21wYXJlT3AsIERhdGVWYWx1ZSB9IGZyb20gXCIuL3BhcnNlclwiO1xuaW1wb3J0IHR5cGUgeyBUYXNrIH0gZnJvbSBcIi4uL3R5cGVzXCI7XG5pbXBvcnQgdHlwZSB7IFN5bmNFbmdpbmUgfSBmcm9tIFwiLi4vc3luY1wiO1xuXG5leHBvcnQgZnVuY3Rpb24gZXZhbHVhdGVGaWx0ZXIoXG4gIGZpbHRlcjogRmlsdGVyTm9kZSxcbiAgdGFza3M6IFRhc2tbXSxcbiAgZW5naW5lOiBTeW5jRW5naW5lLFxuKTogVGFza1tdIHtcbiAgY29uc3QgaW5jbHVkZUNvbXBsZXRlZCA9IGZpbHRlck1lbnRpb25zQ29tcGxldGVkKGZpbHRlcik7XG4gIHJldHVybiB0YXNrcy5maWx0ZXIoKHRhc2spID0+IHtcbiAgICBpZiAodGFzay5kZWxldGVkX2F0KSByZXR1cm4gZmFsc2U7XG4gICAgaWYgKCFpbmNsdWRlQ29tcGxldGVkICYmIHRhc2suY29tcGxldGVkX2F0KSByZXR1cm4gZmFsc2U7XG4gICAgY29uc3QgcHJvaiA9IGVuZ2luZS5wcm9qZWN0cy5nZXQodGFzay5wcm9qZWN0X2lkID8/IFwiXCIpO1xuICAgIGlmIChwcm9qPy5hcmNoaXZlZCkgcmV0dXJuIGZhbHNlO1xuICAgIHJldHVybiBldmFsTm9kZShmaWx0ZXIsIHRhc2ssIGVuZ2luZSk7XG4gIH0pO1xufVxuXG5mdW5jdGlvbiBmaWx0ZXJNZW50aW9uc0NvbXBsZXRlZChub2RlOiBGaWx0ZXJOb2RlKTogYm9vbGVhbiB7XG4gIHN3aXRjaCAobm9kZS50eXBlKSB7XG4gICAgY2FzZSBcImtleXdvcmRcIjpcbiAgICAgIHJldHVybiBub2RlLm5hbWUgPT09IFwiY29tcGxldGVkXCIgfHwgbm9kZS5uYW1lID09PSBcIm9wZW5cIjtcbiAgICBjYXNlIFwiY29tcGFyaXNvblwiOlxuICAgICAgcmV0dXJuIG5vZGUuZmllbGQgPT09IFwiY29tcGxldGVkXCI7XG4gICAgY2FzZSBcImFuZFwiOlxuICAgIGNhc2UgXCJvclwiOlxuICAgICAgcmV0dXJuIGZpbHRlck1lbnRpb25zQ29tcGxldGVkKG5vZGUubGVmdCkgfHwgZmlsdGVyTWVudGlvbnNDb21wbGV0ZWQobm9kZS5yaWdodCk7XG4gICAgY2FzZSBcIm5vdFwiOlxuICAgICAgcmV0dXJuIGZpbHRlck1lbnRpb25zQ29tcGxldGVkKG5vZGUuY2hpbGQpO1xuICAgIGRlZmF1bHQ6XG4gICAgICByZXR1cm4gZmFsc2U7XG4gIH1cbn1cblxuZnVuY3Rpb24gZXZhbE5vZGUobm9kZTogRmlsdGVyTm9kZSwgdGFzazogVGFzaywgZW5naW5lOiBTeW5jRW5naW5lKTogYm9vbGVhbiB7XG4gIHN3aXRjaCAobm9kZS50eXBlKSB7XG4gICAgY2FzZSBcImFuZFwiOlxuICAgICAgcmV0dXJuIGV2YWxOb2RlKG5vZGUubGVmdCwgdGFzaywgZW5naW5lKSAmJiBldmFsTm9kZShub2RlLnJpZ2h0LCB0YXNrLCBlbmdpbmUpO1xuICAgIGNhc2UgXCJvclwiOlxuICAgICAgcmV0dXJuIGV2YWxOb2RlKG5vZGUubGVmdCwgdGFzaywgZW5naW5lKSB8fCBldmFsTm9kZShub2RlLnJpZ2h0LCB0YXNrLCBlbmdpbmUpO1xuICAgIGNhc2UgXCJub3RcIjpcbiAgICAgIHJldHVybiAhZXZhbE5vZGUobm9kZS5jaGlsZCwgdGFzaywgZW5naW5lKTtcblxuICAgIGNhc2UgXCJwcm9qZWN0XCI6IHtcbiAgICAgIGlmICghdGFzay5wcm9qZWN0X2lkKSByZXR1cm4gZmFsc2U7XG4gICAgICBpZiAobm9kZS5yZWN1cnNpdmUpIHtcbiAgICAgICAgY29uc3QgYW5jZXN0b3JzID0gZW5naW5lLmdldFByb2plY3RBbmNlc3RvcnModGFzay5wcm9qZWN0X2lkKTtcbiAgICAgICAgcmV0dXJuIGFuY2VzdG9ycy5zb21lKChpZCkgPT4ge1xuICAgICAgICAgIGNvbnN0IHAgPSBlbmdpbmUucHJvamVjdHMuZ2V0KGlkKTtcbiAgICAgICAgICByZXR1cm4gcCAmJiBtYXRjaFdpbGRjYXJkKG5vZGUubmFtZSwgcC5uYW1lKTtcbiAgICAgICAgfSk7XG4gICAgICB9XG4gICAgICBjb25zdCBwcm9qID0gZW5naW5lLnByb2plY3RzLmdldCh0YXNrLnByb2plY3RfaWQpO1xuICAgICAgcmV0dXJuIHByb2ogPyBtYXRjaFdpbGRjYXJkKG5vZGUubmFtZSwgcHJvai5uYW1lKSA6IGZhbHNlO1xuICAgIH1cblxuICAgIGNhc2UgXCJsYWJlbFwiOiB7XG4gICAgICByZXR1cm4gKHRhc2subGFiZWxzID8/IFtdKS5zb21lKChsaWQpID0+IHtcbiAgICAgICAgY29uc3QgbCA9IGVuZ2luZS5sYWJlbHMuZ2V0KGxpZCk7XG4gICAgICAgIHJldHVybiBsID8gbWF0Y2hXaWxkY2FyZChub2RlLm5hbWUsIGwubmFtZSkgOiBmYWxzZTtcbiAgICAgIH0pO1xuICAgIH1cblxuICAgIGNhc2UgXCJwcmlvcml0eVwiOlxuICAgICAgcmV0dXJuICh0YXNrLnByaW9yaXR5ID8/IDQpID09PSBub2RlLnZhbHVlO1xuXG4gICAgY2FzZSBcImNvbXBhcmlzb25cIjpcbiAgICAgIHJldHVybiBldmFsQ29tcGFyaXNvbihub2RlLmZpZWxkLCBub2RlLm9wLCBub2RlLnZhbHVlLCB0YXNrKTtcblxuICAgIGNhc2UgXCJrZXl3b3JkXCI6XG4gICAgICByZXR1cm4gZXZhbEtleXdvcmQobm9kZS5uYW1lLCB0YXNrKTtcblxuICAgIGNhc2UgXCJub0ZpZWxkXCI6XG4gICAgICByZXR1cm4gZXZhbE5vRmllbGQobm9kZS5maWVsZCwgdGFzayk7XG5cbiAgICBjYXNlIFwic2VhcmNoXCI6XG4gICAgICByZXR1cm4gZXZhbFNlYXJjaChub2RlLmZpZWxkLCBub2RlLnRleHQsIHRhc2spO1xuXG4gICAgY2FzZSBcInNlY3Rpb25cIjoge1xuICAgICAgaWYgKCF0YXNrLnNlY3Rpb25faWQpIHJldHVybiBmYWxzZTtcbiAgICAgIGNvbnN0IHNlYyA9IGVuZ2luZS5zZWN0aW9ucy5nZXQodGFzay5zZWN0aW9uX2lkKTtcbiAgICAgIHJldHVybiBzZWMgPyBtYXRjaFdpbGRjYXJkKG5vZGUubmFtZSwgc2VjLm5hbWUpIDogZmFsc2U7XG4gICAgfVxuXG4gICAgY2FzZSBcImVuZXJneVwiOlxuICAgICAgcmV0dXJuIHRhc2suZW5lcmd5ID09PSBub2RlLnZhbHVlO1xuXG4gICAgZGVmYXVsdDpcbiAgICAgIHJldHVybiBmYWxzZTtcbiAgfVxufVxuXG5mdW5jdGlvbiBtYXRjaFdpbGRjYXJkKHBhdHRlcm46IHN0cmluZywgdmFsdWU6IHN0cmluZyk6IGJvb2xlYW4ge1xuICBpZiAoIXBhdHRlcm4uaW5jbHVkZXMoXCIqXCIpKSB7XG4gICAgcmV0dXJuIHBhdHRlcm4udG9Mb3dlckNhc2UoKSA9PT0gdmFsdWUudG9Mb3dlckNhc2UoKTtcbiAgfVxuICBjb25zdCByZWdleCA9IG5ldyBSZWdFeHAoXG4gICAgXCJeXCIgK1xuICAgICAgcGF0dGVyblxuICAgICAgICAuc3BsaXQoLyhcXFxcXFwqfFxcKikvKVxuICAgICAgICAubWFwKChwYXJ0KSA9PiB7XG4gICAgICAgICAgaWYgKHBhcnQgPT09IFwiKlwiKSByZXR1cm4gXCIuKlwiO1xuICAgICAgICAgIGlmIChwYXJ0ID09PSBcIlxcXFwqXCIpIHJldHVybiBcIlxcXFwqXCI7XG4gICAgICAgICAgcmV0dXJuIGVzY2FwZVJlZ2V4KHBhcnQpO1xuICAgICAgICB9KVxuICAgICAgICAuam9pbihcIlwiKSArXG4gICAgICBcIiRcIixcbiAgICBcImlcIixcbiAgKTtcbiAgcmV0dXJuIHJlZ2V4LnRlc3QodmFsdWUpO1xufVxuXG5mdW5jdGlvbiBlc2NhcGVSZWdleChzOiBzdHJpbmcpOiBzdHJpbmcge1xuICByZXR1cm4gcy5yZXBsYWNlKC9bLiorP14ke30oKXxbXFxdXFxcXF0vZywgXCJcXFxcJCZcIik7XG59XG5cbmZ1bmN0aW9uIGV2YWxDb21wYXJpc29uKGZpZWxkOiBzdHJpbmcsIG9wOiBDb21wYXJlT3AsIHZhbHVlOiBEYXRlVmFsdWUsIHRhc2s6IFRhc2spOiBib29sZWFuIHtcbiAgY29uc3QgdGFza0RhdGUgPSBnZXRUYXNrRGF0ZVN0cihmaWVsZCwgdGFzayk7XG4gIGlmICghdGFza0RhdGUpIHJldHVybiBmYWxzZTtcblxuICBjb25zdCByZXNvbHZlZCA9IHJlc29sdmVEYXRlVmFsdWUodmFsdWUpO1xuICBpZiAoIXJlc29sdmVkKSByZXR1cm4gZmFsc2U7XG5cbiAgaWYgKHJlc29sdmVkLnR5cGUgPT09IFwicmFuZ2VcIikge1xuICAgIHJldHVybiBldmFsUmFuZ2VDb21wYXJpc29uKG9wLCB0YXNrRGF0ZSwgcmVzb2x2ZWQuc3RhcnQsIHJlc29sdmVkLmVuZCk7XG4gIH1cblxuICBjb25zdCBjbXAgPSBjb21wYXJlRGF0ZXModGFza0RhdGUsIHJlc29sdmVkLmRhdGUpO1xuXG4gIHN3aXRjaCAob3ApIHtcbiAgICBjYXNlIFwiPFwiOlxuICAgIGNhc2UgXCJiZWZvcmVcIjpcbiAgICAgIHJldHVybiBjbXAgPCAwO1xuICAgIGNhc2UgXCI8PVwiOlxuICAgICAgcmV0dXJuIGNtcCA8PSAwO1xuICAgIGNhc2UgXCI9XCI6XG4gICAgICByZXR1cm4gY21wID09PSAwO1xuICAgIGNhc2UgXCI+PVwiOlxuICAgICAgcmV0dXJuIGNtcCA+PSAwO1xuICAgIGNhc2UgXCI+XCI6XG4gICAgY2FzZSBcImFmdGVyXCI6XG4gICAgICByZXR1cm4gY21wID4gMDtcbiAgfVxufVxuXG5mdW5jdGlvbiBldmFsUmFuZ2VDb21wYXJpc29uKFxuICBvcDogQ29tcGFyZU9wLFxuICB0YXNrRGF0ZTogc3RyaW5nLFxuICBzdGFydDogc3RyaW5nLFxuICBlbmQ6IHN0cmluZyxcbik6IGJvb2xlYW4ge1xuICBzd2l0Y2ggKG9wKSB7XG4gICAgY2FzZSBcIj1cIjpcbiAgICAgIHJldHVybiBjb21wYXJlRGF0ZXModGFza0RhdGUsIHN0YXJ0KSA+PSAwICYmIGNvbXBhcmVEYXRlcyh0YXNrRGF0ZSwgZW5kKSA8PSAwO1xuICAgIGNhc2UgXCI8XCI6XG4gICAgY2FzZSBcImJlZm9yZVwiOlxuICAgICAgcmV0dXJuIGNvbXBhcmVEYXRlcyh0YXNrRGF0ZSwgc3RhcnQpIDwgMDtcbiAgICBjYXNlIFwiPD1cIjpcbiAgICAgIHJldHVybiBjb21wYXJlRGF0ZXModGFza0RhdGUsIGVuZCkgPD0gMDtcbiAgICBjYXNlIFwiPlwiOlxuICAgIGNhc2UgXCJhZnRlclwiOlxuICAgICAgcmV0dXJuIGNvbXBhcmVEYXRlcyh0YXNrRGF0ZSwgZW5kKSA+IDA7XG4gICAgY2FzZSBcIj49XCI6XG4gICAgICByZXR1cm4gY29tcGFyZURhdGVzKHRhc2tEYXRlLCBzdGFydCkgPj0gMDtcbiAgfVxufVxuXG5mdW5jdGlvbiBnZXRUYXNrRGF0ZVN0cihmaWVsZDogc3RyaW5nLCB0YXNrOiBUYXNrKTogc3RyaW5nIHwgbnVsbCB7XG4gIHN3aXRjaCAoZmllbGQpIHtcbiAgICBjYXNlIFwiZHVlXCI6XG4gICAgICByZXR1cm4gdGFzay5kdWU/LmRhdGUgPz8gbnVsbDtcbiAgICBjYXNlIFwiZGVhZGxpbmVcIjpcbiAgICAgIHJldHVybiB0YXNrLmRlYWRsaW5lID8/IG51bGw7XG4gICAgY2FzZSBcInN0YXJ0XCI6XG4gICAgICByZXR1cm4gdGFzay5zdGFydCA9PT0gXCJzb21lZGF5XCIgPyBudWxsIDogKHRhc2suc3RhcnQgPz8gbnVsbCk7XG4gICAgY2FzZSBcImNyZWF0ZWRcIjpcbiAgICAgIHJldHVybiBtc1RvRGF0ZSh0YXNrLmNyZWF0ZWRfYXQpO1xuICAgIGNhc2UgXCJjb21wbGV0ZWRcIjpcbiAgICAgIHJldHVybiB0YXNrLmNvbXBsZXRlZF9hdCA/IG1zVG9EYXRlKHRhc2suY29tcGxldGVkX2F0KSA6IG51bGw7XG4gIH1cbiAgcmV0dXJuIG51bGw7XG59XG5cbmZ1bmN0aW9uIG1zVG9EYXRlKG1zOiBudW1iZXIpOiBzdHJpbmcge1xuICBjb25zdCBkID0gbmV3IERhdGUobXMpO1xuICByZXR1cm4gYCR7ZC5nZXRGdWxsWWVhcigpfS0ke1N0cmluZyhkLmdldE1vbnRoKCkgKyAxKS5wYWRTdGFydCgyLCBcIjBcIil9LSR7U3RyaW5nKGQuZ2V0RGF0ZSgpKS5wYWRTdGFydCgyLCBcIjBcIil9YDtcbn1cblxuZnVuY3Rpb24gdG9kYXlTdHIoKTogc3RyaW5nIHtcbiAgcmV0dXJuIG1zVG9EYXRlKERhdGUubm93KCkpO1xufVxuXG5mdW5jdGlvbiBhZGREYXlzKGRhdGVTdHI6IHN0cmluZywgbjogbnVtYmVyKTogc3RyaW5nIHtcbiAgY29uc3QgZCA9IG5ldyBEYXRlKGRhdGVTdHIgKyBcIlQwMDowMDowMFwiKTtcbiAgZC5zZXREYXRlKGQuZ2V0RGF0ZSgpICsgbik7XG4gIHJldHVybiBtc1RvRGF0ZShkLmdldFRpbWUoKSk7XG59XG5cbnR5cGUgUmVzb2x2ZWREYXRlID1cbiAgfCB7IHR5cGU6IFwic2luZ2xlXCI7IGRhdGU6IHN0cmluZyB9XG4gIHwgeyB0eXBlOiBcInJhbmdlXCI7IHN0YXJ0OiBzdHJpbmc7IGVuZDogc3RyaW5nIH07XG5cbmZ1bmN0aW9uIHJlc29sdmVEYXRlVmFsdWUodmFsdWU6IERhdGVWYWx1ZSk6IFJlc29sdmVkRGF0ZSB8IG51bGwge1xuICBzd2l0Y2ggKHZhbHVlLmtpbmQpIHtcbiAgICBjYXNlIFwicmVsYXRpdmVcIjoge1xuICAgICAgY29uc3QgdG9kYXkgPSB0b2RheVN0cigpO1xuICAgICAgaWYgKHZhbHVlLm5hbWUgPT09IFwidG9kYXlcIikgcmV0dXJuIHsgdHlwZTogXCJzaW5nbGVcIiwgZGF0ZTogdG9kYXkgfTtcbiAgICAgIGlmICh2YWx1ZS5uYW1lID09PSBcInRvbW9ycm93XCIpIHJldHVybiB7IHR5cGU6IFwic2luZ2xlXCIsIGRhdGU6IGFkZERheXModG9kYXksIDEpIH07XG4gICAgICBpZiAodmFsdWUubmFtZSA9PT0gXCJ5ZXN0ZXJkYXlcIikgcmV0dXJuIHsgdHlwZTogXCJzaW5nbGVcIiwgZGF0ZTogYWRkRGF5cyh0b2RheSwgLTEpIH07XG4gICAgICAvLyBXZWVrZGF5OiBuZXh0IG9jY3VycmVuY2UgaW5jbHVkaW5nIHRvZGF5XG4gICAgICBjb25zdCBkYXlJbmRleCA9IHdlZWtkYXlJbmRleCh2YWx1ZS5uYW1lKTtcbiAgICAgIGlmIChkYXlJbmRleCA+PSAwKSB7XG4gICAgICAgIGNvbnN0IG5vdyA9IG5ldyBEYXRlKCk7XG4gICAgICAgIGNvbnN0IGN1cnJlbnREYXkgPSBub3cuZ2V0RGF5KCk7XG4gICAgICAgIGNvbnN0IG5vcm1hbGl6ZWRDdXJyZW50ID0gY3VycmVudERheSA9PT0gMCA/IDcgOiBjdXJyZW50RGF5O1xuICAgICAgICBjb25zdCBub3JtYWxpemVkVGFyZ2V0ID0gZGF5SW5kZXggPT09IDAgPyA3IDogZGF5SW5kZXg7XG4gICAgICAgIGxldCBkaWZmID0gbm9ybWFsaXplZFRhcmdldCAtIG5vcm1hbGl6ZWRDdXJyZW50O1xuICAgICAgICBpZiAoZGlmZiA8IDApIGRpZmYgKz0gNztcbiAgICAgICAgcmV0dXJuIHsgdHlwZTogXCJzaW5nbGVcIiwgZGF0ZTogYWRkRGF5cyh0b2RheSwgZGlmZikgfTtcbiAgICAgIH1cbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cblxuICAgIGNhc2UgXCJhYnNvbHV0ZVwiOlxuICAgICAgcmV0dXJuIHsgdHlwZTogXCJzaW5nbGVcIiwgZGF0ZTogdmFsdWUuZGF0ZSB9O1xuXG4gICAgY2FzZSBcIm9mZnNldFwiOiB7XG4gICAgICBjb25zdCB0b2RheSA9IHRvZGF5U3RyKCk7XG4gICAgICBjb25zdCBkYXlzID0gdmFsdWUuZGlyZWN0aW9uID09PSBcInBhc3RcIiA/IC12YWx1ZS5kYXlzIDogdmFsdWUuZGF5cztcbiAgICAgIHJldHVybiB7IHR5cGU6IFwic2luZ2xlXCIsIGRhdGU6IGFkZERheXModG9kYXksIGRheXMpIH07XG4gICAgfVxuXG4gICAgY2FzZSBcInBlcmlvZFwiOlxuICAgICAgcmV0dXJuIHJlc29sdmVQZXJpb2QodmFsdWUubmFtZSk7XG4gIH1cbn1cblxuZnVuY3Rpb24gcmVzb2x2ZVBlcmlvZChuYW1lOiBzdHJpbmcpOiBSZXNvbHZlZERhdGUgfCBudWxsIHtcbiAgY29uc3Qgbm93ID0gbmV3IERhdGUoKTtcbiAgY29uc3QgbG93ZXIgPSBuYW1lLnRvTG93ZXJDYXNlKCk7XG5cbiAgaWYgKGxvd2VyLnN0YXJ0c1dpdGgoXCJ0aGlzIFwiKSB8fCBsb3dlci5zdGFydHNXaXRoKFwibGFzdCBcIikgfHwgbG93ZXIuc3RhcnRzV2l0aChcIm5leHQgXCIpKSB7XG4gICAgY29uc3QgW3ByZWZpeCwgdW5pdF0gPSBsb3dlci5zcGxpdChcIiBcIik7XG4gICAgY29uc3Qgb2Zmc2V0ID0gcHJlZml4ID09PSBcImxhc3RcIiA/IC0xIDogcHJlZml4ID09PSBcIm5leHRcIiA/IDEgOiAwO1xuXG4gICAgaWYgKHVuaXQgPT09IFwid2Vla1wiKSB7XG4gICAgICBjb25zdCBkYXkgPSBub3cuZ2V0RGF5KCk7XG4gICAgICBjb25zdCBtb25kYXkgPSBuZXcgRGF0ZShub3cpO1xuICAgICAgbW9uZGF5LnNldERhdGUobm93LmdldERhdGUoKSAtICgoZGF5ICsgNikgJSA3KSArIG9mZnNldCAqIDcpO1xuICAgICAgY29uc3Qgc3VuZGF5ID0gbmV3IERhdGUobW9uZGF5KTtcbiAgICAgIHN1bmRheS5zZXREYXRlKG1vbmRheS5nZXREYXRlKCkgKyA2KTtcbiAgICAgIHJldHVybiB7IHR5cGU6IFwicmFuZ2VcIiwgc3RhcnQ6IG1zVG9EYXRlKG1vbmRheS5nZXRUaW1lKCkpLCBlbmQ6IG1zVG9EYXRlKHN1bmRheS5nZXRUaW1lKCkpIH07XG4gICAgfVxuXG4gICAgaWYgKHVuaXQgPT09IFwibW9udGhcIikge1xuICAgICAgY29uc3QgeWVhciA9IG5vdy5nZXRGdWxsWWVhcigpO1xuICAgICAgY29uc3QgbW9udGggPSBub3cuZ2V0TW9udGgoKSArIG9mZnNldDtcbiAgICAgIGNvbnN0IHN0YXJ0ID0gbmV3IERhdGUoeWVhciwgbW9udGgsIDEpO1xuICAgICAgY29uc3QgZW5kID0gbmV3IERhdGUoeWVhciwgbW9udGggKyAxLCAwKTtcbiAgICAgIHJldHVybiB7IHR5cGU6IFwicmFuZ2VcIiwgc3RhcnQ6IG1zVG9EYXRlKHN0YXJ0LmdldFRpbWUoKSksIGVuZDogbXNUb0RhdGUoZW5kLmdldFRpbWUoKSkgfTtcbiAgICB9XG5cbiAgICBpZiAodW5pdCA9PT0gXCJxdWFydGVyXCIpIHtcbiAgICAgIGNvbnN0IGN1cnJlbnRRdWFydGVyID0gTWF0aC5mbG9vcihub3cuZ2V0TW9udGgoKSAvIDMpO1xuICAgICAgY29uc3QgdGFyZ2V0UXVhcnRlciA9IGN1cnJlbnRRdWFydGVyICsgb2Zmc2V0O1xuICAgICAgY29uc3QgeWVhciA9IG5vdy5nZXRGdWxsWWVhcigpO1xuICAgICAgY29uc3Qgc3RhcnRNb250aCA9IHRhcmdldFF1YXJ0ZXIgKiAzO1xuICAgICAgY29uc3Qgc3RhcnQgPSBuZXcgRGF0ZSh5ZWFyLCBzdGFydE1vbnRoLCAxKTtcbiAgICAgIGNvbnN0IGVuZCA9IG5ldyBEYXRlKHllYXIsIHN0YXJ0TW9udGggKyAzLCAwKTtcbiAgICAgIHJldHVybiB7IHR5cGU6IFwicmFuZ2VcIiwgc3RhcnQ6IG1zVG9EYXRlKHN0YXJ0LmdldFRpbWUoKSksIGVuZDogbXNUb0RhdGUoZW5kLmdldFRpbWUoKSkgfTtcbiAgICB9XG4gIH1cblxuICByZXR1cm4gbnVsbDtcbn1cblxuZnVuY3Rpb24gd2Vla2RheUluZGV4KG5hbWU6IHN0cmluZyk6IG51bWJlciB7XG4gIGNvbnN0IGRheXM6IFJlY29yZDxzdHJpbmcsIG51bWJlcj4gPSB7XG4gICAgc3VuZGF5OiAwLCBtb25kYXk6IDEsIHR1ZXNkYXk6IDIsIHdlZG5lc2RheTogMyxcbiAgICB0aHVyc2RheTogNCwgZnJpZGF5OiA1LCBzYXR1cmRheTogNixcbiAgfTtcbiAgcmV0dXJuIGRheXNbbmFtZS50b0xvd2VyQ2FzZSgpXSA/PyAtMTtcbn1cblxuZnVuY3Rpb24gY29tcGFyZURhdGVzKGE6IHN0cmluZywgYjogc3RyaW5nKTogbnVtYmVyIHtcbiAgaWYgKGEgPCBiKSByZXR1cm4gLTE7XG4gIGlmIChhID4gYikgcmV0dXJuIDE7XG4gIHJldHVybiAwO1xufVxuXG5mdW5jdGlvbiBldmFsS2V5d29yZChuYW1lOiBzdHJpbmcsIHRhc2s6IFRhc2spOiBib29sZWFuIHtcbiAgY29uc3QgdG9kYXkgPSB0b2RheVN0cigpO1xuXG4gIHN3aXRjaCAobmFtZSkge1xuICAgIGNhc2UgXCJvdmVyZHVlXCI6XG4gICAgICByZXR1cm4gISF0YXNrLmR1ZT8uZGF0ZSAmJiB0YXNrLmR1ZS5kYXRlIDwgdG9kYXkgJiYgIXRhc2suY29tcGxldGVkX2F0O1xuICAgIGNhc2UgXCJ0b2RheVwiOlxuICAgICAgcmV0dXJuIHRhc2suZHVlPy5kYXRlID09PSB0b2RheTtcbiAgICBjYXNlIFwidG9tb3Jyb3dcIjpcbiAgICAgIHJldHVybiB0YXNrLmR1ZT8uZGF0ZSA9PT0gYWRkRGF5cyh0b2RheSwgMSk7XG4gICAgY2FzZSBcInNvbWVkYXlcIjpcbiAgICAgIHJldHVybiB0YXNrLnN0YXJ0ID09PSBcInNvbWVkYXlcIjtcbiAgICBjYXNlIFwiZGVmZXJyZWRcIjpcbiAgICAgIHJldHVybiB0YXNrLnN0YXJ0ICE9IG51bGwgJiYgdGFzay5zdGFydCAhPT0gXCJzb21lZGF5XCIgJiYgdGFzay5zdGFydCA+IHRvZGF5O1xuICAgIGNhc2UgXCJldmVuaW5nXCI6XG4gICAgICByZXR1cm4gdGFzay5ldmVuaW5nID09PSB0cnVlO1xuICAgIGNhc2UgXCJtb3JuaW5nXCI6XG4gICAgICByZXR1cm4gdGFzay5kYXlfcGFydCA9PT0gXCJtb3JuaW5nXCI7XG4gICAgY2FzZSBcImFmdGVybm9vblwiOlxuICAgICAgcmV0dXJuIHRhc2suZGF5X3BhcnQgPT09IFwiYWZ0ZXJub29uXCI7XG4gICAgY2FzZSBcImJsb2NrZWRcIjpcbiAgICAgIHJldHVybiAodGFzay5ibG9ja2VkX2J5Py5sZW5ndGggPz8gMCkgPiAwO1xuICAgIGNhc2UgXCJ1bmJsb2NrZWRcIjpcbiAgICBjYXNlIFwiYXZhaWxhYmxlXCI6XG4gICAgICByZXR1cm4gKHRhc2suYmxvY2tlZF9ieT8ubGVuZ3RoID8/IDApID09PSAwO1xuICAgIGNhc2UgXCJoYWJpdFwiOlxuICAgICAgcmV0dXJuIHRhc2suaGFiaXQgPT09IHRydWU7XG4gICAgY2FzZSBcInJlY3VycmluZ1wiOlxuICAgICAgcmV0dXJuIHRhc2sucmVjdXJyZW5jZSAhPT0gbnVsbCAmJiB0YXNrLnJlY3VycmVuY2UgIT09IHVuZGVmaW5lZDtcbiAgICBjYXNlIFwic3VidGFza1wiOlxuICAgICAgcmV0dXJuIHRhc2sucGFyZW50X2lkICE9PSBudWxsICYmIHRhc2sucGFyZW50X2lkICE9PSB1bmRlZmluZWQ7XG4gICAgY2FzZSBcImNvbXBsZXRlZFwiOlxuICAgICAgcmV0dXJuIHRhc2suY29tcGxldGVkX2F0ICE9PSBudWxsO1xuICAgIGNhc2UgXCJvcGVuXCI6XG4gICAgICByZXR1cm4gdGFzay5jb21wbGV0ZWRfYXQgPT09IG51bGw7XG4gIH1cbiAgcmV0dXJuIGZhbHNlO1xufVxuXG5mdW5jdGlvbiBldmFsTm9GaWVsZChmaWVsZDogc3RyaW5nLCB0YXNrOiBUYXNrKTogYm9vbGVhbiB7XG4gIHN3aXRjaCAoZmllbGQpIHtcbiAgICBjYXNlIFwiZGF0ZVwiOlxuICAgICAgcmV0dXJuIHRhc2suZHVlID09PSBudWxsO1xuICAgIGNhc2UgXCJ0aW1lXCI6XG4gICAgICByZXR1cm4gdGFzay5kdWUgPT09IG51bGwgfHwgIXRhc2suZHVlLnRpbWU7XG4gICAgY2FzZSBcImRlYWRsaW5lXCI6XG4gICAgICByZXR1cm4gIXRhc2suZGVhZGxpbmU7XG4gICAgY2FzZSBcInN0YXJ0XCI6XG4gICAgICByZXR1cm4gdGFzay5zdGFydCA9PT0gbnVsbCB8fCB0YXNrLnN0YXJ0ID09PSB1bmRlZmluZWQ7XG4gICAgY2FzZSBcInByb2plY3RcIjpcbiAgICAgIHJldHVybiB0YXNrLnByb2plY3RfaWQgPT09IG51bGw7XG4gICAgY2FzZSBcImxhYmVsc1wiOlxuICAgICAgcmV0dXJuICF0YXNrLmxhYmVscyB8fCB0YXNrLmxhYmVscy5sZW5ndGggPT09IDA7XG4gIH1cbiAgcmV0dXJuIGZhbHNlO1xufVxuXG5mdW5jdGlvbiBldmFsU2VhcmNoKGZpZWxkOiBcInRpdGxlXCIgfCBcIm5vdGVzXCIgfCBcImJvdGhcIiwgdGV4dDogc3RyaW5nLCB0YXNrOiBUYXNrKTogYm9vbGVhbiB7XG4gIGNvbnN0IGxvd2VyID0gdGV4dC50b0xvd2VyQ2FzZSgpO1xuICBpZiAoZmllbGQgPT09IFwidGl0bGVcIiB8fCBmaWVsZCA9PT0gXCJib3RoXCIpIHtcbiAgICBpZiAodGFzay50aXRsZS50b0xvd2VyQ2FzZSgpLmluY2x1ZGVzKGxvd2VyKSkgcmV0dXJuIHRydWU7XG4gIH1cbiAgaWYgKGZpZWxkID09PSBcIm5vdGVzXCIgfHwgZmllbGQgPT09IFwiYm90aFwiKSB7XG4gICAgaWYgKHRhc2suZGVzY3JpcHRpb24/LnRvTG93ZXJDYXNlKCkuaW5jbHVkZXMobG93ZXIpKSByZXR1cm4gdHJ1ZTtcbiAgfVxuICByZXR1cm4gZmFsc2U7XG59XG4iLCAiaW1wb3J0IHR5cGUgeyBGaWx0ZXJOb2RlLCBEYXRlVmFsdWUgfSBmcm9tIFwiLi9wYXJzZXJcIjtcbmltcG9ydCB0eXBlIHsgRHVlRGF0ZSB9IGZyb20gXCIuLi90eXBlc1wiO1xuaW1wb3J0IHR5cGUgeyBTeW5jRW5naW5lIH0gZnJvbSBcIi4uL3N5bmNcIjtcblxuZXhwb3J0IGludGVyZmFjZSBGaWx0ZXJEZWZhdWx0cyB7XG4gIHByb2plY3RJZDogc3RyaW5nIHwgbnVsbDtcbiAgZHVlOiBEdWVEYXRlIHwgbnVsbDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGV4dHJhY3REZWZhdWx0cyhub2RlOiBGaWx0ZXJOb2RlLCBlbmdpbmU6IFN5bmNFbmdpbmUpOiBGaWx0ZXJEZWZhdWx0cyB7XG4gIGNvbnN0IHJlc3VsdDogRmlsdGVyRGVmYXVsdHMgPSB7IHByb2plY3RJZDogbnVsbCwgZHVlOiBudWxsIH07XG4gIHdhbGsobm9kZSwgcmVzdWx0LCBlbmdpbmUpO1xuICByZXR1cm4gcmVzdWx0O1xufVxuXG5mdW5jdGlvbiB3YWxrKG5vZGU6IEZpbHRlck5vZGUsIG91dDogRmlsdGVyRGVmYXVsdHMsIGVuZ2luZTogU3luY0VuZ2luZSk6IHZvaWQge1xuICBzd2l0Y2ggKG5vZGUudHlwZSkge1xuICAgIGNhc2UgXCJwcm9qZWN0XCI6XG4gICAgICBpZiAoIW91dC5wcm9qZWN0SWQpIHtcbiAgICAgICAgY29uc3QgcHJvaiA9IGVuZ2luZS5maW5kUHJvamVjdEJ5TmFtZShub2RlLm5hbWUpO1xuICAgICAgICBpZiAocHJvaikgb3V0LnByb2plY3RJZCA9IHByb2ouaWQ7XG4gICAgICB9XG4gICAgICBicmVhaztcbiAgICBjYXNlIFwiY29tcGFyaXNvblwiOlxuICAgICAgaWYgKG5vZGUuZmllbGQgPT09IFwiZHVlXCIgJiYgbm9kZS5vcCA9PT0gXCI9XCIgJiYgIW91dC5kdWUpIHtcbiAgICAgICAgY29uc3QgcmVzb2x2ZWQgPSByZXNvbHZlRGF0ZVZhbHVlVG9EdWUobm9kZS52YWx1ZSk7XG4gICAgICAgIGlmIChyZXNvbHZlZCkgb3V0LmR1ZSA9IHJlc29sdmVkO1xuICAgICAgfVxuICAgICAgYnJlYWs7XG4gICAgY2FzZSBcImtleXdvcmRcIjpcbiAgICAgIGlmIChub2RlLm5hbWUgPT09IFwidG9kYXlcIiAmJiAhb3V0LmR1ZSkge1xuICAgICAgICBvdXQuZHVlID0geyBkYXRlOiB0b2RheVN0cigpIH07XG4gICAgICB9IGVsc2UgaWYgKG5vZGUubmFtZSA9PT0gXCJ0b21vcnJvd1wiICYmICFvdXQuZHVlKSB7XG4gICAgICAgIG91dC5kdWUgPSB7IGRhdGU6IGFkZERheXModG9kYXlTdHIoKSwgMSkgfTtcbiAgICAgIH1cbiAgICAgIGJyZWFrO1xuICAgIGNhc2UgXCJhbmRcIjpcbiAgICBjYXNlIFwib3JcIjpcbiAgICAgIHdhbGsobm9kZS5sZWZ0LCBvdXQsIGVuZ2luZSk7XG4gICAgICB3YWxrKG5vZGUucmlnaHQsIG91dCwgZW5naW5lKTtcbiAgICAgIGJyZWFrO1xuICAgIGRlZmF1bHQ6XG4gICAgICBicmVhaztcbiAgfVxufVxuXG5mdW5jdGlvbiByZXNvbHZlRGF0ZVZhbHVlVG9EdWUodmFsdWU6IERhdGVWYWx1ZSk6IER1ZURhdGUgfCBudWxsIHtcbiAgc3dpdGNoICh2YWx1ZS5raW5kKSB7XG4gICAgY2FzZSBcInJlbGF0aXZlXCI6IHtcbiAgICAgIGNvbnN0IHRvZGF5ID0gdG9kYXlTdHIoKTtcbiAgICAgIGlmICh2YWx1ZS5uYW1lID09PSBcInRvZGF5XCIpIHJldHVybiB7IGRhdGU6IHRvZGF5IH07XG4gICAgICBpZiAodmFsdWUubmFtZSA9PT0gXCJ0b21vcnJvd1wiKSByZXR1cm4geyBkYXRlOiBhZGREYXlzKHRvZGF5LCAxKSB9O1xuICAgICAgaWYgKHZhbHVlLm5hbWUgPT09IFwieWVzdGVyZGF5XCIpIHJldHVybiB7IGRhdGU6IGFkZERheXModG9kYXksIC0xKSB9O1xuICAgICAgY29uc3QgZGF5SWR4ID0gd2Vla2RheUluZGV4KHZhbHVlLm5hbWUpO1xuICAgICAgaWYgKGRheUlkeCA+PSAwKSB7XG4gICAgICAgIGNvbnN0IG5vdyA9IG5ldyBEYXRlKCk7XG4gICAgICAgIGNvbnN0IGN1ciA9IG5vdy5nZXREYXkoKSA9PT0gMCA/IDcgOiBub3cuZ2V0RGF5KCk7XG4gICAgICAgIGNvbnN0IHRndCA9IGRheUlkeCA9PT0gMCA/IDcgOiBkYXlJZHg7XG4gICAgICAgIGxldCBkaWZmID0gdGd0IC0gY3VyO1xuICAgICAgICBpZiAoZGlmZiA8IDApIGRpZmYgKz0gNztcbiAgICAgICAgcmV0dXJuIHsgZGF0ZTogYWRkRGF5cyh0b2RheSwgZGlmZikgfTtcbiAgICAgIH1cbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgICBjYXNlIFwiYWJzb2x1dGVcIjpcbiAgICAgIHJldHVybiB7IGRhdGU6IHZhbHVlLmRhdGUgfTtcbiAgICBjYXNlIFwib2Zmc2V0XCI6IHtcbiAgICAgIGNvbnN0IGRheXMgPSB2YWx1ZS5kaXJlY3Rpb24gPT09IFwicGFzdFwiID8gLXZhbHVlLmRheXMgOiB2YWx1ZS5kYXlzO1xuICAgICAgcmV0dXJuIHsgZGF0ZTogYWRkRGF5cyh0b2RheVN0cigpLCBkYXlzKSB9O1xuICAgIH1cbiAgICBkZWZhdWx0OlxuICAgICAgcmV0dXJuIG51bGw7XG4gIH1cbn1cblxuZnVuY3Rpb24gdG9kYXlTdHIoKTogc3RyaW5nIHtcbiAgY29uc3QgZCA9IG5ldyBEYXRlKCk7XG4gIHJldHVybiBgJHtkLmdldEZ1bGxZZWFyKCl9LSR7U3RyaW5nKGQuZ2V0TW9udGgoKSArIDEpLnBhZFN0YXJ0KDIsIFwiMFwiKX0tJHtTdHJpbmcoZC5nZXREYXRlKCkpLnBhZFN0YXJ0KDIsIFwiMFwiKX1gO1xufVxuXG5mdW5jdGlvbiBhZGREYXlzKGRhdGVTdHI6IHN0cmluZywgbjogbnVtYmVyKTogc3RyaW5nIHtcbiAgY29uc3QgZCA9IG5ldyBEYXRlKGRhdGVTdHIgKyBcIlQwMDowMDowMFwiKTtcbiAgZC5zZXREYXRlKGQuZ2V0RGF0ZSgpICsgbik7XG4gIHJldHVybiBgJHtkLmdldEZ1bGxZZWFyKCl9LSR7U3RyaW5nKGQuZ2V0TW9udGgoKSArIDEpLnBhZFN0YXJ0KDIsIFwiMFwiKX0tJHtTdHJpbmcoZC5nZXREYXRlKCkpLnBhZFN0YXJ0KDIsIFwiMFwiKX1gO1xufVxuXG5mdW5jdGlvbiB3ZWVrZGF5SW5kZXgobmFtZTogc3RyaW5nKTogbnVtYmVyIHtcbiAgY29uc3QgZGF5czogUmVjb3JkPHN0cmluZywgbnVtYmVyPiA9IHtcbiAgICBzdW5kYXk6IDAsIG1vbmRheTogMSwgdHVlc2RheTogMiwgd2VkbmVzZGF5OiAzLFxuICAgIHRodXJzZGF5OiA0LCBmcmlkYXk6IDUsIHNhdHVyZGF5OiA2LFxuICB9O1xuICByZXR1cm4gZGF5c1tuYW1lLnRvTG93ZXJDYXNlKCldID8/IC0xO1xufVxuIiwgImltcG9ydCB0eXBlIHsgRHVlRGF0ZSB9IGZyb20gXCIuL3R5cGVzXCI7XG5pbXBvcnQgdHlwZSB7IFN5bmNFbmdpbmUgfSBmcm9tIFwiLi9zeW5jXCI7XG5cbmNvbnN0IERBVEVfS0VZV09SRFM6IFJlY29yZDxzdHJpbmcsICh0b2RheTogRGF0ZSkgPT4gc3RyaW5nPiA9IHtcbiAgXCJhdWpvdXJkJ2h1aVwiOiAoZCkgPT4gZm10KGQpLFxuICBcInRvZGF5XCI6IChkKSA9PiBmbXQoZCksXG4gIFwiZGVtYWluXCI6IChkKSA9PiBmbXQoYWRkRChkLCAxKSksXG4gIFwidG9tb3Jyb3dcIjogKGQpID0+IGZtdChhZGREKGQsIDEpKSxcbiAgXCJhcHJcdTAwRThzLWRlbWFpblwiOiAoZCkgPT4gZm10KGFkZEQoZCwgMikpLFxuICBcImx1bmRpXCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgMSkpLFxuICBcIm1hcmRpXCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgMikpLFxuICBcIm1lcmNyZWRpXCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgMykpLFxuICBcImpldWRpXCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgNCkpLFxuICBcInZlbmRyZWRpXCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgNSkpLFxuICBcInNhbWVkaVwiOiAoZCkgPT4gZm10KG5leHRXZWVrZGF5KGQsIDYpKSxcbiAgXCJkaW1hbmNoZVwiOiAoZCkgPT4gZm10KG5leHRXZWVrZGF5KGQsIDApKSxcbiAgXCJtb25kYXlcIjogKGQpID0+IGZtdChuZXh0V2Vla2RheShkLCAxKSksXG4gIFwidHVlc2RheVwiOiAoZCkgPT4gZm10KG5leHRXZWVrZGF5KGQsIDIpKSxcbiAgXCJ3ZWRuZXNkYXlcIjogKGQpID0+IGZtdChuZXh0V2Vla2RheShkLCAzKSksXG4gIFwidGh1cnNkYXlcIjogKGQpID0+IGZtdChuZXh0V2Vla2RheShkLCA0KSksXG4gIFwiZnJpZGF5XCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgNSkpLFxuICBcInNhdHVyZGF5XCI6IChkKSA9PiBmbXQobmV4dFdlZWtkYXkoZCwgNikpLFxuICBcInN1bmRheVwiOiAoZCkgPT4gZm10KG5leHRXZWVrZGF5KGQsIDApKSxcbn07XG5cbmV4cG9ydCBpbnRlcmZhY2UgUXVpY2tBZGRSZXN1bHQge1xuICB0aXRsZTogc3RyaW5nO1xuICBwcm9qZWN0SWQ6IHN0cmluZyB8IG51bGw7XG4gIGxhYmVsczogc3RyaW5nW107XG4gIHByaW9yaXR5OiBudW1iZXIgfCBudWxsO1xuICBkdWU6IER1ZURhdGUgfCBudWxsO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcGFyc2VRdWlja0FkZChpbnB1dDogc3RyaW5nLCBlbmdpbmU6IFN5bmNFbmdpbmUpOiBRdWlja0FkZFJlc3VsdCB7XG4gIGNvbnN0IHJlc3VsdDogUXVpY2tBZGRSZXN1bHQgPSB7XG4gICAgdGl0bGU6IFwiXCIsXG4gICAgcHJvamVjdElkOiBudWxsLFxuICAgIGxhYmVsczogW10sXG4gICAgcHJpb3JpdHk6IG51bGwsXG4gICAgZHVlOiBudWxsLFxuICB9O1xuXG4gIGNvbnN0IHBhcnRzOiBzdHJpbmdbXSA9IFtdO1xuICBjb25zdCB0b2tlbnMgPSB0b2tlbml6ZShpbnB1dCk7XG4gIGNvbnN0IHRvZGF5ID0gbmV3IERhdGUoKTtcblxuICBmb3IgKGNvbnN0IHRva2VuIG9mIHRva2Vucykge1xuICAgIGlmICh0b2tlbi5zdGFydHNXaXRoKFwiI1wiKSkge1xuICAgICAgY29uc3QgbmFtZSA9IHRva2VuLnNsaWNlKDEpO1xuICAgICAgaWYgKG5hbWUpIHtcbiAgICAgICAgY29uc3QgcHJvaiA9IGVuZ2luZS5maW5kUHJvamVjdEJ5TmFtZShuYW1lKTtcbiAgICAgICAgaWYgKHByb2opIHtcbiAgICAgICAgICByZXN1bHQucHJvamVjdElkID0gcHJvai5pZDtcbiAgICAgICAgICBjb250aW51ZTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh0b2tlbi5zdGFydHNXaXRoKFwiQFwiKSkge1xuICAgICAgY29uc3QgbmFtZSA9IHRva2VuLnNsaWNlKDEpO1xuICAgICAgaWYgKG5hbWUpIHtcbiAgICAgICAgY29uc3QgbGFiZWwgPSBlbmdpbmUuZmluZExhYmVsQnlOYW1lKG5hbWUpO1xuICAgICAgICBpZiAobGFiZWwpIHtcbiAgICAgICAgICByZXN1bHQubGFiZWxzLnB1c2gobGFiZWwuaWQpO1xuICAgICAgICAgIGNvbnRpbnVlO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG5cbiAgICBpZiAoL15wWzEtM10kL2kudGVzdCh0b2tlbikpIHtcbiAgICAgIHJlc3VsdC5wcmlvcml0eSA9IHBhcnNlSW50KHRva2VuWzFdKTtcbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cblxuICAgIC8vIEREL01NL1lZWVlcbiAgICBjb25zdCBkbXlNYXRjaCA9IHRva2VuLm1hdGNoKC9eKFxcZHsyfSlcXC8oXFxkezJ9KVxcLyhcXGR7NH0pJC8pO1xuICAgIGlmIChkbXlNYXRjaCkge1xuICAgICAgcmVzdWx0LmR1ZSA9IHsgZGF0ZTogYCR7ZG15TWF0Y2hbM119LSR7ZG15TWF0Y2hbMl19LSR7ZG15TWF0Y2hbMV19YCB9O1xuICAgICAgY29udGludWU7XG4gICAgfVxuXG4gICAgLy8gWVlZWS1NTS1ERFxuICAgIGlmICgvXlxcZHs0fS1cXGR7Mn0tXFxkezJ9JC8udGVzdCh0b2tlbikpIHtcbiAgICAgIHJlc3VsdC5kdWUgPSB7IGRhdGU6IHRva2VuIH07XG4gICAgICBjb250aW51ZTtcbiAgICB9XG5cbiAgICBjb25zdCBsb3dlciA9IHRva2VuLnRvTG93ZXJDYXNlKCk7XG4gICAgaWYgKGxvd2VyIGluIERBVEVfS0VZV09SRFMpIHtcbiAgICAgIHJlc3VsdC5kdWUgPSB7IGRhdGU6IERBVEVfS0VZV09SRFNbbG93ZXJdKHRvZGF5KSB9O1xuICAgICAgY29udGludWU7XG4gICAgfVxuXG4gICAgcGFydHMucHVzaCh0b2tlbik7XG4gIH1cblxuICByZXN1bHQudGl0bGUgPSBwYXJ0cy5qb2luKFwiIFwiKS50cmltKCk7XG4gIHJldHVybiByZXN1bHQ7XG59XG5cbmZ1bmN0aW9uIHRva2VuaXplKGlucHV0OiBzdHJpbmcpOiBzdHJpbmdbXSB7XG4gIGNvbnN0IHRva2Vuczogc3RyaW5nW10gPSBbXTtcbiAgbGV0IGkgPSAwO1xuXG4gIHdoaWxlIChpIDwgaW5wdXQubGVuZ3RoKSB7XG4gICAgd2hpbGUgKGkgPCBpbnB1dC5sZW5ndGggJiYgaW5wdXRbaV0gPT09IFwiIFwiKSBpKys7XG4gICAgaWYgKGkgPj0gaW5wdXQubGVuZ3RoKSBicmVhaztcblxuICAgIC8vICNcIk5vbSBhdmVjIGVzcGFjZXNcIiBvdSBAXCJOb20gYXZlYyBlc3BhY2VzXCJcbiAgICBpZiAoKGlucHV0W2ldID09PSBcIiNcIiB8fCBpbnB1dFtpXSA9PT0gXCJAXCIpICYmIGkgKyAxIDwgaW5wdXQubGVuZ3RoICYmIGlucHV0W2kgKyAxXSA9PT0gJ1wiJykge1xuICAgICAgY29uc3QgcHJlZml4ID0gaW5wdXRbaV07XG4gICAgICBpICs9IDI7XG4gICAgICBsZXQgbmFtZSA9IFwiXCI7XG4gICAgICB3aGlsZSAoaSA8IGlucHV0Lmxlbmd0aCAmJiBpbnB1dFtpXSAhPT0gJ1wiJykge1xuICAgICAgICBuYW1lICs9IGlucHV0W2ldO1xuICAgICAgICBpKys7XG4gICAgICB9XG4gICAgICBpZiAoaSA8IGlucHV0Lmxlbmd0aCkgaSsrO1xuICAgICAgdG9rZW5zLnB1c2gocHJlZml4ICsgbmFtZSk7XG4gICAgfSBlbHNlIGlmIChpbnB1dFtpXSA9PT0gJ1wiJykge1xuICAgICAgaSsrO1xuICAgICAgbGV0IHdvcmQgPSBcIlwiO1xuICAgICAgd2hpbGUgKGkgPCBpbnB1dC5sZW5ndGggJiYgaW5wdXRbaV0gIT09ICdcIicpIHtcbiAgICAgICAgd29yZCArPSBpbnB1dFtpXTtcbiAgICAgICAgaSsrO1xuICAgICAgfVxuICAgICAgaWYgKGkgPCBpbnB1dC5sZW5ndGgpIGkrKztcbiAgICAgIHRva2Vucy5wdXNoKHdvcmQpO1xuICAgIH0gZWxzZSB7XG4gICAgICBsZXQgd29yZCA9IFwiXCI7XG4gICAgICB3aGlsZSAoaSA8IGlucHV0Lmxlbmd0aCAmJiBpbnB1dFtpXSAhPT0gXCIgXCIpIHtcbiAgICAgICAgd29yZCArPSBpbnB1dFtpXTtcbiAgICAgICAgaSsrO1xuICAgICAgfVxuICAgICAgdG9rZW5zLnB1c2god29yZCk7XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHRva2Vucztcbn1cblxuZnVuY3Rpb24gZm10KGQ6IERhdGUpOiBzdHJpbmcge1xuICByZXR1cm4gYCR7ZC5nZXRGdWxsWWVhcigpfS0ke1N0cmluZyhkLmdldE1vbnRoKCkgKyAxKS5wYWRTdGFydCgyLCBcIjBcIil9LSR7U3RyaW5nKGQuZ2V0RGF0ZSgpKS5wYWRTdGFydCgyLCBcIjBcIil9YDtcbn1cblxuZnVuY3Rpb24gYWRkRChkOiBEYXRlLCBuOiBudW1iZXIpOiBEYXRlIHtcbiAgY29uc3QgciA9IG5ldyBEYXRlKGQpO1xuICByLnNldERhdGUoci5nZXREYXRlKCkgKyBuKTtcbiAgcmV0dXJuIHI7XG59XG5cbmZ1bmN0aW9uIG5leHRXZWVrZGF5KGZyb206IERhdGUsIGRheTogbnVtYmVyKTogRGF0ZSB7XG4gIGNvbnN0IGN1cnJlbnQgPSBmcm9tLmdldERheSgpO1xuICBsZXQgZGlmZiA9IGRheSAtIGN1cnJlbnQ7XG4gIGlmIChkaWZmIDw9IDApIGRpZmYgKz0gNztcbiAgcmV0dXJuIGFkZEQoZnJvbSwgZGlmZik7XG59XG4iLCAiZXhwb3J0IGNvbnN0IHN0cmluZ3MgPSB7XG4gIFwibG9hZGluZ1wiOiBcIkNoYXJnZW1lbnRcdTIwMjZcIixcbiAgXCJlbXB0eVwiOiBcIkF1Y3VuZSB0XHUwMEUyY2hlIG5lIGNvcnJlc3BvbmQgXHUwMEUwIGNlIGZpbHRyZS5cIixcbiAgXCJyZWZyZXNoXCI6IFwiUmFmcmFcdTAwRUVjaGlyXCIsXG4gIFwiYWRkLXRhc2tcIjogXCJBam91dGVyIHVuZSB0XHUwMEUyY2hlXHUyMDI2XCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdGVkXCI6IFwiQ29ubmVjdFx1MDBFOVwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3RcIjogXCJEXHUwMEU5Y29ubmV4aW9uXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdC1kZXNjXCI6IFwiTGUgamV0b24sIGxlcyBwcm9qZXRzIGV0IFx1MDBFOXRpcXVldHRlcyBlbiBjYWNoZSBzZXJvbnQgc3VwcHJpbVx1MDBFOXMgZGUgY2V0IGFwcGFyZWlsLlwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3QtYnRuXCI6IFwiRFx1MDBFOWNvbm5lY3RlclwiLFxuICBcInNldHRpbmdzLmRlZmF1bHQtcHJvamVjdFwiOiBcIlByb2pldCBwYXIgZFx1MDBFOWZhdXRcIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3QtZGVzY1wiOiBcIlByb2pldCBwb3VyIGxlcyB0XHUwMEUyY2hlcyBjclx1MDBFOVx1MDBFOWVzIHNhbnMgZmlsdHJlIGRlIHByb2pldCAodmlkZSA9IEluYm94KVwiLFxuICBcInNldHRpbmdzLnNlcnZlci11cmxcIjogXCJBZHJlc3NlIGR1IHNlcnZldXJcIixcbiAgXCJzZXR0aW5ncy5zZXJ2ZXItdXJsLWRlc2NcIjogXCJWb3RyZSBzZXJ2ZXVyIE9wZW5Ub2RvIChleC4gdG9kby5leGFtcGxlLmNvbSlcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW5cIjogXCJKZXRvbiBBUElcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW4tZGVzY1wiOiBcIkpldG9uIGQnYWNjXHUwMEU4cyBjb21wbGV0IGRlcHVpcyBSXHUwMEU5Z2xhZ2VzIFx1MjE5MiBJbnRcdTAwRTlncmF0aW9ucyBcdTIxOTIgSmV0b25zIEFQSVwiLFxuICBcInNldHRpbmdzLmNvbm5lY3RcIjogXCJDb25uZXhpb25cIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0LWRlc2NcIjogXCJUZXN0ZXIgbGEgY29ubmV4aW9uIGV0IGxhbmNlciBsYSBzeW5jaHJvbmlzYXRpb25cIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0LWJ0blwiOiBcIkNvbm5lY3RlclwiLFxufTtcblxuZXhwb3J0IGNvbnN0IHRlbXBsYXRlcyA9IHtcbiAgXCJzaG93LW1vcmVcIjogKG46IG51bWJlcikgPT4gYFZvaXIgcGx1cyAoJHtufSlgLFxuICBcInRhc2stY291bnRcIjogKG9wZW46IG51bWJlciwgZG9uZTogbnVtYmVyKSA9PiB7XG4gICAgbGV0IHMgPSBgJHtvcGVufSB0XHUwMEUyY2hlJHtvcGVuICE9PSAxID8gXCJzXCIgOiBcIlwifWA7XG4gICAgaWYgKGRvbmUgPiAwKSBzICs9IGAgXHUwMEI3ICR7ZG9uZX0gdGVybWluXHUwMEU5ZSR7ZG9uZSAhPT0gMSA/IFwic1wiIDogXCJcIn1gO1xuICAgIHJldHVybiBzO1xuICB9LFxuICBcInJlbmRlci1lcnJvclwiOiAobXNnOiBzdHJpbmcpID0+IGBFcnJldXIgZGUgcmVuZHUgOiAke21zZ31gLFxuICBcImZpbHRlci1lcnJvclwiOiAobXNnOiBzdHJpbmcpID0+IGBFcnJldXIgZGUgZmlsdHJlIDogJHttc2d9YCxcbiAgXCJ0YXNrLWNyZWF0ZWRcIjogKHRpdGxlOiBzdHJpbmcpID0+IGBUXHUwMEUyY2hlIGNyXHUwMEU5XHUwMEU5ZSA6ICR7dGl0bGV9YCxcbiAgXCJjcmVhdGUtZmFpbGVkXCI6IChtc2c6IHN0cmluZykgPT4gYFx1MDBDOWNoZWMgZGUgY3JcdTAwRTlhdGlvbiA6ICR7bXNnfWAsXG4gIFwiY29ubmVjdC1mYWlsZWRcIjogKG1zZzogc3RyaW5nKSA9PiBgXHUwMEM5Y2hlYyBkZSBjb25uZXhpb24gOiAke21zZ31gLFxuICBcInN5bmMtZmFpbGVkXCI6IChtc2c6IHN0cmluZykgPT4gYE9wZW5Ub2RvIFNob3J0Y29kZXMgOiBcdTAwRTljaGVjIGRlIGNvbm5leGlvbiBcdTIwMTQgJHttc2d9YCxcbiAgXCJjb25uZWN0ZWRcIjogKHZlcnNpb246IHN0cmluZykgPT4gYENvbm5lY3RcdTAwRTkgXHUwMEUwIE9wZW5Ub2RvICR7dmVyc2lvbn1gLFxuICBcInNldHRpbmdzLmNvbm5lY3RlZC1kZXNjXCI6ICh1cmw6IHN0cmluZywgdXNlcjogc3RyaW5nLCB2ZXJzaW9uOiBzdHJpbmcpID0+XG4gICAgYENvbm5lY3RcdTAwRTkgXHUwMEUwICR7dXJsfSBlbiB0YW50IHF1ZSAke3VzZXJ9IFx1MDBCNyBPcGVuVG9kbyAke3ZlcnNpb259YCxcbn07XG4iLCAiaW1wb3J0IHR5cGUgeyBzdHJpbmdzIGFzIGZyU3RyaW5ncywgdGVtcGxhdGVzIGFzIGZyVGVtcGxhdGVzIH0gZnJvbSBcIi4vZnJcIjtcblxuZXhwb3J0IGNvbnN0IHN0cmluZ3M6IHR5cGVvZiBmclN0cmluZ3MgPSB7XG4gIFwibG9hZGluZ1wiOiBcIkxvYWRpbmdcdTIwMjZcIixcbiAgXCJlbXB0eVwiOiBcIk5vIHRhc2tzIG1hdGNoIHRoaXMgZmlsdGVyLlwiLFxuICBcInJlZnJlc2hcIjogXCJSZWZyZXNoXCIsXG4gIFwiYWRkLXRhc2tcIjogXCJBZGQgYSB0YXNrXHUyMDI2XCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdGVkXCI6IFwiQ29ubmVjdGVkXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdFwiOiBcIkRpc2Nvbm5lY3RcIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0LWRlc2NcIjogXCJUaGUgdG9rZW4sIGNhY2hlZCBwcm9qZWN0cyBhbmQgbGFiZWxzIHdpbGwgYmUgcmVtb3ZlZCBmcm9tIHRoaXMgZGV2aWNlLlwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3QtYnRuXCI6IFwiRGlzY29ubmVjdFwiLFxuICBcInNldHRpbmdzLmRlZmF1bHQtcHJvamVjdFwiOiBcIkRlZmF1bHQgcHJvamVjdFwiLFxuICBcInNldHRpbmdzLmRlZmF1bHQtcHJvamVjdC1kZXNjXCI6IFwiUHJvamVjdCBmb3IgdGFza3MgY3JlYXRlZCB3aXRob3V0IGEgcHJvamVjdCBmaWx0ZXIgKGVtcHR5ID0gSW5ib3gpXCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybFwiOiBcIlNlcnZlciBhZGRyZXNzXCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybC1kZXNjXCI6IFwiWW91ciBPcGVuVG9kbyBzZXJ2ZXIgKGUuZy4gdG9kby5leGFtcGxlLmNvbSlcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW5cIjogXCJBUEkgdG9rZW5cIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW4tZGVzY1wiOiBcIkZ1bGwtYWNjZXNzIHRva2VuIGZyb20gU2V0dGluZ3MgXHUyMTkyIEludGVncmF0aW9ucyBcdTIxOTIgQVBJIHRva2Vuc1wiLFxuICBcInNldHRpbmdzLmNvbm5lY3RcIjogXCJDb25uZWN0aW9uXCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdC1kZXNjXCI6IFwiVGVzdCB0aGUgY29ubmVjdGlvbiBhbmQgc3RhcnQgc3luY2luZ1wiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtYnRuXCI6IFwiQ29ubmVjdFwiLFxufTtcblxuZXhwb3J0IGNvbnN0IHRlbXBsYXRlczogdHlwZW9mIGZyVGVtcGxhdGVzID0ge1xuICBcInNob3ctbW9yZVwiOiAobikgPT4gYFNob3cgbW9yZSAoJHtufSlgLFxuICBcInRhc2stY291bnRcIjogKG9wZW4sIGRvbmUpID0+IHtcbiAgICBsZXQgcyA9IGAke29wZW59IHRhc2ske29wZW4gIT09IDEgPyBcInNcIiA6IFwiXCJ9YDtcbiAgICBpZiAoZG9uZSA+IDApIHMgKz0gYCBcdTAwQjcgJHtkb25lfSBkb25lYDtcbiAgICByZXR1cm4gcztcbiAgfSxcbiAgXCJyZW5kZXItZXJyb3JcIjogKG1zZykgPT4gYFJlbmRlciBlcnJvcjogJHttc2d9YCxcbiAgXCJmaWx0ZXItZXJyb3JcIjogKG1zZykgPT4gYEZpbHRlciBlcnJvcjogJHttc2d9YCxcbiAgXCJ0YXNrLWNyZWF0ZWRcIjogKHRpdGxlKSA9PiBgVGFzayBjcmVhdGVkOiAke3RpdGxlfWAsXG4gIFwiY3JlYXRlLWZhaWxlZFwiOiAobXNnKSA9PiBgQ3JlYXRpb24gZmFpbGVkOiAke21zZ31gLFxuICBcImNvbm5lY3QtZmFpbGVkXCI6IChtc2cpID0+IGBDb25uZWN0aW9uIGZhaWxlZDogJHttc2d9YCxcbiAgXCJzeW5jLWZhaWxlZFwiOiAobXNnKSA9PiBgT3BlblRvZG8gU2hvcnRjb2RlczogY29ubmVjdGlvbiBmYWlsZWQgXHUyMDE0ICR7bXNnfWAsXG4gIFwiY29ubmVjdGVkXCI6ICh2ZXJzaW9uKSA9PiBgQ29ubmVjdGVkIHRvIE9wZW5Ub2RvICR7dmVyc2lvbn1gLFxuICBcInNldHRpbmdzLmNvbm5lY3RlZC1kZXNjXCI6ICh1cmwsIHVzZXIsIHZlcnNpb24pID0+XG4gICAgYENvbm5lY3RlZCB0byAke3VybH0gYXMgJHt1c2VyfSBcdTAwQjcgT3BlblRvZG8gJHt2ZXJzaW9ufWAsXG59O1xuIiwgImltcG9ydCB0eXBlIHsgc3RyaW5ncyBhcyBmclN0cmluZ3MsIHRlbXBsYXRlcyBhcyBmclRlbXBsYXRlcyB9IGZyb20gXCIuL2ZyXCI7XG5cbmV4cG9ydCBjb25zdCBzdHJpbmdzOiB0eXBlb2YgZnJTdHJpbmdzID0ge1xuICBcImxvYWRpbmdcIjogXCJMYWRlblx1MjAyNlwiLFxuICBcImVtcHR5XCI6IFwiS2VpbmUgQXVmZ2FiZW4gZW50c3ByZWNoZW4gZGllc2VtIEZpbHRlci5cIixcbiAgXCJyZWZyZXNoXCI6IFwiQWt0dWFsaXNpZXJlblwiLFxuICBcImFkZC10YXNrXCI6IFwiQXVmZ2FiZSBoaW56dWZcdTAwRkNnZW5cdTIwMjZcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0ZWRcIjogXCJWZXJidW5kZW5cIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0XCI6IFwiVHJlbm5lblwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3QtZGVzY1wiOiBcIkRhcyBUb2tlbiwgendpc2NoZW5nZXNwZWljaGVydGUgUHJvamVrdGUgdW5kIExhYmVscyB3ZXJkZW4gdm9uIGRpZXNlbSBHZXJcdTAwRTR0IGVudGZlcm50LlwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3QtYnRuXCI6IFwiVHJlbm5lblwiLFxuICBcInNldHRpbmdzLmRlZmF1bHQtcHJvamVjdFwiOiBcIlN0YW5kYXJkcHJvamVrdFwiLFxuICBcInNldHRpbmdzLmRlZmF1bHQtcHJvamVjdC1kZXNjXCI6IFwiUHJvamVrdCBmXHUwMEZDciBBdWZnYWJlbiBvaG5lIFByb2pla3RmaWx0ZXIgKGxlZXIgPSBJbmJveClcIixcbiAgXCJzZXR0aW5ncy5zZXJ2ZXItdXJsXCI6IFwiU2VydmVyYWRyZXNzZVwiLFxuICBcInNldHRpbmdzLnNlcnZlci11cmwtZGVzY1wiOiBcIklociBPcGVuVG9kby1TZXJ2ZXIgKHouXHUwMEEwQi4gdG9kby5leGFtcGxlLmNvbSlcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW5cIjogXCJBUEktVG9rZW5cIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW4tZGVzY1wiOiBcIlZvbGx6dWdyaWZmcy1Ub2tlbiBhdXMgRWluc3RlbGx1bmdlbiBcdTIxOTIgSW50ZWdyYXRpb25lbiBcdTIxOTIgQVBJLVRva2VuXCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdFwiOiBcIlZlcmJpbmR1bmdcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0LWRlc2NcIjogXCJWZXJiaW5kdW5nIHRlc3RlbiB1bmQgU3luY2hyb25pc2llcnVuZyBzdGFydGVuXCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdC1idG5cIjogXCJWZXJiaW5kZW5cIixcbn07XG5cbmV4cG9ydCBjb25zdCB0ZW1wbGF0ZXM6IHR5cGVvZiBmclRlbXBsYXRlcyA9IHtcbiAgXCJzaG93LW1vcmVcIjogKG4pID0+IGBNZWhyIGFuemVpZ2VuICgke259KWAsXG4gIFwidGFzay1jb3VudFwiOiAob3BlbiwgZG9uZSkgPT4ge1xuICAgIGxldCBzID0gYCR7b3Blbn0gQXVmZ2FiZSR7b3BlbiAhPT0gMSA/IFwiblwiIDogXCJcIn1gO1xuICAgIGlmIChkb25lID4gMCkgcyArPSBgIFx1MDBCNyAke2RvbmV9IGVybGVkaWd0YDtcbiAgICByZXR1cm4gcztcbiAgfSxcbiAgXCJyZW5kZXItZXJyb3JcIjogKG1zZykgPT4gYERhcnN0ZWxsdW5nc2ZlaGxlcjogJHttc2d9YCxcbiAgXCJmaWx0ZXItZXJyb3JcIjogKG1zZykgPT4gYEZpbHRlcmZlaGxlcjogJHttc2d9YCxcbiAgXCJ0YXNrLWNyZWF0ZWRcIjogKHRpdGxlKSA9PiBgQXVmZ2FiZSBlcnN0ZWxsdDogJHt0aXRsZX1gLFxuICBcImNyZWF0ZS1mYWlsZWRcIjogKG1zZykgPT4gYEVyc3RlbGx1bmcgZmVobGdlc2NobGFnZW46ICR7bXNnfWAsXG4gIFwiY29ubmVjdC1mYWlsZWRcIjogKG1zZykgPT4gYFZlcmJpbmR1bmcgZmVobGdlc2NobGFnZW46ICR7bXNnfWAsXG4gIFwic3luYy1mYWlsZWRcIjogKG1zZykgPT4gYE9wZW5Ub2RvIFNob3J0Y29kZXM6IFZlcmJpbmR1bmcgZmVobGdlc2NobGFnZW4gXHUyMDE0ICR7bXNnfWAsXG4gIFwiY29ubmVjdGVkXCI6ICh2ZXJzaW9uKSA9PiBgVmVyYnVuZGVuIG1pdCBPcGVuVG9kbyAke3ZlcnNpb259YCxcbiAgXCJzZXR0aW5ncy5jb25uZWN0ZWQtZGVzY1wiOiAodXJsLCB1c2VyLCB2ZXJzaW9uKSA9PlxuICAgIGBWZXJidW5kZW4gbWl0ICR7dXJsfSBhbHMgJHt1c2VyfSBcdTAwQjcgT3BlblRvZG8gJHt2ZXJzaW9ufWAsXG59O1xuIiwgImltcG9ydCB0eXBlIHsgc3RyaW5ncyBhcyBmclN0cmluZ3MsIHRlbXBsYXRlcyBhcyBmclRlbXBsYXRlcyB9IGZyb20gXCIuL2ZyXCI7XG5cbmV4cG9ydCBjb25zdCBzdHJpbmdzOiB0eXBlb2YgZnJTdHJpbmdzID0ge1xuICBcImxvYWRpbmdcIjogXCJDYXJnYW5kb1x1MjAyNlwiLFxuICBcImVtcHR5XCI6IFwiTmluZ3VuYSB0YXJlYSBjb2luY2lkZSBjb24gZXN0ZSBmaWx0cm8uXCIsXG4gIFwicmVmcmVzaFwiOiBcIkFjdHVhbGl6YXJcIixcbiAgXCJhZGQtdGFza1wiOiBcIkFcdTAwRjFhZGlyIHVuYSB0YXJlYVx1MjAyNlwiLFxuICBcInNldHRpbmdzLmNvbm5lY3RlZFwiOiBcIkNvbmVjdGFkb1wiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3RcIjogXCJEZXNjb25lY3RhclwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3QtZGVzY1wiOiBcIkVsIHRva2VuLCBsb3MgcHJveWVjdG9zIHkgZXRpcXVldGFzIGVuIGNhY2hcdTAwRTkgc2UgZWxpbWluYXJcdTAwRTFuIGRlIGVzdGUgZGlzcG9zaXRpdm8uXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdC1idG5cIjogXCJEZXNjb25lY3RhclwiLFxuICBcInNldHRpbmdzLmRlZmF1bHQtcHJvamVjdFwiOiBcIlByb3llY3RvIHByZWRldGVybWluYWRvXCIsXG4gIFwic2V0dGluZ3MuZGVmYXVsdC1wcm9qZWN0LWRlc2NcIjogXCJQcm95ZWN0byBwYXJhIHRhcmVhcyBjcmVhZGFzIHNpbiBmaWx0cm8gZGUgcHJveWVjdG8gKHZhY1x1MDBFRG8gPSBJbmJveClcIixcbiAgXCJzZXR0aW5ncy5zZXJ2ZXItdXJsXCI6IFwiRGlyZWNjaVx1MDBGM24gZGVsIHNlcnZpZG9yXCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybC1kZXNjXCI6IFwiVHUgc2Vydmlkb3IgT3BlblRvZG8gKGVqLiB0b2RvLmV4YW1wbGUuY29tKVwiLFxuICBcInNldHRpbmdzLmFwaS10b2tlblwiOiBcIlRva2VuIEFQSVwiLFxuICBcInNldHRpbmdzLmFwaS10b2tlbi1kZXNjXCI6IFwiVG9rZW4gZGUgYWNjZXNvIGNvbXBsZXRvIGRlc2RlIEFqdXN0ZXMgXHUyMTkyIEludGVncmFjaW9uZXMgXHUyMTkyIFRva2VucyBBUElcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0XCI6IFwiQ29uZXhpXHUwMEYzblwiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtZGVzY1wiOiBcIlByb2JhciBsYSBjb25leGlcdTAwRjNuIGUgaW5pY2lhciBsYSBzaW5jcm9uaXphY2lcdTAwRjNuXCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdC1idG5cIjogXCJDb25lY3RhclwiLFxufTtcblxuZXhwb3J0IGNvbnN0IHRlbXBsYXRlczogdHlwZW9mIGZyVGVtcGxhdGVzID0ge1xuICBcInNob3ctbW9yZVwiOiAobikgPT4gYFZlciBtXHUwMEUxcyAoJHtufSlgLFxuICBcInRhc2stY291bnRcIjogKG9wZW4sIGRvbmUpID0+IHtcbiAgICBsZXQgcyA9IGAke29wZW59IHRhcmVhJHtvcGVuICE9PSAxID8gXCJzXCIgOiBcIlwifWA7XG4gICAgaWYgKGRvbmUgPiAwKSBzICs9IGAgXHUwMEI3ICR7ZG9uZX0gY29tcGxldGFkYSR7ZG9uZSAhPT0gMSA/IFwic1wiIDogXCJcIn1gO1xuICAgIHJldHVybiBzO1xuICB9LFxuICBcInJlbmRlci1lcnJvclwiOiAobXNnKSA9PiBgRXJyb3IgZGUgcmVuZGVyaXphZG86ICR7bXNnfWAsXG4gIFwiZmlsdGVyLWVycm9yXCI6IChtc2cpID0+IGBFcnJvciBkZSBmaWx0cm86ICR7bXNnfWAsXG4gIFwidGFzay1jcmVhdGVkXCI6ICh0aXRsZSkgPT4gYFRhcmVhIGNyZWFkYTogJHt0aXRsZX1gLFxuICBcImNyZWF0ZS1mYWlsZWRcIjogKG1zZykgPT4gYEVycm9yIGFsIGNyZWFyOiAke21zZ31gLFxuICBcImNvbm5lY3QtZmFpbGVkXCI6IChtc2cpID0+IGBFcnJvciBkZSBjb25leGlcdTAwRjNuOiAke21zZ31gLFxuICBcInN5bmMtZmFpbGVkXCI6IChtc2cpID0+IGBPcGVuVG9kbyBTaG9ydGNvZGVzOiBlcnJvciBkZSBjb25leGlcdTAwRjNuIFx1MjAxNCAke21zZ31gLFxuICBcImNvbm5lY3RlZFwiOiAodmVyc2lvbikgPT4gYENvbmVjdGFkbyBhIE9wZW5Ub2RvICR7dmVyc2lvbn1gLFxuICBcInNldHRpbmdzLmNvbm5lY3RlZC1kZXNjXCI6ICh1cmwsIHVzZXIsIHZlcnNpb24pID0+XG4gICAgYENvbmVjdGFkbyBhICR7dXJsfSBjb21vICR7dXNlcn0gXHUwMEI3IE9wZW5Ub2RvICR7dmVyc2lvbn1gLFxufTtcbiIsICJpbXBvcnQgdHlwZSB7IHN0cmluZ3MgYXMgZnJTdHJpbmdzLCB0ZW1wbGF0ZXMgYXMgZnJUZW1wbGF0ZXMgfSBmcm9tIFwiLi9mclwiO1xuXG5leHBvcnQgY29uc3Qgc3RyaW5nczogdHlwZW9mIGZyU3RyaW5ncyA9IHtcbiAgXCJsb2FkaW5nXCI6IFwiQ2FyaWNhbWVudG9cdTIwMjZcIixcbiAgXCJlbXB0eVwiOiBcIk5lc3N1bmEgYXR0aXZpdFx1MDBFMCBjb3JyaXNwb25kZSBhIHF1ZXN0byBmaWx0cm8uXCIsXG4gIFwicmVmcmVzaFwiOiBcIkFnZ2lvcm5hXCIsXG4gIFwiYWRkLXRhc2tcIjogXCJBZ2dpdW5naSB1bidhdHRpdml0XHUwMEUwXHUyMDI2XCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdGVkXCI6IFwiQ29ubmVzc29cIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0XCI6IFwiRGlzY29ubmV0dGlcIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0LWRlc2NcIjogXCJJbCB0b2tlbiwgaSBwcm9nZXR0aSBlIGxlIGV0aWNoZXR0ZSBuZWxsYSBjYWNoZSB2ZXJyYW5ubyByaW1vc3NpIGRhIHF1ZXN0byBkaXNwb3NpdGl2by5cIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0LWJ0blwiOiBcIkRpc2Nvbm5ldHRpXCIsXG4gIFwic2V0dGluZ3MuZGVmYXVsdC1wcm9qZWN0XCI6IFwiUHJvZ2V0dG8gcHJlZGVmaW5pdG9cIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3QtZGVzY1wiOiBcIlByb2dldHRvIHBlciBsZSBhdHRpdml0XHUwMEUwIGNyZWF0ZSBzZW56YSBmaWx0cm8gZGkgcHJvZ2V0dG8gKHZ1b3RvID0gSW5ib3gpXCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybFwiOiBcIkluZGlyaXp6byBkZWwgc2VydmVyXCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybC1kZXNjXCI6IFwiSWwgdHVvIHNlcnZlciBPcGVuVG9kbyAoZXMuIHRvZG8uZXhhbXBsZS5jb20pXCIsXG4gIFwic2V0dGluZ3MuYXBpLXRva2VuXCI6IFwiVG9rZW4gQVBJXCIsXG4gIFwic2V0dGluZ3MuYXBpLXRva2VuLWRlc2NcIjogXCJUb2tlbiBkaSBhY2Nlc3NvIGNvbXBsZXRvIGRhIEltcG9zdGF6aW9uaSBcdTIxOTIgSW50ZWdyYXppb25pIFx1MjE5MiBUb2tlbiBBUElcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0XCI6IFwiQ29ubmVzc2lvbmVcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0LWRlc2NcIjogXCJUZXN0YXJlIGxhIGNvbm5lc3Npb25lIGUgYXZ2aWFyZSBsYSBzaW5jcm9uaXp6YXppb25lXCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdC1idG5cIjogXCJDb25uZXR0aVwiLFxufTtcblxuZXhwb3J0IGNvbnN0IHRlbXBsYXRlczogdHlwZW9mIGZyVGVtcGxhdGVzID0ge1xuICBcInNob3ctbW9yZVwiOiAobikgPT4gYE1vc3RyYSBkaSBwaVx1MDBGOSAoJHtufSlgLFxuICBcInRhc2stY291bnRcIjogKG9wZW4sIGRvbmUpID0+IHtcbiAgICBsZXQgcyA9IGAke29wZW59IGF0dGl2aXRcdTAwRTBgO1xuICAgIGlmIChkb25lID4gMCkgcyArPSBgIFx1MDBCNyAke2RvbmV9IGNvbXBsZXRhdCR7ZG9uZSAhPT0gMSA/IFwiZVwiIDogXCJhXCJ9YDtcbiAgICByZXR1cm4gcztcbiAgfSxcbiAgXCJyZW5kZXItZXJyb3JcIjogKG1zZykgPT4gYEVycm9yZSBkaSByZW5kZXJpbmc6ICR7bXNnfWAsXG4gIFwiZmlsdGVyLWVycm9yXCI6IChtc2cpID0+IGBFcnJvcmUgZGkgZmlsdHJvOiAke21zZ31gLFxuICBcInRhc2stY3JlYXRlZFwiOiAodGl0bGUpID0+IGBBdHRpdml0XHUwMEUwIGNyZWF0YTogJHt0aXRsZX1gLFxuICBcImNyZWF0ZS1mYWlsZWRcIjogKG1zZykgPT4gYENyZWF6aW9uZSBmYWxsaXRhOiAke21zZ31gLFxuICBcImNvbm5lY3QtZmFpbGVkXCI6IChtc2cpID0+IGBDb25uZXNzaW9uZSBmYWxsaXRhOiAke21zZ31gLFxuICBcInN5bmMtZmFpbGVkXCI6IChtc2cpID0+IGBPcGVuVG9kbyBTaG9ydGNvZGVzOiBjb25uZXNzaW9uZSBmYWxsaXRhIFx1MjAxNCAke21zZ31gLFxuICBcImNvbm5lY3RlZFwiOiAodmVyc2lvbikgPT4gYENvbm5lc3NvIGEgT3BlblRvZG8gJHt2ZXJzaW9ufWAsXG4gIFwic2V0dGluZ3MuY29ubmVjdGVkLWRlc2NcIjogKHVybCwgdXNlciwgdmVyc2lvbikgPT5cbiAgICBgQ29ubmVzc28gYSAke3VybH0gY29tZSAke3VzZXJ9IFx1MDBCNyBPcGVuVG9kbyAke3ZlcnNpb259YCxcbn07XG4iLCAiaW1wb3J0IHR5cGUgeyBzdHJpbmdzIGFzIGZyU3RyaW5ncywgdGVtcGxhdGVzIGFzIGZyVGVtcGxhdGVzIH0gZnJvbSBcIi4vZnJcIjtcblxuZXhwb3J0IGNvbnN0IHN0cmluZ3M6IHR5cGVvZiBmclN0cmluZ3MgPSB7XG4gIFwibG9hZGluZ1wiOiBcIkxhZGVuXHUyMDI2XCIsXG4gIFwiZW1wdHlcIjogXCJHZWVuIHRha2VuIGtvbWVuIG92ZXJlZW4gbWV0IGRpdCBmaWx0ZXIuXCIsXG4gIFwicmVmcmVzaFwiOiBcIlZlcm5pZXV3ZW5cIixcbiAgXCJhZGQtdGFza1wiOiBcIlRhYWsgdG9ldm9lZ2VuXHUyMDI2XCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdGVkXCI6IFwiVmVyYm9uZGVuXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdFwiOiBcIlZlcmJpbmRpbmcgdmVyYnJla2VuXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdC1kZXNjXCI6IFwiSGV0IHRva2VuLCBwcm9qZWN0ZW4gZW4gbGFiZWxzIGluIGRlIGNhY2hlIHdvcmRlbiB2YW4gZGl0IGFwcGFyYWF0IHZlcndpamRlcmQuXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdC1idG5cIjogXCJWZXJicmVrZW5cIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3RcIjogXCJTdGFuZGFhcmRwcm9qZWN0XCIsXG4gIFwic2V0dGluZ3MuZGVmYXVsdC1wcm9qZWN0LWRlc2NcIjogXCJQcm9qZWN0IHZvb3IgdGFrZW4gem9uZGVyIHByb2plY3RmaWx0ZXIgKGxlZWcgPSBJbmJveClcIixcbiAgXCJzZXR0aW5ncy5zZXJ2ZXItdXJsXCI6IFwiU2VydmVyYWRyZXNcIixcbiAgXCJzZXR0aW5ncy5zZXJ2ZXItdXJsLWRlc2NcIjogXCJVdyBPcGVuVG9kby1zZXJ2ZXIgKGJpanYuIHRvZG8uZXhhbXBsZS5jb20pXCIsXG4gIFwic2V0dGluZ3MuYXBpLXRva2VuXCI6IFwiQVBJLXRva2VuXCIsXG4gIFwic2V0dGluZ3MuYXBpLXRva2VuLWRlc2NcIjogXCJWb2xsZWRpZ2UtdG9lZ2FuZ3N0b2tlbiB1aXQgSW5zdGVsbGluZ2VuIFx1MjE5MiBJbnRlZ3JhdGllcyBcdTIxOTIgQVBJLXRva2Vuc1wiLFxuICBcInNldHRpbmdzLmNvbm5lY3RcIjogXCJWZXJiaW5kaW5nXCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdC1kZXNjXCI6IFwiVmVyYmluZGluZyB0ZXN0ZW4gZW4gc3luY2hyb25pc2F0aWUgc3RhcnRlblwiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtYnRuXCI6IFwiVmVyYmluZGVuXCIsXG59O1xuXG5leHBvcnQgY29uc3QgdGVtcGxhdGVzOiB0eXBlb2YgZnJUZW1wbGF0ZXMgPSB7XG4gIFwic2hvdy1tb3JlXCI6IChuKSA9PiBgTWVlciB0b25lbiAoJHtufSlgLFxuICBcInRhc2stY291bnRcIjogKG9wZW4sIGRvbmUpID0+IHtcbiAgICBsZXQgcyA9IGAke29wZW59IHRhJHtvcGVuICE9PSAxID8gXCJrZW5cIiA6IFwiYWtcIn1gO1xuICAgIGlmIChkb25lID4gMCkgcyArPSBgIFx1MDBCNyAke2RvbmV9IHZvbHRvb2lkYDtcbiAgICByZXR1cm4gcztcbiAgfSxcbiAgXCJyZW5kZXItZXJyb3JcIjogKG1zZykgPT4gYFdlZXJnYXZlZm91dDogJHttc2d9YCxcbiAgXCJmaWx0ZXItZXJyb3JcIjogKG1zZykgPT4gYEZpbHRlcmZvdXQ6ICR7bXNnfWAsXG4gIFwidGFzay1jcmVhdGVkXCI6ICh0aXRsZSkgPT4gYFRhYWsgYWFuZ2VtYWFrdDogJHt0aXRsZX1gLFxuICBcImNyZWF0ZS1mYWlsZWRcIjogKG1zZykgPT4gYEFhbm1ha2VuIG1pc2x1a3Q6ICR7bXNnfWAsXG4gIFwiY29ubmVjdC1mYWlsZWRcIjogKG1zZykgPT4gYFZlcmJpbmRpbmcgbWlzbHVrdDogJHttc2d9YCxcbiAgXCJzeW5jLWZhaWxlZFwiOiAobXNnKSA9PiBgT3BlblRvZG8gU2hvcnRjb2RlczogdmVyYmluZGluZyBtaXNsdWt0IFx1MjAxNCAke21zZ31gLFxuICBcImNvbm5lY3RlZFwiOiAodmVyc2lvbikgPT4gYFZlcmJvbmRlbiBtZXQgT3BlblRvZG8gJHt2ZXJzaW9ufWAsXG4gIFwic2V0dGluZ3MuY29ubmVjdGVkLWRlc2NcIjogKHVybCwgdXNlciwgdmVyc2lvbikgPT5cbiAgICBgVmVyYm9uZGVuIG1ldCAke3VybH0gYWxzICR7dXNlcn0gXHUwMEI3IE9wZW5Ub2RvICR7dmVyc2lvbn1gLFxufTtcbiIsICJpbXBvcnQgdHlwZSB7IHN0cmluZ3MgYXMgZnJTdHJpbmdzLCB0ZW1wbGF0ZXMgYXMgZnJUZW1wbGF0ZXMgfSBmcm9tIFwiLi9mclwiO1xuXG5leHBvcnQgY29uc3Qgc3RyaW5nczogdHlwZW9mIGZyU3RyaW5ncyA9IHtcbiAgXCJsb2FkaW5nXCI6IFwiXHUwMTQxYWRvd2FuaWVcdTIwMjZcIixcbiAgXCJlbXB0eVwiOiBcIlx1MDE3QmFkbmUgemFkYW5pZSBuaWUgcGFzdWplIGRvIHRlZ28gZmlsdHJhLlwiLFxuICBcInJlZnJlc2hcIjogXCJPZFx1MDE1QndpZVx1MDE3Q1wiLFxuICBcImFkZC10YXNrXCI6IFwiRG9kYWogemFkYW5pZVx1MjAyNlwiLFxuICBcInNldHRpbmdzLmNvbm5lY3RlZFwiOiBcIlBvXHUwMTQyXHUwMTA1Y3pvbm9cIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0XCI6IFwiUm96XHUwMTQyXHUwMTA1Y3pcIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0LWRlc2NcIjogXCJUb2tlbiwgemFwaXNhbmUgcHJvamVrdHkgaSBldHlraWV0eSB6b3N0YW5cdTAxMDUgdXN1bmlcdTAxMTl0ZSB6IHRlZ28gdXJ6XHUwMTA1ZHplbmlhLlwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3QtYnRuXCI6IFwiUm96XHUwMTQyXHUwMTA1Y3pcIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3RcIjogXCJEb215XHUwMTVCbG55IHByb2pla3RcIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3QtZGVzY1wiOiBcIlByb2pla3QgZGxhIHphZGFcdTAxNDQgdHdvcnpvbnljaCBiZXogZmlsdHJhIHByb2pla3R1IChwdXN0ZSA9IEluYm94KVwiLFxuICBcInNldHRpbmdzLnNlcnZlci11cmxcIjogXCJBZHJlcyBzZXJ3ZXJhXCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybC1kZXNjXCI6IFwiVHdcdTAwRjNqIHNlcndlciBPcGVuVG9kbyAobnAuIHRvZG8uZXhhbXBsZS5jb20pXCIsXG4gIFwic2V0dGluZ3MuYXBpLXRva2VuXCI6IFwiVG9rZW4gQVBJXCIsXG4gIFwic2V0dGluZ3MuYXBpLXRva2VuLWRlc2NcIjogXCJUb2tlbiBwZVx1MDE0Mm5lZ28gZG9zdFx1MDExOXB1IHogVXN0YXdpZW5pYSBcdTIxOTIgSW50ZWdyYWNqZSBcdTIxOTIgVG9rZW55IEFQSVwiLFxuICBcInNldHRpbmdzLmNvbm5lY3RcIjogXCJQb1x1MDE0Mlx1MDEwNWN6ZW5pZVwiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtZGVzY1wiOiBcIlByemV0ZXN0dWogcG9cdTAxNDJcdTAxMDVjemVuaWUgaSByb3pwb2N6bmlqIHN5bmNocm9uaXphY2pcdTAxMTlcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0LWJ0blwiOiBcIlBvXHUwMTQyXHUwMTA1Y3pcIixcbn07XG5cbmV4cG9ydCBjb25zdCB0ZW1wbGF0ZXM6IHR5cGVvZiBmclRlbXBsYXRlcyA9IHtcbiAgXCJzaG93LW1vcmVcIjogKG4pID0+IGBQb2thXHUwMTdDIHdpXHUwMTE5Y2VqICgke259KWAsXG4gIFwidGFzay1jb3VudFwiOiAob3BlbiwgZG9uZSkgPT4ge1xuICAgIGxldCBzID0gYCR7b3Blbn0gemFkYW5pJHtvcGVuID09PSAxID8gXCJlXCIgOiBcImFcIn1gO1xuICAgIGlmIChkb25lID4gMCkgcyArPSBgIFx1MDBCNyAke2RvbmV9IHVrb1x1MDE0NGN6b24ke2RvbmUgPT09IDEgPyBcImVcIiA6IFwieWNoXCJ9YDtcbiAgICByZXR1cm4gcztcbiAgfSxcbiAgXCJyZW5kZXItZXJyb3JcIjogKG1zZykgPT4gYEJcdTAxNDJcdTAxMDVkIHJlbmRlcm93YW5pYTogJHttc2d9YCxcbiAgXCJmaWx0ZXItZXJyb3JcIjogKG1zZykgPT4gYEJcdTAxNDJcdTAxMDVkIGZpbHRyYTogJHttc2d9YCxcbiAgXCJ0YXNrLWNyZWF0ZWRcIjogKHRpdGxlKSA9PiBgWmFkYW5pZSB1dHdvcnpvbmU6ICR7dGl0bGV9YCxcbiAgXCJjcmVhdGUtZmFpbGVkXCI6IChtc2cpID0+IGBUd29yemVuaWUgbmllIHBvd2lvZFx1MDE0Mm8gc2lcdTAxMTk6ICR7bXNnfWAsXG4gIFwiY29ubmVjdC1mYWlsZWRcIjogKG1zZykgPT4gYFBvXHUwMTQyXHUwMTA1Y3plbmllIG5pZSBwb3dpb2RcdTAxNDJvIHNpXHUwMTE5OiAke21zZ31gLFxuICBcInN5bmMtZmFpbGVkXCI6IChtc2cpID0+IGBPcGVuVG9kbyBTaG9ydGNvZGVzOiBwb1x1MDE0Mlx1MDEwNWN6ZW5pZSBuaWUgcG93aW9kXHUwMTQybyBzaVx1MDExOSBcdTIwMTQgJHttc2d9YCxcbiAgXCJjb25uZWN0ZWRcIjogKHZlcnNpb24pID0+IGBQb1x1MDE0Mlx1MDEwNWN6b25vIHogT3BlblRvZG8gJHt2ZXJzaW9ufWAsXG4gIFwic2V0dGluZ3MuY29ubmVjdGVkLWRlc2NcIjogKHVybCwgdXNlciwgdmVyc2lvbikgPT5cbiAgICBgUG9cdTAxNDJcdTAxMDVjem9ubyB6ICR7dXJsfSBqYWtvICR7dXNlcn0gXHUwMEI3IE9wZW5Ub2RvICR7dmVyc2lvbn1gLFxufTtcbiIsICJpbXBvcnQgdHlwZSB7IHN0cmluZ3MgYXMgZnJTdHJpbmdzLCB0ZW1wbGF0ZXMgYXMgZnJUZW1wbGF0ZXMgfSBmcm9tIFwiLi9mclwiO1xuXG5leHBvcnQgY29uc3Qgc3RyaW5nczogdHlwZW9mIGZyU3RyaW5ncyA9IHtcbiAgXCJsb2FkaW5nXCI6IFwiQ2FycmVnYW5kb1x1MjAyNlwiLFxuICBcImVtcHR5XCI6IFwiTmVuaHVtYSB0YXJlZmEgY29ycmVzcG9uZGUgYSBlc3RlIGZpbHRyby5cIixcbiAgXCJyZWZyZXNoXCI6IFwiQXR1YWxpemFyXCIsXG4gIFwiYWRkLXRhc2tcIjogXCJBZGljaW9uYXIgdGFyZWZhXHUyMDI2XCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdGVkXCI6IFwiQ29uZWN0YWRvXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdFwiOiBcIkRlc2NvbmVjdGFyXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdC1kZXNjXCI6IFwiTyB0b2tlbiwgcHJvamV0b3MgZSBldGlxdWV0YXMgZW0gY2FjaGUgc2VyXHUwMEUzbyByZW1vdmlkb3MgZGVzdGUgZGlzcG9zaXRpdm8uXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdC1idG5cIjogXCJEZXNjb25lY3RhclwiLFxuICBcInNldHRpbmdzLmRlZmF1bHQtcHJvamVjdFwiOiBcIlByb2pldG8gcGFkclx1MDBFM29cIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3QtZGVzY1wiOiBcIlByb2pldG8gcGFyYSB0YXJlZmFzIGNyaWFkYXMgc2VtIGZpbHRybyBkZSBwcm9qZXRvICh2YXppbyA9IEluYm94KVwiLFxuICBcInNldHRpbmdzLnNlcnZlci11cmxcIjogXCJFbmRlcmVcdTAwRTdvIGRvIHNlcnZpZG9yXCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybC1kZXNjXCI6IFwiU2V1IHNlcnZpZG9yIE9wZW5Ub2RvIChleC4gdG9kby5leGFtcGxlLmNvbSlcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW5cIjogXCJUb2tlbiBBUElcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW4tZGVzY1wiOiBcIlRva2VuIGRlIGFjZXNzbyBjb21wbGV0byBlbSBDb25maWd1cmFcdTAwRTdcdTAwRjVlcyBcdTIxOTIgSW50ZWdyYVx1MDBFN1x1MDBGNWVzIFx1MjE5MiBUb2tlbnMgQVBJXCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdFwiOiBcIkNvbmV4XHUwMEUzb1wiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtZGVzY1wiOiBcIlRlc3RhciBhIGNvbmV4XHUwMEUzbyBlIGluaWNpYXIgYSBzaW5jcm9uaXphXHUwMEU3XHUwMEUzb1wiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtYnRuXCI6IFwiQ29uZWN0YXJcIixcbn07XG5cbmV4cG9ydCBjb25zdCB0ZW1wbGF0ZXM6IHR5cGVvZiBmclRlbXBsYXRlcyA9IHtcbiAgXCJzaG93LW1vcmVcIjogKG4pID0+IGBWZXIgbWFpcyAoJHtufSlgLFxuICBcInRhc2stY291bnRcIjogKG9wZW4sIGRvbmUpID0+IHtcbiAgICBsZXQgcyA9IGAke29wZW59IHRhcmVmYSR7b3BlbiAhPT0gMSA/IFwic1wiIDogXCJcIn1gO1xuICAgIGlmIChkb25lID4gMCkgcyArPSBgIFx1MDBCNyAke2RvbmV9IGNvbmNsdVx1MDBFRGRhJHtkb25lICE9PSAxID8gXCJzXCIgOiBcIlwifWA7XG4gICAgcmV0dXJuIHM7XG4gIH0sXG4gIFwicmVuZGVyLWVycm9yXCI6IChtc2cpID0+IGBFcnJvIGRlIHJlbmRlcml6YVx1MDBFN1x1MDBFM286ICR7bXNnfWAsXG4gIFwiZmlsdGVyLWVycm9yXCI6IChtc2cpID0+IGBFcnJvIGRlIGZpbHRybzogJHttc2d9YCxcbiAgXCJ0YXNrLWNyZWF0ZWRcIjogKHRpdGxlKSA9PiBgVGFyZWZhIGNyaWFkYTogJHt0aXRsZX1gLFxuICBcImNyZWF0ZS1mYWlsZWRcIjogKG1zZykgPT4gYEZhbGhhIGFvIGNyaWFyOiAke21zZ31gLFxuICBcImNvbm5lY3QtZmFpbGVkXCI6IChtc2cpID0+IGBGYWxoYSBuYSBjb25leFx1MDBFM286ICR7bXNnfWAsXG4gIFwic3luYy1mYWlsZWRcIjogKG1zZykgPT4gYE9wZW5Ub2RvIFNob3J0Y29kZXM6IGZhbGhhIG5hIGNvbmV4XHUwMEUzbyBcdTIwMTQgJHttc2d9YCxcbiAgXCJjb25uZWN0ZWRcIjogKHZlcnNpb24pID0+IGBDb25lY3RhZG8gYW8gT3BlblRvZG8gJHt2ZXJzaW9ufWAsXG4gIFwic2V0dGluZ3MuY29ubmVjdGVkLWRlc2NcIjogKHVybCwgdXNlciwgdmVyc2lvbikgPT5cbiAgICBgQ29uZWN0YWRvIGEgJHt1cmx9IGNvbW8gJHt1c2VyfSBcdTAwQjcgT3BlblRvZG8gJHt2ZXJzaW9ufWAsXG59O1xuIiwgImltcG9ydCB0eXBlIHsgc3RyaW5ncyBhcyBmclN0cmluZ3MsIHRlbXBsYXRlcyBhcyBmclRlbXBsYXRlcyB9IGZyb20gXCIuL2ZyXCI7XG5cbmV4cG9ydCBjb25zdCBzdHJpbmdzOiB0eXBlb2YgZnJTdHJpbmdzID0ge1xuICBcImxvYWRpbmdcIjogXCJZXHUwMEZDa2xlbml5b3JcdTIwMjZcIixcbiAgXCJlbXB0eVwiOiBcIkJ1IGZpbHRyZXlsZSBlXHUwMTVGbGVcdTAxNUZlbiBnXHUwMEY2cmV2IHlvay5cIixcbiAgXCJyZWZyZXNoXCI6IFwiWWVuaWxlXCIsXG4gIFwiYWRkLXRhc2tcIjogXCJHXHUwMEY2cmV2IGVrbGVcdTIwMjZcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0ZWRcIjogXCJCYVx1MDExRmxhbmRcdTAxMzFcIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0XCI6IFwiQmFcdTAxMUZsYW50XHUwMTMxeVx1MDEzMSBrZXNcIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0LWRlc2NcIjogXCJUb2tlbiwgXHUwMEY2bmJlbGxlXHUwMTFGZSBhbFx1MDEzMW5tXHUwMTMxXHUwMTVGIHByb2plbGVyIHZlIGV0aWtldGxlciBidSBjaWhhemRhbiBrYWxkXHUwMTMxclx1MDEzMWxhY2FrLlwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3QtYnRuXCI6IFwiQmFcdTAxMUZsYW50XHUwMTMxeVx1MDEzMSBrZXNcIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3RcIjogXCJWYXJzYXlcdTAxMzFsYW4gcHJvamVcIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3QtZGVzY1wiOiBcIlByb2plIGZpbHRyZXNpIG9sbWFkYW4gb2x1XHUwMTVGdHVydWxhbiBnXHUwMEY2cmV2bGVyIGlcdTAwRTdpbiBwcm9qZSAoYm9cdTAxNUYgPSBJbmJveClcIixcbiAgXCJzZXR0aW5ncy5zZXJ2ZXItdXJsXCI6IFwiU3VudWN1IGFkcmVzaVwiLFxuICBcInNldHRpbmdzLnNlcnZlci11cmwtZGVzY1wiOiBcIk9wZW5Ub2RvIHN1bnVjdW51eiAoXHUwMEY2ci4gdG9kby5leGFtcGxlLmNvbSlcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW5cIjogXCJBUEkgYW5haHRhclx1MDEzMVwiLFxuICBcInNldHRpbmdzLmFwaS10b2tlbi1kZXNjXCI6IFwiQXlhcmxhciBcdTIxOTIgRW50ZWdyYXN5b25sYXIgXHUyMTkyIEFQSSBhbmFodGFybGFyXHUwMTMxJ25kYW4gdGFtIGVyaVx1MDE1RmltIGFuYWh0YXJcdTAxMzFcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0XCI6IFwiQmFcdTAxMUZsYW50XHUwMTMxXCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdC1kZXNjXCI6IFwiQmFcdTAxMUZsYW50XHUwMTMxeVx1MDEzMSB0ZXN0IGV0IHZlIHNlbmtyb25pemFzeW9udSBiYVx1MDE1RmxhdFwiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtYnRuXCI6IFwiQmFcdTAxMUZsYW5cIixcbn07XG5cbmV4cG9ydCBjb25zdCB0ZW1wbGF0ZXM6IHR5cGVvZiBmclRlbXBsYXRlcyA9IHtcbiAgXCJzaG93LW1vcmVcIjogKG4pID0+IGBEYWhhIGZhemxhIGdcdTAwRjZzdGVyICgke259KWAsXG4gIFwidGFzay1jb3VudFwiOiAob3BlbiwgZG9uZSkgPT4ge1xuICAgIGxldCBzID0gYCR7b3Blbn0gZ1x1MDBGNnJldmA7XG4gICAgaWYgKGRvbmUgPiAwKSBzICs9IGAgXHUwMEI3ICR7ZG9uZX0gdGFtYW1sYW5kXHUwMTMxYDtcbiAgICByZXR1cm4gcztcbiAgfSxcbiAgXCJyZW5kZXItZXJyb3JcIjogKG1zZykgPT4gYEdcdTAwRjZyXHUwMEZDbnRcdTAwRkNsZW1lIGhhdGFzXHUwMTMxOiAke21zZ31gLFxuICBcImZpbHRlci1lcnJvclwiOiAobXNnKSA9PiBgRmlsdHJlIGhhdGFzXHUwMTMxOiAke21zZ31gLFxuICBcInRhc2stY3JlYXRlZFwiOiAodGl0bGUpID0+IGBHXHUwMEY2cmV2IG9sdVx1MDE1RnR1cnVsZHU6ICR7dGl0bGV9YCxcbiAgXCJjcmVhdGUtZmFpbGVkXCI6IChtc2cpID0+IGBPbHVcdTAxNUZ0dXJtYSBiYVx1MDE1RmFyXHUwMTMxc1x1MDEzMXo6ICR7bXNnfWAsXG4gIFwiY29ubmVjdC1mYWlsZWRcIjogKG1zZykgPT4gYEJhXHUwMTFGbGFudFx1MDEzMSBiYVx1MDE1RmFyXHUwMTMxc1x1MDEzMXo6ICR7bXNnfWAsXG4gIFwic3luYy1mYWlsZWRcIjogKG1zZykgPT4gYE9wZW5Ub2RvIFNob3J0Y29kZXM6IGJhXHUwMTFGbGFudFx1MDEzMSBiYVx1MDE1RmFyXHUwMTMxc1x1MDEzMXogXHUyMDE0ICR7bXNnfWAsXG4gIFwiY29ubmVjdGVkXCI6ICh2ZXJzaW9uKSA9PiBgT3BlblRvZG8gJHt2ZXJzaW9ufSBpbGUgYmFcdTAxMUZsYW5kXHUwMTMxYCxcbiAgXCJzZXR0aW5ncy5jb25uZWN0ZWQtZGVzY1wiOiAodXJsLCB1c2VyLCB2ZXJzaW9uKSA9PlxuICAgIGAke3VybH0gYWRyZXNpbmUgJHt1c2VyfSBvbGFyYWsgYmFcdTAxMUZsYW5kXHUwMTMxIFx1MDBCNyBPcGVuVG9kbyAke3ZlcnNpb259YCxcbn07XG4iLCAiaW1wb3J0IHR5cGUgeyBzdHJpbmdzIGFzIGZyU3RyaW5ncywgdGVtcGxhdGVzIGFzIGZyVGVtcGxhdGVzIH0gZnJvbSBcIi4vZnJcIjtcblxuZXhwb3J0IGNvbnN0IHN0cmluZ3M6IHR5cGVvZiBmclN0cmluZ3MgPSB7XG4gIFwibG9hZGluZ1wiOiBcIlx1MDQxN1x1MDQzMFx1MDQzM1x1MDQ0MFx1MDQ0M1x1MDQzN1x1MDQzQVx1MDQzMFx1MjAyNlwiLFxuICBcImVtcHR5XCI6IFwiXHUwNDFEXHUwNDM1XHUwNDQyIFx1MDQzN1x1MDQzMFx1MDQzNFx1MDQzMFx1MDQ0NywgXHUwNDQxXHUwNDNFXHUwNDNFXHUwNDQyXHUwNDMyXHUwNDM1XHUwNDQyXHUwNDQxXHUwNDQyXHUwNDMyXHUwNDQzXHUwNDRFXHUwNDQ5XHUwNDM4XHUwNDQ1IFx1MDQ0RFx1MDQ0Mlx1MDQzRVx1MDQzQ1x1MDQ0MyBcdTA0NDRcdTA0MzhcdTA0M0JcdTA0NENcdTA0NDJcdTA0NDBcdTA0NDMuXCIsXG4gIFwicmVmcmVzaFwiOiBcIlx1MDQxRVx1MDQzMVx1MDQzRFx1MDQzRVx1MDQzMlx1MDQzOFx1MDQ0Mlx1MDQ0Q1wiLFxuICBcImFkZC10YXNrXCI6IFwiXHUwNDE0XHUwNDNFXHUwNDMxXHUwNDMwXHUwNDMyXHUwNDM4XHUwNDQyXHUwNDRDIFx1MDQzN1x1MDQzMFx1MDQzNFx1MDQzMFx1MDQ0N1x1MDQ0M1x1MjAyNlwiLFxuICBcInNldHRpbmdzLmNvbm5lY3RlZFwiOiBcIlx1MDQxRlx1MDQzRVx1MDQzNFx1MDQzQVx1MDQzQlx1MDQ0RVx1MDQ0N1x1MDQzNVx1MDQzRFx1MDQzRVwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3RcIjogXCJcdTA0MUVcdTA0NDJcdTA0M0FcdTA0M0JcdTA0NEVcdTA0NDdcdTA0MzhcdTA0NDJcdTA0NENcdTA0NDFcdTA0NEZcIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0LWRlc2NcIjogXCJcdTA0MjJcdTA0M0VcdTA0M0FcdTA0MzVcdTA0M0QsIFx1MDQzQVx1MDQ0RFx1MDQ0OFx1MDQzOFx1MDQ0MFx1MDQzRVx1MDQzMlx1MDQzMFx1MDQzRFx1MDQzRFx1MDQ0Qlx1MDQzNSBcdTA0M0ZcdTA0NDBcdTA0M0VcdTA0MzVcdTA0M0FcdTA0NDJcdTA0NEIgXHUwNDM4IFx1MDQzQ1x1MDQzNVx1MDQ0Mlx1MDQzQVx1MDQzOCBcdTA0MzFcdTA0NDNcdTA0MzRcdTA0NDNcdTA0NDIgXHUwNDQzXHUwNDM0XHUwNDMwXHUwNDNCXHUwNDM1XHUwNDNEXHUwNDRCIFx1MDQ0MSBcdTA0NERcdTA0NDJcdTA0M0VcdTA0MzNcdTA0M0UgXHUwNDQzXHUwNDQxXHUwNDQyXHUwNDQwXHUwNDNFXHUwNDM5XHUwNDQxXHUwNDQyXHUwNDMyXHUwNDMwLlwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3QtYnRuXCI6IFwiXHUwNDFFXHUwNDQyXHUwNDNBXHUwNDNCXHUwNDRFXHUwNDQ3XHUwNDM4XHUwNDQyXHUwNDRDXCIsXG4gIFwic2V0dGluZ3MuZGVmYXVsdC1wcm9qZWN0XCI6IFwiXHUwNDFGXHUwNDQwXHUwNDNFXHUwNDM1XHUwNDNBXHUwNDQyIFx1MDQzRlx1MDQzRSBcdTA0NDNcdTA0M0NcdTA0M0VcdTA0M0JcdTA0NDdcdTA0MzBcdTA0M0RcdTA0MzhcdTA0NEVcIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3QtZGVzY1wiOiBcIlx1MDQxRlx1MDQ0MFx1MDQzRVx1MDQzNVx1MDQzQVx1MDQ0MiBcdTA0MzRcdTA0M0JcdTA0NEYgXHUwNDM3XHUwNDMwXHUwNDM0XHUwNDMwXHUwNDQ3LCBcdTA0NDFcdTA0M0VcdTA0MzdcdTA0MzRcdTA0MzBcdTA0M0RcdTA0M0RcdTA0NEJcdTA0NDUgXHUwNDMxXHUwNDM1XHUwNDM3IFx1MDQ0NFx1MDQzOFx1MDQzQlx1MDQ0Q1x1MDQ0Mlx1MDQ0MFx1MDQzMCBcdTA0M0ZcdTA0NDBcdTA0M0VcdTA0MzVcdTA0M0FcdTA0NDJcdTA0MzAgKFx1MDQzRlx1MDQ0M1x1MDQ0MVx1MDQ0Mlx1MDQzRSA9IEluYm94KVwiLFxuICBcInNldHRpbmdzLnNlcnZlci11cmxcIjogXCJcdTA0MTBcdTA0MzRcdTA0NDBcdTA0MzVcdTA0NDEgXHUwNDQxXHUwNDM1XHUwNDQwXHUwNDMyXHUwNDM1XHUwNDQwXHUwNDMwXCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybC1kZXNjXCI6IFwiXHUwNDEyXHUwNDMwXHUwNDQ4IFx1MDQ0MVx1MDQzNVx1MDQ0MFx1MDQzMlx1MDQzNVx1MDQ0MCBPcGVuVG9kbyAoXHUwNDNEXHUwNDMwXHUwNDNGXHUwNDQwLiB0b2RvLmV4YW1wbGUuY29tKVwiLFxuICBcInNldHRpbmdzLmFwaS10b2tlblwiOiBcIkFQSS1cdTA0NDJcdTA0M0VcdTA0M0FcdTA0MzVcdTA0M0RcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW4tZGVzY1wiOiBcIlx1MDQyMlx1MDQzRVx1MDQzQVx1MDQzNVx1MDQzRCBcdTA0M0ZcdTA0M0VcdTA0M0JcdTA0M0RcdTA0M0VcdTA0MzNcdTA0M0UgXHUwNDM0XHUwNDNFXHUwNDQxXHUwNDQyXHUwNDQzXHUwNDNGXHUwNDMwIFx1MDQzOFx1MDQzNyBcdTA0MURcdTA0MzBcdTA0NDFcdTA0NDJcdTA0NDBcdTA0M0VcdTA0MzlcdTA0M0FcdTA0MzggXHUyMTkyIFx1MDQxOFx1MDQzRFx1MDQ0Mlx1MDQzNVx1MDQzM1x1MDQ0MFx1MDQzMFx1MDQ0Nlx1MDQzOFx1MDQzOCBcdTIxOTIgQVBJLVx1MDQ0Mlx1MDQzRVx1MDQzQVx1MDQzNVx1MDQzRFx1MDQ0QlwiLFxuICBcInNldHRpbmdzLmNvbm5lY3RcIjogXCJcdTA0MUZcdTA0M0VcdTA0MzRcdTA0M0FcdTA0M0JcdTA0NEVcdTA0NDdcdTA0MzVcdTA0M0RcdTA0MzhcdTA0MzVcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0LWRlc2NcIjogXCJcdTA0MUZcdTA0NDBcdTA0M0VcdTA0MzJcdTA0MzVcdTA0NDBcdTA0MzhcdTA0NDJcdTA0NEMgXHUwNDNGXHUwNDNFXHUwNDM0XHUwNDNBXHUwNDNCXHUwNDRFXHUwNDQ3XHUwNDM1XHUwNDNEXHUwNDM4XHUwNDM1IFx1MDQzOCBcdTA0MzdcdTA0MzBcdTA0M0ZcdTA0NDNcdTA0NDFcdTA0NDJcdTA0MzhcdTA0NDJcdTA0NEMgXHUwNDQxXHUwNDM4XHUwNDNEXHUwNDQ1XHUwNDQwXHUwNDNFXHUwNDNEXHUwNDM4XHUwNDM3XHUwNDMwXHUwNDQ2XHUwNDM4XHUwNDRFXCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdC1idG5cIjogXCJcdTA0MUZcdTA0M0VcdTA0MzRcdTA0M0FcdTA0M0JcdTA0NEVcdTA0NDdcdTA0MzhcdTA0NDJcdTA0NENcIixcbn07XG5cbmV4cG9ydCBjb25zdCB0ZW1wbGF0ZXM6IHR5cGVvZiBmclRlbXBsYXRlcyA9IHtcbiAgXCJzaG93LW1vcmVcIjogKG4pID0+IGBcdTA0MUZcdTA0M0VcdTA0M0FcdTA0MzBcdTA0MzdcdTA0MzBcdTA0NDJcdTA0NEMgXHUwNDM1XHUwNDQ5XHUwNDUxICgke259KWAsXG4gIFwidGFzay1jb3VudFwiOiAob3BlbiwgZG9uZSkgPT4ge1xuICAgIGxldCBzOiBzdHJpbmc7XG4gICAgY29uc3QgbzEwID0gb3BlbiAlIDEwLCBvMTAwID0gb3BlbiAlIDEwMDtcbiAgICBpZiAobzEwID09PSAxICYmIG8xMDAgIT09IDExKSBzID0gYCR7b3Blbn0gXHUwNDM3XHUwNDMwXHUwNDM0XHUwNDMwXHUwNDQ3XHUwNDMwYDtcbiAgICBlbHNlIGlmIChvMTAgPj0gMiAmJiBvMTAgPD0gNCAmJiAobzEwMCA8IDEyIHx8IG8xMDAgPiAxNCkpIHMgPSBgJHtvcGVufSBcdTA0MzdcdTA0MzBcdTA0MzRcdTA0MzBcdTA0NDdcdTA0MzhgO1xuICAgIGVsc2UgcyA9IGAke29wZW59IFx1MDQzN1x1MDQzMFx1MDQzNFx1MDQzMFx1MDQ0N2A7XG4gICAgaWYgKGRvbmUgPiAwKSB7XG4gICAgICBjb25zdCBkMTAgPSBkb25lICUgMTAsIGQxMDAgPSBkb25lICUgMTAwO1xuICAgICAgaWYgKGQxMCA9PT0gMSAmJiBkMTAwICE9PSAxMSkgcyArPSBgIFx1MDBCNyAke2RvbmV9IFx1MDQzN1x1MDQzMFx1MDQzMlx1MDQzNVx1MDQ0MFx1MDQ0OFx1MDQzNVx1MDQzRFx1MDQzMGA7XG4gICAgICBlbHNlIGlmIChkMTAgPj0gMiAmJiBkMTAgPD0gNCAmJiAoZDEwMCA8IDEyIHx8IGQxMDAgPiAxNCkpIHMgKz0gYCBcdTAwQjcgJHtkb25lfSBcdTA0MzdcdTA0MzBcdTA0MzJcdTA0MzVcdTA0NDBcdTA0NDhcdTA0MzVcdTA0M0RcdTA0NEJgO1xuICAgICAgZWxzZSBzICs9IGAgXHUwMEI3ICR7ZG9uZX0gXHUwNDM3XHUwNDMwXHUwNDMyXHUwNDM1XHUwNDQwXHUwNDQ4XHUwNDM1XHUwNDNEXHUwNDNFYDtcbiAgICB9XG4gICAgcmV0dXJuIHM7XG4gIH0sXG4gIFwicmVuZGVyLWVycm9yXCI6IChtc2cpID0+IGBcdTA0MUVcdTA0NDhcdTA0MzhcdTA0MzFcdTA0M0FcdTA0MzAgXHUwNDNFXHUwNDQyXHUwNDNFXHUwNDMxXHUwNDQwXHUwNDMwXHUwNDM2XHUwNDM1XHUwNDNEXHUwNDM4XHUwNDRGOiAke21zZ31gLFxuICBcImZpbHRlci1lcnJvclwiOiAobXNnKSA9PiBgXHUwNDFFXHUwNDQ4XHUwNDM4XHUwNDMxXHUwNDNBXHUwNDMwIFx1MDQ0NFx1MDQzOFx1MDQzQlx1MDQ0Q1x1MDQ0Mlx1MDQ0MFx1MDQzMDogJHttc2d9YCxcbiAgXCJ0YXNrLWNyZWF0ZWRcIjogKHRpdGxlKSA9PiBgXHUwNDE3XHUwNDMwXHUwNDM0XHUwNDMwXHUwNDQ3XHUwNDMwIFx1MDQ0MVx1MDQzRVx1MDQzN1x1MDQzNFx1MDQzMFx1MDQzRFx1MDQzMDogJHt0aXRsZX1gLFxuICBcImNyZWF0ZS1mYWlsZWRcIjogKG1zZykgPT4gYFx1MDQxRFx1MDQzNSBcdTA0NDNcdTA0MzRcdTA0MzBcdTA0M0JcdTA0M0VcdTA0NDFcdTA0NEMgXHUwNDQxXHUwNDNFXHUwNDM3XHUwNDM0XHUwNDMwXHUwNDQyXHUwNDRDOiAke21zZ31gLFxuICBcImNvbm5lY3QtZmFpbGVkXCI6IChtc2cpID0+IGBcdTA0MURcdTA0MzUgXHUwNDQzXHUwNDM0XHUwNDMwXHUwNDNCXHUwNDNFXHUwNDQxXHUwNDRDIFx1MDQzRlx1MDQzRVx1MDQzNFx1MDQzQVx1MDQzQlx1MDQ0RVx1MDQ0N1x1MDQzOFx1MDQ0Mlx1MDQ0Q1x1MDQ0MVx1MDQ0RjogJHttc2d9YCxcbiAgXCJzeW5jLWZhaWxlZFwiOiAobXNnKSA9PiBgT3BlblRvZG8gU2hvcnRjb2RlczogXHUwNDNEXHUwNDM1IFx1MDQ0M1x1MDQzNFx1MDQzMFx1MDQzQlx1MDQzRVx1MDQ0MVx1MDQ0QyBcdTA0M0ZcdTA0M0VcdTA0MzRcdTA0M0FcdTA0M0JcdTA0NEVcdTA0NDdcdTA0MzhcdTA0NDJcdTA0NENcdTA0NDFcdTA0NEYgXHUyMDE0ICR7bXNnfWAsXG4gIFwiY29ubmVjdGVkXCI6ICh2ZXJzaW9uKSA9PiBgXHUwNDFGXHUwNDNFXHUwNDM0XHUwNDNBXHUwNDNCXHUwNDRFXHUwNDQ3XHUwNDM1XHUwNDNEXHUwNDNFIFx1MDQzQSBPcGVuVG9kbyAke3ZlcnNpb259YCxcbiAgXCJzZXR0aW5ncy5jb25uZWN0ZWQtZGVzY1wiOiAodXJsLCB1c2VyLCB2ZXJzaW9uKSA9PlxuICAgIGBcdTA0MUZcdTA0M0VcdTA0MzRcdTA0M0FcdTA0M0JcdTA0NEVcdTA0NDdcdTA0MzVcdTA0M0RcdTA0M0UgXHUwNDNBICR7dXJsfSBcdTA0M0FcdTA0MzBcdTA0M0EgJHt1c2VyfSBcdTAwQjcgT3BlblRvZG8gJHt2ZXJzaW9ufWAsXG59O1xuIiwgImltcG9ydCB0eXBlIHsgc3RyaW5ncyBhcyBmclN0cmluZ3MsIHRlbXBsYXRlcyBhcyBmclRlbXBsYXRlcyB9IGZyb20gXCIuL2ZyXCI7XG5cbmV4cG9ydCBjb25zdCBzdHJpbmdzOiB0eXBlb2YgZnJTdHJpbmdzID0ge1xuICBcImxvYWRpbmdcIjogXCJTZSBcdTAwRUVuY2FyY1x1MDEwM1x1MjAyNlwiLFxuICBcImVtcHR5XCI6IFwiTmljaW8gc2FyY2luXHUwMTAzIG51IGNvcmVzcHVuZGUgYWNlc3R1aSBmaWx0cnUuXCIsXG4gIFwicmVmcmVzaFwiOiBcIlJlXHUwMEVFbXByb3NwXHUwMTAzdGFyZVwiLFxuICBcImFkZC10YXNrXCI6IFwiQWRhdWdcdTAxMDMgbyBzYXJjaW5cdTAxMDNcdTIwMjZcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0ZWRcIjogXCJDb25lY3RhdFwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3RcIjogXCJEZWNvbmVjdGFyZVwiLFxuICBcInNldHRpbmdzLmRpc2Nvbm5lY3QtZGVzY1wiOiBcIlRva2VudWwsIHByb2llY3RlbGUgXHUwMjE5aSBldGljaGV0ZWxlIGRpbiBjYWNoZSB2b3IgZmkgXHUwMjE5dGVyc2UgZGUgcGUgYWNlc3QgZGlzcG96aXRpdi5cIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0LWJ0blwiOiBcIkRlY29uZWN0ZWF6XHUwMTAzXCIsXG4gIFwic2V0dGluZ3MuZGVmYXVsdC1wcm9qZWN0XCI6IFwiUHJvaWVjdCBpbXBsaWNpdFwiLFxuICBcInNldHRpbmdzLmRlZmF1bHQtcHJvamVjdC1kZXNjXCI6IFwiUHJvaWVjdCBwZW50cnUgc2FyY2luaWxlIGNyZWF0ZSBmXHUwMTAzclx1MDEwMyBmaWx0cnUgZGUgcHJvaWVjdCAoZ29sID0gSW5ib3gpXCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybFwiOiBcIkFkcmVzYSBzZXJ2ZXJ1bHVpXCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybC1kZXNjXCI6IFwiU2VydmVydWwgZHVtbmVhdm9hc3RyXHUwMTAzIE9wZW5Ub2RvIChleC4gdG9kby5leGFtcGxlLmNvbSlcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW5cIjogXCJUb2tlbiBBUElcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW4tZGVzY1wiOiBcIlRva2VuIGRlIGFjY2VzIGNvbXBsZXQgZGluIFNldFx1MDEwM3JpIFx1MjE5MiBJbnRlZ3JcdTAxMDNyaSBcdTIxOTIgVG9rZW51cmkgQVBJXCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdFwiOiBcIkNvbmVjdGFyZVwiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtZGVzY1wiOiBcIlRlc3RlYXpcdTAxMDMgY29uZXhpdW5lYSBcdTAyMTlpIHBvcm5lXHUwMjE5dGUgc2luY3Jvbml6YXJlYVwiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtYnRuXCI6IFwiQ29uZWN0ZWF6XHUwMTAzXCIsXG59O1xuXG5leHBvcnQgY29uc3QgdGVtcGxhdGVzOiB0eXBlb2YgZnJUZW1wbGF0ZXMgPSB7XG4gIFwic2hvdy1tb3JlXCI6IChuKSA9PiBgQXJhdFx1MDEwMyBtYWkgbXVsdGUgKCR7bn0pYCxcbiAgXCJ0YXNrLWNvdW50XCI6IChvcGVuLCBkb25lKSA9PiB7XG4gICAgbGV0IHM6IHN0cmluZztcbiAgICBpZiAob3BlbiA9PT0gMSkgcyA9IGAke29wZW59IHNhcmNpblx1MDEwM2A7XG4gICAgZWxzZSBpZiAob3BlbiA9PT0gMCB8fCAob3BlbiAlIDEwMCA+IDEgJiYgb3BlbiAlIDEwMCA8IDIwKSkgcyA9IGAke29wZW59IHNhcmNpbmlgO1xuICAgIGVsc2UgcyA9IGAke29wZW59IGRlIHNhcmNpbmlgO1xuICAgIGlmIChkb25lID4gMCkge1xuICAgICAgaWYgKGRvbmUgPT09IDEpIHMgKz0gYCBcdTAwQjcgJHtkb25lfSBmaW5hbGl6YXRcdTAxMDNgO1xuICAgICAgZWxzZSBzICs9IGAgXHUwMEI3ICR7ZG9uZX0gZmluYWxpemF0ZWA7XG4gICAgfVxuICAgIHJldHVybiBzO1xuICB9LFxuICBcInJlbmRlci1lcnJvclwiOiAobXNnKSA9PiBgRXJvYXJlIGRlIGFmaVx1MDIxOWFyZTogJHttc2d9YCxcbiAgXCJmaWx0ZXItZXJyb3JcIjogKG1zZykgPT4gYEVyb2FyZSBkZSBmaWx0cnU6ICR7bXNnfWAsXG4gIFwidGFzay1jcmVhdGVkXCI6ICh0aXRsZSkgPT4gYFNhcmNpblx1MDEwMyBjcmVhdFx1MDEwMzogJHt0aXRsZX1gLFxuICBcImNyZWF0ZS1mYWlsZWRcIjogKG1zZykgPT4gYENyZWFyZSBlXHUwMjE5dWF0XHUwMTAzOiAke21zZ31gLFxuICBcImNvbm5lY3QtZmFpbGVkXCI6IChtc2cpID0+IGBDb25leGl1bmUgZVx1MDIxOXVhdFx1MDEwMzogJHttc2d9YCxcbiAgXCJzeW5jLWZhaWxlZFwiOiAobXNnKSA9PiBgT3BlblRvZG8gU2hvcnRjb2RlczogY29uZXhpdW5lIGVcdTAyMTl1YXRcdTAxMDMgXHUyMDE0ICR7bXNnfWAsXG4gIFwiY29ubmVjdGVkXCI6ICh2ZXJzaW9uKSA9PiBgQ29uZWN0YXQgbGEgT3BlblRvZG8gJHt2ZXJzaW9ufWAsXG4gIFwic2V0dGluZ3MuY29ubmVjdGVkLWRlc2NcIjogKHVybCwgdXNlciwgdmVyc2lvbikgPT5cbiAgICBgQ29uZWN0YXQgbGEgJHt1cmx9IGNhICR7dXNlcn0gXHUwMEI3IE9wZW5Ub2RvICR7dmVyc2lvbn1gLFxufTtcbiIsICJpbXBvcnQgdHlwZSB7IHN0cmluZ3MgYXMgZnJTdHJpbmdzLCB0ZW1wbGF0ZXMgYXMgZnJUZW1wbGF0ZXMgfSBmcm9tIFwiLi9mclwiO1xuXG5leHBvcnQgY29uc3Qgc3RyaW5nczogdHlwZW9mIGZyU3RyaW5ncyA9IHtcbiAgXCJsb2FkaW5nXCI6IFwiXHU4QUFEXHUzMDdGXHU4RkJDXHUzMDdGXHU0RTJEXHUyMDI2XCIsXG4gIFwiZW1wdHlcIjogXCJcdTMwNTNcdTMwNkVcdTMwRDVcdTMwQTNcdTMwRUJcdTMwQkZcdTMwRkNcdTMwNkJcdTRFMDBcdTgxRjRcdTMwNTlcdTMwOEJcdTMwQkZcdTMwQjlcdTMwQUZcdTMwNkZcdTMwNDJcdTMwOEFcdTMwN0VcdTMwNUJcdTMwOTNcdTMwMDJcIixcbiAgXCJyZWZyZXNoXCI6IFwiXHU2NkY0XHU2NUIwXCIsXG4gIFwiYWRkLXRhc2tcIjogXCJcdTMwQkZcdTMwQjlcdTMwQUZcdTMwOTJcdThGRkRcdTUyQTBcdTIwMjZcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0ZWRcIjogXCJcdTYzQTVcdTdEOUFcdTZFMDhcdTMwN0ZcIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0XCI6IFwiXHU1MjA3XHU2NUFEXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdC1kZXNjXCI6IFwiXHUzMEM4XHUzMEZDXHUzMEFGXHUzMEYzXHUzMDAxXHUzMEFEXHUzMEUzXHUzMEMzXHUzMEI3XHUzMEU1XHUzMDU1XHUzMDhDXHUzMDVGXHUzMEQ3XHUzMEVEXHUzMEI4XHUzMEE3XHUzMEFGXHUzMEM4XHUzMDY4XHUzMEU5XHUzMEQ5XHUzMEVCXHUzMDRDXHUzMDUzXHUzMDZFXHUzMEM3XHUzMEQwXHUzMEE0XHUzMEI5XHUzMDRCXHUzMDg5XHU1MjRBXHU5NjY0XHUzMDU1XHUzMDhDXHUzMDdFXHUzMDU5XHUzMDAyXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdC1idG5cIjogXCJcdTUyMDdcdTY1QURcdTMwNTlcdTMwOEJcIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3RcIjogXCJcdTMwQzdcdTMwRDVcdTMwQTlcdTMwRUJcdTMwQzhcdTMwRDdcdTMwRURcdTMwQjhcdTMwQTdcdTMwQUZcdTMwQzhcIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3QtZGVzY1wiOiBcIlx1MzBEN1x1MzBFRFx1MzBCOFx1MzBBN1x1MzBBRlx1MzBDOFx1MzBENVx1MzBBM1x1MzBFQlx1MzBCRlx1MzBGQ1x1MzA2QVx1MzA1N1x1MzA2N1x1NEY1Q1x1NjIxMFx1MzA1NVx1MzA4Q1x1MzA1Rlx1MzBCRlx1MzBCOVx1MzBBRlx1NzUyOFx1MzA2RVx1MzBEN1x1MzBFRFx1MzBCOFx1MzBBN1x1MzBBRlx1MzBDOFx1RkYwOFx1N0E3QSA9IEluYm94XHVGRjA5XCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybFwiOiBcIlx1MzBCNVx1MzBGQ1x1MzBEMFx1MzBGQ1x1MzBBMlx1MzBDOVx1MzBFQ1x1MzBCOVwiLFxuICBcInNldHRpbmdzLnNlcnZlci11cmwtZGVzY1wiOiBcIk9wZW5Ub2RvXHUzMEI1XHUzMEZDXHUzMEQwXHUzMEZDXHVGRjA4XHU0RjhCXHVGRjFBdG9kby5leGFtcGxlLmNvbVx1RkYwOVwiLFxuICBcInNldHRpbmdzLmFwaS10b2tlblwiOiBcIkFQSVx1MzBDOFx1MzBGQ1x1MzBBRlx1MzBGM1wiLFxuICBcInNldHRpbmdzLmFwaS10b2tlbi1kZXNjXCI6IFwiXHU4QTJEXHU1QjlBIFx1MjE5MiBcdTkwMjNcdTY0M0EgXHUyMTkyIEFQSVx1MzBDOFx1MzBGQ1x1MzBBRlx1MzBGM1x1MzA0Qlx1MzA4OVx1MzBENVx1MzBFQlx1MzBBMlx1MzBBRlx1MzBCQlx1MzBCOVx1MzBDOFx1MzBGQ1x1MzBBRlx1MzBGM1x1MzA5Mlx1NTNENlx1NUY5N1wiLFxuICBcInNldHRpbmdzLmNvbm5lY3RcIjogXCJcdTYzQTVcdTdEOUFcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0LWRlc2NcIjogXCJcdTYzQTVcdTdEOUFcdTMwOTJcdTMwQzZcdTMwQjlcdTMwQzhcdTMwNTdcdTMwNjZcdTU0MENcdTY3MUZcdTMwOTJcdTk1OEJcdTU5Q0JcdTMwNTlcdTMwOEJcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0LWJ0blwiOiBcIlx1NjNBNVx1N0Q5QVx1MzA1OVx1MzA4QlwiLFxufTtcblxuZXhwb3J0IGNvbnN0IHRlbXBsYXRlczogdHlwZW9mIGZyVGVtcGxhdGVzID0ge1xuICBcInNob3ctbW9yZVwiOiAobikgPT4gYFx1MzA1NVx1MzA4OVx1MzA2Qlx1ODg2OFx1NzkzQVx1RkYwOCR7bn1cdUZGMDlgLFxuICBcInRhc2stY291bnRcIjogKG9wZW4sIGRvbmUpID0+IHtcbiAgICBsZXQgcyA9IGAke29wZW59XHU0RUY2XHUzMDZFXHUzMEJGXHUzMEI5XHUzMEFGYDtcbiAgICBpZiAoZG9uZSA+IDApIHMgKz0gYCBcdTAwQjcgJHtkb25lfVx1NEVGNlx1NUI4Q1x1NEU4NmA7XG4gICAgcmV0dXJuIHM7XG4gIH0sXG4gIFwicmVuZGVyLWVycm9yXCI6IChtc2cpID0+IGBcdTg4NjhcdTc5M0FcdTMwQThcdTMwRTlcdTMwRkNcdUZGMUEke21zZ31gLFxuICBcImZpbHRlci1lcnJvclwiOiAobXNnKSA9PiBgXHUzMEQ1XHUzMEEzXHUzMEVCXHUzMEJGXHUzMEZDXHUzMEE4XHUzMEU5XHUzMEZDXHVGRjFBJHttc2d9YCxcbiAgXCJ0YXNrLWNyZWF0ZWRcIjogKHRpdGxlKSA9PiBgXHUzMEJGXHUzMEI5XHUzMEFGXHUzMDkyXHU0RjVDXHU2MjEwXHUzMDU3XHUzMDdFXHUzMDU3XHUzMDVGXHVGRjFBJHt0aXRsZX1gLFxuICBcImNyZWF0ZS1mYWlsZWRcIjogKG1zZykgPT4gYFx1NEY1Q1x1NjIxMFx1MzA2Qlx1NTkzMVx1NjU1N1x1MzA1N1x1MzA3RVx1MzA1N1x1MzA1Rlx1RkYxQSR7bXNnfWAsXG4gIFwiY29ubmVjdC1mYWlsZWRcIjogKG1zZykgPT4gYFx1NjNBNVx1N0Q5QVx1MzA2Qlx1NTkzMVx1NjU1N1x1MzA1N1x1MzA3RVx1MzA1N1x1MzA1Rlx1RkYxQSR7bXNnfWAsXG4gIFwic3luYy1mYWlsZWRcIjogKG1zZykgPT4gYE9wZW5Ub2RvIFNob3J0Y29kZXNcdUZGMUFcdTYzQTVcdTdEOUFcdTMwNkJcdTU5MzFcdTY1NTdcdTMwNTdcdTMwN0VcdTMwNTdcdTMwNUYgXHUyMDE0ICR7bXNnfWAsXG4gIFwiY29ubmVjdGVkXCI6ICh2ZXJzaW9uKSA9PiBgT3BlblRvZG8gJHt2ZXJzaW9ufSBcdTMwNkJcdTYzQTVcdTdEOUFcdTMwNTdcdTMwN0VcdTMwNTdcdTMwNUZgLFxuICBcInNldHRpbmdzLmNvbm5lY3RlZC1kZXNjXCI6ICh1cmwsIHVzZXIsIHZlcnNpb24pID0+XG4gICAgYCR7dXJsfSBcdTMwNkIgJHt1c2VyfSBcdTMwNjhcdTMwNTdcdTMwNjZcdTYzQTVcdTdEOUFcdTZFMDhcdTMwN0YgXHUwMEI3IE9wZW5Ub2RvICR7dmVyc2lvbn1gLFxufTtcbiIsICJpbXBvcnQgdHlwZSB7IHN0cmluZ3MgYXMgZnJTdHJpbmdzLCB0ZW1wbGF0ZXMgYXMgZnJUZW1wbGF0ZXMgfSBmcm9tIFwiLi9mclwiO1xuXG5leHBvcnQgY29uc3Qgc3RyaW5nczogdHlwZW9mIGZyU3RyaW5ncyA9IHtcbiAgXCJsb2FkaW5nXCI6IFwiXHU4RjA5XHU1MTY1XHU0RTJEXHUyMDI2XCIsXG4gIFwiZW1wdHlcIjogXCJcdTZDOTJcdTY3MDlcdTdCMjZcdTU0MDhcdTZCNjRcdTdCRTlcdTkwNzhcdTY4OURcdTRFRjZcdTc2ODRcdTRFRkJcdTUyRDlcdTMwMDJcIixcbiAgXCJyZWZyZXNoXCI6IFwiXHU5MUNEXHU2NUIwXHU2NTc0XHU3NDA2XCIsXG4gIFwiYWRkLXRhc2tcIjogXCJcdTY1QjBcdTU4OUVcdTRFRkJcdTUyRDlcdTIwMjZcIixcbiAgXCJzZXR0aW5ncy5jb25uZWN0ZWRcIjogXCJcdTVERjJcdTkwMjNcdTdEREFcIixcbiAgXCJzZXR0aW5ncy5kaXNjb25uZWN0XCI6IFwiXHU0RTJEXHU2NUI3XHU5MDIzXHU3RERBXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdC1kZXNjXCI6IFwiXHU2QjBBXHU2NzU2XHUzMDAxXHU1RkVCXHU1M0Q2XHU3Njg0XHU1QzA4XHU2ODQ4XHU1NDhDXHU2QTE5XHU3QzY0XHU1QzA3XHU1RjlFXHU2QjY0XHU4OEREXHU3RjZFXHU0RTJEXHU3OUZCXHU5NjY0XHUzMDAyXCIsXG4gIFwic2V0dGluZ3MuZGlzY29ubmVjdC1idG5cIjogXCJcdTRFMkRcdTY1QjdcdTkwMjNcdTdEREFcIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3RcIjogXCJcdTk4MTBcdThBMkRcdTVDMDhcdTY4NDhcIixcbiAgXCJzZXR0aW5ncy5kZWZhdWx0LXByb2plY3QtZGVzY1wiOiBcIlx1NjcyQVx1NjMwN1x1NUI5QVx1NUMwOFx1Njg0OFx1N0JFOVx1OTA3OFx1NjY0Mlx1NUVGQVx1N0FDQlx1NEVGQlx1NTJEOVx1NjI0MFx1NzUyOFx1NzY4NFx1NUMwOFx1Njg0OFx1RkYwOFx1N0E3QVx1NzY3RCA9IEluYm94XHVGRjA5XCIsXG4gIFwic2V0dGluZ3Muc2VydmVyLXVybFwiOiBcIlx1NEYzQVx1NjcwRFx1NTY2OFx1NEY0RFx1NTc0MFwiLFxuICBcInNldHRpbmdzLnNlcnZlci11cmwtZGVzY1wiOiBcIlx1NjBBOFx1NzY4NCBPcGVuVG9kbyBcdTRGM0FcdTY3MERcdTU2NjhcdUZGMDhcdTRGOEJcdTU5ODIgdG9kby5leGFtcGxlLmNvbVx1RkYwOVwiLFxuICBcInNldHRpbmdzLmFwaS10b2tlblwiOiBcIkFQSSBcdTZCMEFcdTY3NTZcIixcbiAgXCJzZXR0aW5ncy5hcGktdG9rZW4tZGVzY1wiOiBcIlx1NUY5RVx1OEEyRFx1NUI5QSBcdTIxOTIgXHU2NTc0XHU1NDA4IFx1MjE5MiBBUEkgXHU2QjBBXHU2NzU2XHU1M0Q2XHU1Rjk3XHU1QjhDXHU2NTc0XHU1QjU4XHU1M0Q2XHU2QjBBXHU2NzU2XCIsXG4gIFwic2V0dGluZ3MuY29ubmVjdFwiOiBcIlx1OTAyM1x1N0REQVwiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtZGVzY1wiOiBcIlx1NkUyQ1x1OEE2Nlx1OTAyM1x1N0REQVx1NEUyNlx1OTU4Qlx1NTlDQlx1NTQwQ1x1NkI2NVwiLFxuICBcInNldHRpbmdzLmNvbm5lY3QtYnRuXCI6IFwiXHU5MDIzXHU3RERBXCIsXG59O1xuXG5leHBvcnQgY29uc3QgdGVtcGxhdGVzOiB0eXBlb2YgZnJUZW1wbGF0ZXMgPSB7XG4gIFwic2hvdy1tb3JlXCI6IChuKSA9PiBgXHU5ODZGXHU3OTNBXHU2NkY0XHU1OTFBXHVGRjA4JHtufVx1RkYwOWAsXG4gIFwidGFzay1jb3VudFwiOiAob3BlbiwgZG9uZSkgPT4ge1xuICAgIGxldCBzID0gYCR7b3Blbn0gXHU1MDBCXHU0RUZCXHU1MkQ5YDtcbiAgICBpZiAoZG9uZSA+IDApIHMgKz0gYCBcdTAwQjcgJHtkb25lfSBcdTUwMEJcdTVERjJcdTVCOENcdTYyMTBgO1xuICAgIHJldHVybiBzO1xuICB9LFxuICBcInJlbmRlci1lcnJvclwiOiAobXNnKSA9PiBgXHU5ODZGXHU3OTNBXHU5MzJGXHU4QUE0XHVGRjFBJHttc2d9YCxcbiAgXCJmaWx0ZXItZXJyb3JcIjogKG1zZykgPT4gYFx1N0JFOVx1OTA3OFx1OTMyRlx1OEFBNFx1RkYxQSR7bXNnfWAsXG4gIFwidGFzay1jcmVhdGVkXCI6ICh0aXRsZSkgPT4gYFx1NURGMlx1NUVGQVx1N0FDQlx1NEVGQlx1NTJEOVx1RkYxQSR7dGl0bGV9YCxcbiAgXCJjcmVhdGUtZmFpbGVkXCI6IChtc2cpID0+IGBcdTVFRkFcdTdBQ0JcdTU5MzFcdTY1NTdcdUZGMUEke21zZ31gLFxuICBcImNvbm5lY3QtZmFpbGVkXCI6IChtc2cpID0+IGBcdTkwMjNcdTdEREFcdTU5MzFcdTY1NTdcdUZGMUEke21zZ31gLFxuICBcInN5bmMtZmFpbGVkXCI6IChtc2cpID0+IGBPcGVuVG9kbyBTaG9ydGNvZGVzXHVGRjFBXHU5MDIzXHU3RERBXHU1OTMxXHU2NTU3IFx1MjAxNCAke21zZ31gLFxuICBcImNvbm5lY3RlZFwiOiAodmVyc2lvbikgPT4gYFx1NURGMlx1OTAyM1x1N0REQVx1ODFGMyBPcGVuVG9kbyAke3ZlcnNpb259YCxcbiAgXCJzZXR0aW5ncy5jb25uZWN0ZWQtZGVzY1wiOiAodXJsLCB1c2VyLCB2ZXJzaW9uKSA9PlxuICAgIGBcdTVERjJcdTkwMjNcdTdEREFcdTgxRjMgJHt1cmx9XHVGRjBDXHU0RjdGXHU3NTI4XHU4MDA1ICR7dXNlcn0gXHUwMEI3IE9wZW5Ub2RvICR7dmVyc2lvbn1gLFxufTtcbiIsICJpbXBvcnQgeyBzdHJpbmdzIGFzIGZyU3RyaW5ncywgdGVtcGxhdGVzIGFzIGZyVGVtcGxhdGVzIH0gZnJvbSBcIi4vZnJcIjtcbmltcG9ydCB7IHN0cmluZ3MgYXMgZW5TdHJpbmdzLCB0ZW1wbGF0ZXMgYXMgZW5UZW1wbGF0ZXMgfSBmcm9tIFwiLi9lblwiO1xuaW1wb3J0IHsgc3RyaW5ncyBhcyBkZVN0cmluZ3MsIHRlbXBsYXRlcyBhcyBkZVRlbXBsYXRlcyB9IGZyb20gXCIuL2RlXCI7XG5pbXBvcnQgeyBzdHJpbmdzIGFzIGVzU3RyaW5ncywgdGVtcGxhdGVzIGFzIGVzVGVtcGxhdGVzIH0gZnJvbSBcIi4vZXNcIjtcbmltcG9ydCB7IHN0cmluZ3MgYXMgaXRTdHJpbmdzLCB0ZW1wbGF0ZXMgYXMgaXRUZW1wbGF0ZXMgfSBmcm9tIFwiLi9pdFwiO1xuaW1wb3J0IHsgc3RyaW5ncyBhcyBubFN0cmluZ3MsIHRlbXBsYXRlcyBhcyBubFRlbXBsYXRlcyB9IGZyb20gXCIuL25sXCI7XG5pbXBvcnQgeyBzdHJpbmdzIGFzIHBsU3RyaW5ncywgdGVtcGxhdGVzIGFzIHBsVGVtcGxhdGVzIH0gZnJvbSBcIi4vcGxcIjtcbmltcG9ydCB7IHN0cmluZ3MgYXMgcHRTdHJpbmdzLCB0ZW1wbGF0ZXMgYXMgcHRUZW1wbGF0ZXMgfSBmcm9tIFwiLi9wdFwiO1xuaW1wb3J0IHsgc3RyaW5ncyBhcyB0clN0cmluZ3MsIHRlbXBsYXRlcyBhcyB0clRlbXBsYXRlcyB9IGZyb20gXCIuL3RyXCI7XG5pbXBvcnQgeyBzdHJpbmdzIGFzIHJ1U3RyaW5ncywgdGVtcGxhdGVzIGFzIHJ1VGVtcGxhdGVzIH0gZnJvbSBcIi4vcnVcIjtcbmltcG9ydCB7IHN0cmluZ3MgYXMgcm9TdHJpbmdzLCB0ZW1wbGF0ZXMgYXMgcm9UZW1wbGF0ZXMgfSBmcm9tIFwiLi9yb1wiO1xuaW1wb3J0IHsgc3RyaW5ncyBhcyBqYVN0cmluZ3MsIHRlbXBsYXRlcyBhcyBqYVRlbXBsYXRlcyB9IGZyb20gXCIuL2phXCI7XG5pbXBvcnQgeyBzdHJpbmdzIGFzIHpoVFdTdHJpbmdzLCB0ZW1wbGF0ZXMgYXMgemhUV1RlbXBsYXRlcyB9IGZyb20gXCIuL3poLVRXXCI7XG5cbnR5cGUgU3RyaW5ncyA9IHR5cGVvZiBmclN0cmluZ3M7XG50eXBlIFRlbXBsYXRlcyA9IHR5cGVvZiBmclRlbXBsYXRlcztcblxuaW50ZXJmYWNlIExvY2FsZSB7IHN0cmluZ3M6IFN0cmluZ3M7IHRlbXBsYXRlczogVGVtcGxhdGVzIH1cblxuY29uc3QgbG9jYWxlczogUmVjb3JkPHN0cmluZywgTG9jYWxlPiA9IHtcbiAgZnI6IHsgc3RyaW5nczogZnJTdHJpbmdzLCB0ZW1wbGF0ZXM6IGZyVGVtcGxhdGVzIH0sXG4gIGVuOiB7IHN0cmluZ3M6IGVuU3RyaW5ncywgdGVtcGxhdGVzOiBlblRlbXBsYXRlcyB9LFxuICBkZTogeyBzdHJpbmdzOiBkZVN0cmluZ3MsIHRlbXBsYXRlczogZGVUZW1wbGF0ZXMgfSxcbiAgZXM6IHsgc3RyaW5nczogZXNTdHJpbmdzLCB0ZW1wbGF0ZXM6IGVzVGVtcGxhdGVzIH0sXG4gIGl0OiB7IHN0cmluZ3M6IGl0U3RyaW5ncywgdGVtcGxhdGVzOiBpdFRlbXBsYXRlcyB9LFxuICBubDogeyBzdHJpbmdzOiBubFN0cmluZ3MsIHRlbXBsYXRlczogbmxUZW1wbGF0ZXMgfSxcbiAgcGw6IHsgc3RyaW5nczogcGxTdHJpbmdzLCB0ZW1wbGF0ZXM6IHBsVGVtcGxhdGVzIH0sXG4gIHB0OiB7IHN0cmluZ3M6IHB0U3RyaW5ncywgdGVtcGxhdGVzOiBwdFRlbXBsYXRlcyB9LFxuICB0cjogeyBzdHJpbmdzOiB0clN0cmluZ3MsIHRlbXBsYXRlczogdHJUZW1wbGF0ZXMgfSxcbiAgcnU6IHsgc3RyaW5nczogcnVTdHJpbmdzLCB0ZW1wbGF0ZXM6IHJ1VGVtcGxhdGVzIH0sXG4gIHJvOiB7IHN0cmluZ3M6IHJvU3RyaW5ncywgdGVtcGxhdGVzOiByb1RlbXBsYXRlcyB9LFxuICBqYTogeyBzdHJpbmdzOiBqYVN0cmluZ3MsIHRlbXBsYXRlczogamFUZW1wbGF0ZXMgfSxcbiAgemg6IHsgc3RyaW5nczogemhUV1N0cmluZ3MsIHRlbXBsYXRlczogemhUV1RlbXBsYXRlcyB9LFxufTtcblxubGV0IGxvYzogTG9jYWxlID0gbG9jYWxlcy5lbjtcblxuZnVuY3Rpb24gZGV0ZWN0TGFuZygpOiBzdHJpbmcge1xuICB0cnkge1xuICAgIGNvbnN0IHN0b3JlZCA9IHdpbmRvdy5sb2NhbFN0b3JhZ2UuZ2V0SXRlbShcImxhbmd1YWdlXCIpO1xuICAgIGlmIChzdG9yZWQpIHJldHVybiBzdG9yZWQuc2xpY2UoMCwgMik7XG4gIH0gY2F0Y2ggeyAvKiBzYW5kYm94ZWQgb3IgbWlzc2luZyAqLyB9XG4gIHJldHVybiBuYXZpZ2F0b3IubGFuZ3VhZ2Uuc2xpY2UoMCwgMik7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBzZXRMb2NhbGUoKSB7XG4gIGNvbnN0IGxhbmcgPSBkZXRlY3RMYW5nKCk7XG4gIGxvYyA9IGxvY2FsZXNbbGFuZ10gPz8gbG9jYWxlcy5lbjtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHQ8SyBleHRlbmRzIGtleW9mIFN0cmluZ3M+KGtleTogSyk6IFN0cmluZ3NbS10ge1xuICByZXR1cm4gbG9jLnN0cmluZ3Nba2V5XTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHRmPEsgZXh0ZW5kcyBrZXlvZiBUZW1wbGF0ZXM+KGtleTogSyk6IFRlbXBsYXRlc1tLXSB7XG4gIHJldHVybiBsb2MudGVtcGxhdGVzW2tleV07XG59XG4iXSwKICAibWFwcGluZ3MiOiAiOzs7Ozs7Ozs7Ozs7Ozs7Ozs7O0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBLElBQUFBLG1CQUErRDs7O0FDdUd4RCxJQUFNLG1CQUFtQztBQUFBLEVBQzlDLFdBQVc7QUFBQSxFQUNYLFVBQVU7QUFBQSxFQUNWLHVCQUF1QjtBQUFBLEVBQ3ZCLDBCQUEwQjtBQUFBLEVBQzFCLGtCQUFrQjtBQUFBLEVBQ2xCLGVBQWU7QUFBQSxFQUNmLGtCQUFrQjtBQUNwQjs7O0FDL0dBLHNCQUE0QztBQUdyQyxJQUFNLGNBQU4sTUFBa0I7QUFBQSxFQUN2QixZQUNVLFdBQ0EsT0FDUjtBQUZRO0FBQ0E7QUFBQSxFQUNQO0FBQUEsRUFFSCxrQkFBa0IsV0FBbUIsT0FBZTtBQUNsRCxTQUFLLFlBQVk7QUFDakIsU0FBSyxRQUFRO0FBQUEsRUFDZjtBQUFBLEVBRUEsSUFBSSxhQUFzQjtBQUN4QixXQUFPLEtBQUssVUFBVSxTQUFTLEtBQUssS0FBSyxNQUFNLFNBQVM7QUFBQSxFQUMxRDtBQUFBLEVBRVEsVUFBa0I7QUFDeEIsUUFBSSxNQUFNLEtBQUssVUFBVSxLQUFLO0FBQzlCLFFBQUksQ0FBQyxJQUFJLFdBQVcsU0FBUyxLQUFLLENBQUMsSUFBSSxXQUFXLFVBQVUsR0FBRztBQUM3RCxZQUFNLGFBQWE7QUFBQSxJQUNyQjtBQUNBLFdBQU8sSUFBSSxRQUFRLFFBQVEsRUFBRTtBQUFBLEVBQy9CO0FBQUEsRUFFQSxNQUFjLFFBQVcsTUFBYyxVQUFvQyxDQUFDLEdBQWU7QUFDekYsVUFBTSxNQUFNLEtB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QkFBZ0IsRUFBRSxHQUFHLENBQUM7QUFBQSxRQUN0QztBQUFBLE1BQ0YsQ0FBQztBQUFBLElBQ0g7QUFBQSxFQUNKO0FBQ0Y7IiwKICAibmFtZXMiOiBbImltcG9ydF9vYnNpZGlhbiIsICJ0IiwgImltcG9ydF9vYnNpZGlhbiIsICJ0b2RheVN0ciIsICJhZGREYXlzIiwgIndlZWtkYXlJbmRleCIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJzdHJpbmdzIiwgInRlbXBsYXRlcyIsICJ0b2RheVN0ciIsICJ0Il0KfQo=
