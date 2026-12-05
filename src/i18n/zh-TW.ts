import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "載入中…",
  "empty": "沒有符合此篩選條件的任務。",
  "retry": "重試",
  "refresh": "重新整理",
  "add-task": "新增任務…",
  "settings.connected": "已連線",
  "settings.disconnect": "中斷連線",
  "settings.disconnect-desc": "權杖、快取的專案和標籤將從此裝置中移除。",
  "settings.disconnect-btn": "中斷連線",
  "settings.default-project": "預設專案",
  "settings.default-project-desc": "未指定專案篩選時建立任務所用的專案（空白 = Inbox）",
  "settings.server-url": "伺服器位址",
  "settings.server-url-desc": "您的 OpenTodo 伺服器（例如 todo.example.com）",
  "settings.api-token": "API 權杖",
  "settings.api-token-desc": "從設定 → 整合 → API 權杖取得完整存取權杖",
  "settings.connect": "連線",
  "settings.connect-desc": "測試連線並開始同步",
  "settings.connect-btn": "連線",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `顯示更多（${n}）`,
  "task-count": (open, done) => {
    let s = `${open} 個任務`;
    if (done > 0) s += ` · ${done} 個已完成`;
    return s;
  },
  "render-error": (msg) => `顯示錯誤：${msg}`,
  "filter-error": (msg) => `篩選錯誤：${msg}`,
  "task-created": (title) => `已建立任務：${title}`,
  "create-failed": (msg) => `建立失敗：${msg}`,
  "update-failed": (msg) => `更新失敗：${msg}`,
  "connect-failed": (msg) => `連線失敗：${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes：連線失敗 — ${msg}`,
  "load-error": (msg) => `無法載入任務：${msg}`,
  "connected": (version) => `已連線至 OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `已連線至 ${url}，使用者 ${user} · OpenTodo ${version}`,
};
