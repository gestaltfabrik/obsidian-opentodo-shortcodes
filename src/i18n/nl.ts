import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Laden…",
  "empty": "Geen taken komen overeen met dit filter.",
  "retry": "Opnieuw proberen",
  "refresh": "Vernieuwen",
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
  "connect-failed": (msg) => `Verbinding mislukt: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: verbinding mislukt — ${msg}`,
  "load-error": (msg) => `Kon taken niet laden: ${msg}`,
  "connected": (version) => `Verbonden met OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Verbonden met ${url} als ${user} · OpenTodo ${version}`,
};
