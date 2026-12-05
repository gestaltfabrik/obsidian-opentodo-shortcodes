import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Ładowanie…",
  "empty": "Żadne zadanie nie pasuje do tego filtra.",
  "retry": "Spróbuj ponownie",
  "refresh": "Odśwież",
  "edit-title": "Edytuj tytuł",
  "open-in-opentodo": "Otwórz w OpenTodo",
  "delete-task": "Usuń zadanie",
  "add-subtask": "Dodaj podzadanie…",
  "due-today": "Na dziś",
  "due-tomorrow": "Na jutro",
  "due-next-week": "Za tydzień",
  "clear-due": "Usuń datę",
  "priority": "Priorytet",
  "subtask-created": "Podzadanie utworzone",
  "task-deleted": "Zadanie usunięte",
  "title-saved": "Tytuł zaktualizowany",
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
  "parse-error": {
    "expected-name": "Oczekiwano nazwy",
    "unterminated-quote": "Niedomknięty cudzysłów",
    "unexpected-text": (pos: number) => `Nieoczekiwany tekst na pozycji ${pos}`,
    "expected-closing-paren": "Oczekiwano zamykającego nawiasu",
    "invalid-energy": (val: string) => `Nieprawidłowy poziom energii: ${val} (deep, medium lub low)`,
    "unknown-term": (pos: number) => `Nieznany termin na pozycji ${pos}`,
    "expected-date": (pos: number) => `Oczekiwano wartości daty na pozycji ${pos}`,
  },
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
  "delete-confirm": (title) => `Usunąć "${title}"?`,
  "connect-failed": (msg) => `Połączenie nie powiodło się: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: połączenie nie powiodło się — ${msg}`,
  "load-error": (msg) => `Nie udało się załadować zadań: ${msg}`,
  "connected": (version) => `Połączono z OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Połączono z ${url} jako ${user} · OpenTodo ${version}`,
};
