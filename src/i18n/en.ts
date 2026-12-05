import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Loading…",
  "empty": "No tasks match this filter.",
  "retry": "Retry",
  "refresh": "Refresh",
  "edit-title": "Edit title",
  "open-in-opentodo": "Open in OpenTodo",
  "delete-task": "Delete task",
  "add-subtask": "Add a subtask…",
  "due-today": "Due today",
  "due-tomorrow": "Due tomorrow",
  "due-next-week": "In one week",
  "clear-due": "Clear due date",
  "priority": "Priority",
  "subtask-created": "Subtask created",
  "task-deleted": "Task deleted",
  "title-saved": "Title updated",
  "add-task": "Add a task…",
  "settings.connected": "Connected",
  "settings.disconnect": "Disconnect",
  "settings.disconnect-desc": "The token, cached projects and labels will be removed from this device.",
  "settings.disconnect-btn": "Disconnect",
  "settings.default-project": "Default project",
  "settings.default-project-desc": "Project for tasks created without a project filter (empty = Inbox)",
  "settings.server-url": "Server address",
  "settings.server-url-desc": "Your OpenTodo server (e.g. todo.example.com)",
  "settings.api-token": "API token",
  "settings.api-token-desc": "Full-access token from Settings → Integrations → API tokens",
  "settings.connect": "Connection",
  "settings.connect-desc": "Test the connection and start syncing",
  "settings.connect-btn": "Connect",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Show more (${n})`,
  "parse-error": {
    "expected-name": "Expected a name",
    "unterminated-quote": "Unterminated quoted name",
    "unexpected-text": (pos: number) => `Unexpected text at position ${pos}`,
    "expected-closing-paren": "Expected closing parenthesis",
    "invalid-energy": (val: string) => `Invalid energy value: ${val} (deep, medium or low)`,
    "unknown-term": (pos: number) => `Unknown term at position ${pos}`,
    "expected-date": (pos: number) => `Expected a date value at position ${pos}`,
  },
  "task-count": (open, done) => {
    let s = `${open} task${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` · ${done} done`;
    return s;
  },
  "render-error": (msg) => `Render error: ${msg}`,
  "filter-error": (msg) => `Filter error: ${msg}`,
  "task-created": (title) => `Task created: ${title}`,
  "create-failed": (msg) => `Creation failed: ${msg}`,
  "update-failed": (msg) => `Update failed: ${msg}`,
  "delete-confirm": (title) => `Delete "${title}"?`,
  "connect-failed": (msg) => `Connection failed: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: connection failed — ${msg}`,
  "load-error": (msg) => `Could not load tasks: ${msg}`,
  "connected": (version) => `Connected to OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Connected to ${url} as ${user} · OpenTodo ${version}`,
};
