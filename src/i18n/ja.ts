import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "読み込み中…",
  "empty": "このフィルターに一致するタスクはありません。",
  "retry": "再試行",
  "refresh": "更新",
  "edit-title": "タイトルを編集",
  "open-in-opentodo": "OpenTodoで開く",
  "delete-task": "タスクを削除",
  "add-subtask": "サブタスクを追加…",
  "due-today": "今日に",
  "due-tomorrow": "明日に",
  "due-next-week": "1週間後",
  "clear-due": "日付を削除",
  "priority": "優先度",
  "subtask-created": "サブタスクを作成しました",
  "task-deleted": "タスクを削除しました",
  "title-saved": "タイトルを更新しました",
  "add-task": "タスクを追加…",
  "settings.connected": "接続済み",
  "settings.disconnect": "切断",
  "settings.disconnect-desc": "トークン、キャッシュされたプロジェクトとラベルがこのデバイスから削除されます。",
  "settings.disconnect-btn": "切断する",
  "settings.default-project": "デフォルトプロジェクト",
  "settings.default-project-desc": "プロジェクトフィルターなしで作成されたタスク用のプロジェクト（空 = Inbox）",
  "settings.server-url": "サーバーアドレス",
  "settings.server-url-desc": "OpenTodoサーバー（例：todo.example.com）",
  "settings.api-token": "APIトークン",
  "settings.api-token-desc": "設定 → 連携 → APIトークンからフルアクセストークンを取得",
  "settings.connect": "接続",
  "settings.connect-desc": "接続をテストして同期を開始する",
  "settings.connect-btn": "接続する",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `さらに表示（${n}）`,
  "parse-error": {
    "expected-name": "名前が必要です",
    "unterminated-quote": "引用符が閉じられていません",
    "unexpected-text": (pos: number) => `${pos} 文字目に予期しないテキスト`,
    "expected-closing-paren": "閉じ括弧が必要です",
    "invalid-energy": (val: string) => `無効なエネルギーレベル: ${val}（deep、medium、low）`,
    "unknown-term": (pos: number) => `${pos} 文字目に不明な用語`,
    "expected-date": (pos: number) => `${pos} 文字目に日付が必要です`,
  },
  "task-count": (open, done) => {
    let s = `${open}件のタスク`;
    if (done > 0) s += ` · ${done}件完了`;
    return s;
  },
  "render-error": (msg) => `表示エラー：${msg}`,
  "filter-error": (msg) => `フィルターエラー：${msg}`,
  "task-created": (title) => `タスクを作成しました：${title}`,
  "create-failed": (msg) => `作成に失敗しました：${msg}`,
  "update-failed": (msg) => `更新に失敗しました：${msg}`,
  "delete-confirm": (title) => `「${title}」を削除しますか？`,
  "connect-failed": (msg) => `接続に失敗しました：${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes：接続に失敗しました — ${msg}`,
  "load-error": (msg) => `タスクを読み込めませんでした：${msg}`,
  "connected": (version) => `OpenTodo ${version} に接続しました`,
  "settings.connected-desc": (url, user, version) =>
    `${url} に ${user} として接続済み · OpenTodo ${version}`,
};
