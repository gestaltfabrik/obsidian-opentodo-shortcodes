import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Laden…",
  "empty": "Geen taken komen overeen met dit filter.",
  "retry": "Opnieuw proberen",
  "refresh": "Vernieuwen",
  "edit-title": "Titel bewerken",
  "open-in-opentodo": "Openen in OpenTodo",
  "delete-task": "Taak verwijderen",
  "add-subtask": "Subtaak toevoegen…",
  "due-today": "Vandaag",
  "due-tomorrow": "Morgen",
  "due-next-week": "Over een week",
  "clear-due": "Datum wissen",
  "priority": "Prioriteit",
  "subtask-created": "Subtaak aangemaakt",
  "task-deleted": "Taak verwijderd",
  "title-saved": "Titel bijgewerkt",
  "add-task": "Taak toevoegen…",
  "settings.connected": "Verbonden",
  "settings.disconnect": "Verbinding verbreken",
  "settings.disconnect-desc": "Het token, projecten en labels in de cache worden van dit apparaat verwijderd.",
  "settings.disconnect-btn": "Verbreken",
  "settings.default-project": "Standaardproject",
  "settings.default-project-desc": "Project voor taken zonder projectfilter (leeg = Inbox)",
  "settings.server-url": "Serveradres",
  "settings.server-url-desc": "Uw OpenTodo-server (bijv. todo.example.com)",
  "settings.api-token": "API-token",
  "settings.api-token-desc": "Volledige-toegangstoken uit Instellingen → Integraties → API-tokens",
  "settings.connect": "Verbinding",
  "settings.connect-desc": "Verbinding testen en synchronisatie starten",
  "settings.connect-btn": "Verbinden",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Meer tonen (${n})`,
  "parse-error": {
    "expected-name": "Naam verwacht",
    "unterminated-quote": "Aangehaalden naam niet afgesloten",
    "unexpected-text": (pos: number) => `Onverwachte tekst op positie ${pos}`,
    "expected-closing-paren": "Sluitend haakje verwacht",
    "invalid-energy": (val: string) => `Ongeldig energieniveau: ${val} (deep, medium of low)`,
    "unknown-term": (pos: number) => `Onbekende term op positie ${pos}`,
    "expected-date": (pos: number) => `Datumwaarde verwacht op positie ${pos}`,
  },
  "task-count": (open, done) => {
    let s = `${open} ta${open !== 1 ? "ken" : "ak"}`;
    if (done > 0) s += ` · ${done} voltooid`;
    return s;
  },
  "render-error": (msg) => `Weergavefout: ${msg}`,
  "filter-error": (msg) => `Filterfout: ${msg}`,
  "task-created": (title) => `Taak aangemaakt: ${title}`,
  "create-failed": (msg) => `Aanmaken mislukt: ${msg}`,
  "update-failed": (msg) => `Bijwerken mislukt: ${msg}`,
  "delete-confirm": (title) => `"${title}" verwijderen?`,
  "connect-failed": (msg) => `Verbinding mislukt: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: verbinding mislukt — ${msg}`,
  "load-error": (msg) => `Kon taken niet laden: ${msg}`,
  "connected": (version) => `Verbonden met OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Verbonden met ${url} als ${user} · OpenTodo ${version}`,
};
