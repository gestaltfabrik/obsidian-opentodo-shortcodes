import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Загрузка…",
  "empty": "Нет задач, соответствующих этому фильтру.",
  "retry": "Повторить",
  "refresh": "Обновить",
  "edit-title": "Изменить название",
  "open-in-opentodo": "Открыть в OpenTodo",
  "delete-task": "Удалить задачу",
  "add-subtask": "Добавить подзадачу…",
  "due-today": "На сегодня",
  "due-tomorrow": "На завтра",
  "due-next-week": "Через неделю",
  "clear-due": "Убрать дату",
  "priority": "Приоритет",
  "subtask-created": "Подзадача создана",
  "task-deleted": "Задача удалена",
  "title-saved": "Название обновлено",
  "add-task": "Добавить задачу…",
  "settings.connected": "Подключено",
  "settings.disconnect": "Отключиться",
  "settings.disconnect-desc": "Токен, кэшированные проекты и метки будут удалены с этого устройства.",
  "settings.disconnect-btn": "Отключить",
  "settings.server-url": "Адрес сервера",
  "settings.server-url-desc": "Ваш сервер OpenTodo (напр. todo.example.com)",
  "settings.api-token": "API-токен",
  "settings.api-token-desc": "Токен полного доступа из Настройки → Интеграции → API-токены",
  "settings.connect": "Подключение",
  "settings.connect-desc": "Проверить подключение и запустить синхронизацию",
  "settings.connect-btn": "Подключить",
  "offline-create": "Нет сети — задача не может быть создана. Восстановите соединение и повторите попытку.",
  "cancel": "Отмена",
  "create": "Создать",
  "subtask-of": "Подзадача для «{title}»",
  "subtask-placeholder": "Название… (@метка p1 завтра поддерживаются)",
  "command.refresh": "OpenTodo: обновить",
  "command.insert-block": "OpenTodo: вставить блок",
  "command.not-configured": "OpenTodo Shortcodes: не подключено — настройки плагина",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Показать ещё (${n})`,
  "parse-error": {
    "expected-name": "Ожидалось имя",
    "unterminated-quote": "Незакрытые кавычки",
    "unexpected-text": (pos: number) => `Неожиданный текст на позиции ${pos}`,
    "expected-closing-paren": "Ожидалась закрывающая скобка",
    "invalid-energy": (val: string) => `Недопустимый уровень энергии: ${val} (deep, medium или low)`,
    "unknown-term": (pos: number) => `Неизвестный термин на позиции ${pos}`,
    "expected-date": (pos: number) => `Ожидалось значение даты на позиции ${pos}`,
  },
  "task-count": (open, done) => {
    let s: string;
    const o10 = open % 10, o100 = open % 100;
    if (o10 === 1 && o100 !== 11) s = `${open} задача`;
    else if (o10 >= 2 && o10 <= 4 && (o100 < 12 || o100 > 14)) s = `${open} задачи`;
    else s = `${open} задач`;
    if (done > 0) {
      const d10 = done % 10, d100 = done % 100;
      if (d10 === 1 && d100 !== 11) s += ` · ${done} завершена`;
      else if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) s += ` · ${done} завершены`;
      else s += ` · ${done} завершено`;
    }
    return s;
  },
  "render-error": (msg) => `Ошибка отображения: ${msg}`,
  "filter-error": (msg) => `Ошибка фильтра: ${msg}`,
  "task-created": (title) => `Задача создана: ${title}`,
  "create-failed": (msg) => `Не удалось создать: ${msg}`,
  "update-failed": (msg) => `Не удалось обновить: ${msg}`,
  "delete-confirm": (title) => `Удалить «${title}»?`,
  "connect-failed": (msg) => `Не удалось подключиться: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: не удалось подключиться — ${msg}`,
  "load-error": (msg) => `Не удалось загрузить задачи: ${msg}`,
  "connected": (version) => `Подключено к OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Подключено к ${url} как ${user} · OpenTodo ${version}`,
  "credits.made-by": () => " — автор ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Сообщить об ошибке",
    after: " · ",
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "предложить новую функцию",
    after: "",
  }),
};
