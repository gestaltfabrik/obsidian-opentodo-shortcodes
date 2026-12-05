import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Laden…",
  "empty": "Keine Aufgaben entsprechen diesem Filter.",
  "retry": "Erneut versuchen",
  "refresh": "Aktualisieren",
  "edit-title": "Titel bearbeiten",
  "open-in-opentodo": "In OpenTodo öffnen",
  "delete-task": "Aufgabe löschen",
  "add-subtask": "Teilaufgabe hinzufügen…",
  "due-today": "Heute fällig",
  "due-tomorrow": "Morgen fällig",
  "due-next-week": "In einer Woche",
  "clear-due": "Fälligkeitsdatum entfernen",
  "priority": "Priorität",
  "subtask-created": "Teilaufgabe erstellt",
  "task-deleted": "Aufgabe gelöscht",
  "title-saved": "Titel aktualisiert",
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
  "parse-error": {
    "expected-name": "Name erwartet",
    "unterminated-quote": "Nicht geschlossener Name in Anführungszeichen",
    "unexpected-text": (pos: number) => `Unerwarteter Text an Position ${pos}`,
    "expected-closing-paren": "Schließende Klammer erwartet",
    "invalid-energy": (val: string) => `Ungültiger Energielevel: ${val} (deep, medium oder low)`,
    "unknown-term": (pos: number) => `Unbekannter Begriff an Position ${pos}`,
    "expected-date": (pos: number) => `Datumswert an Position ${pos} erwartet`,
  },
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
  "delete-confirm": (title) => `"${title}" löschen?`,
  "connect-failed": (msg) => `Verbindung fehlgeschlagen: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: Verbindung fehlgeschlagen — ${msg}`,
  "load-error": (msg) => `Aufgaben konnten nicht geladen werden: ${msg}`,
  "connected": (version) => `Verbunden mit OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Verbunden mit ${url} als ${user} · OpenTodo ${version}`,
};
