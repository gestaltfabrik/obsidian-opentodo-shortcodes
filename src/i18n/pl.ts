import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Ładowanie…",
  "empty": "Żadne zadanie nie pasuje do tego filtra.",
  "retry": "Spróbuj ponownie",
  "refresh": "Odśwież",
  "add-task": "Dodaj zadanie…",
  "settings.connected": "Połączono",
  "settings.disconnect": "Rozłącz",
  "settings.disconnect-desc": "Token, zapisane projekty i etykiety zostaną usunięte z tego urządzenia.",
  "settings.disconnect-btn": "Rozłącz",
  "settings.default-project": "Domyślny projekt",
  "settings.default-project-desc": "Projekt dla zadań tworzonych bez filtra projektu (puste = Inbox)",
  "settings.server-url": "Adres serwera",
  "settings.server-url-desc": "Twój serwer OpenTodo (np. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token pełnego dostępu z Ustawienia → Integracje → Tokeny API",
  "settings.connect": "Połączenie",
  "settings.connect-desc": "Przetestuj połączenie i rozpocznij synchronizację",
  "settings.connect-btn": "Połącz",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Pokaż więcej (${n})`,
  "task-count": (open, done) => {
    let s = `${open} zadani${open === 1 ? "e" : "a"}`;
    if (done > 0) s += ` · ${done} ukończon${done === 1 ? "e" : "ych"}`;
    return s;
  },
  "render-error": (msg) => `Błąd renderowania: ${msg}`,
  "filter-error": (msg) => `Błąd filtra: ${msg}`,
  "task-created": (title) => `Zadanie utworzone: ${title}`,
  "create-failed": (msg) => `Tworzenie nie powiodło się: ${msg}`,
  "update-failed": (msg) => `Aktualizacja nie powiodła się: ${msg}`,
  "connect-failed": (msg) => `Połączenie nie powiodło się: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: połączenie nie powiodło się — ${msg}`,
  "load-error": (msg) => `Nie udało się załadować zadań: ${msg}`,
  "connected": (version) => `Połączono z OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Połączono z ${url} jako ${user} · OpenTodo ${version}`,
};
