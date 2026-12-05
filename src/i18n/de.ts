import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Laden…",
  "empty": "Keine Aufgaben entsprechen diesem Filter.",
  "retry": "Erneut versuchen",
  "refresh": "Aktualisieren",
  "add-task": "Aufgabe hinzufügen…",
  "settings.connected": "Verbunden",
  "settings.disconnect": "Trennen",
  "settings.disconnect-desc": "Das Token, zwischengespeicherte Projekte und Labels werden von diesem Gerät entfernt.",
  "settings.disconnect-btn": "Trennen",
  "settings.default-project": "Standardprojekt",
  "settings.default-project-desc": "Projekt für Aufgaben ohne Projektfilter (leer = Inbox)",
  "settings.server-url": "Serveradresse",
  "settings.server-url-desc": "Ihr OpenTodo-Server (z. B. todo.example.com)",
  "settings.api-token": "API-Token",
  "settings.api-token-desc": "Vollzugriffs-Token aus Einstellungen → Integrationen → API-Token",
  "settings.connect": "Verbindung",
  "settings.connect-desc": "Verbindung testen und Synchronisierung starten",
  "settings.connect-btn": "Verbinden",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Mehr anzeigen (${n})`,
  "task-count": (open, done) => {
    let s = `${open} Aufgabe${open !== 1 ? "n" : ""}`;
    if (done > 0) s += ` · ${done} erledigt`;
    return s;
  },
  "render-error": (msg) => `Darstellungsfehler: ${msg}`,
  "filter-error": (msg) => `Filterfehler: ${msg}`,
  "task-created": (title) => `Aufgabe erstellt: ${title}`,
  "create-failed": (msg) => `Erstellung fehlgeschlagen: ${msg}`,
  "update-failed": (msg) => `Aktualisierung fehlgeschlagen: ${msg}`,
  "connect-failed": (msg) => `Verbindung fehlgeschlagen: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: Verbindung fehlgeschlagen — ${msg}`,
  "load-error": (msg) => `Aufgaben konnten nicht geladen werden: ${msg}`,
  "connected": (version) => `Verbunden mit OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Verbunden mit ${url} als ${user} · OpenTodo ${version}`,
};
