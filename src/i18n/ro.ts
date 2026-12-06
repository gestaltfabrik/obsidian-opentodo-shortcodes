import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Se încarcă…",
  "empty": "Nicio sarcină nu corespunde acestui filtru.",
  "retry": "Reîncearcă",
  "refresh": "Reîmprospătare",
  "edit-title": "Modifică titlul",
  "open-in-opentodo": "Deschide în OpenTodo",
  "delete-task": "Șterge sarcina",
  "add-subtask": "Adaugă o subsarcină…",
  "due-today": "Pentru azi",
  "due-tomorrow": "Pentru mâine",
  "due-next-week": "Într-o săptămână",
  "clear-due": "Elimină data",
  "priority": "Prioritate",
  "subtask-created": "Subsarcină creată",
  "task-deleted": "Sarcină ștearsă",
  "title-saved": "Titlu actualizat",
  "add-task": "Adaugă o sarcină…",
  "settings.connected": "Conectat",
  "settings.disconnect": "Deconectare",
  "settings.disconnect-desc": "Tokenul, proiectele și etichetele din cache vor fi șterse de pe acest dispozitiv.",
  "settings.disconnect-btn": "Deconectează",
  "settings.server-url": "Adresa serverului",
  "settings.server-url-desc": "Serverul dumneavoastră OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acces complet din Setări → Integrări → Tokenuri API",
  "settings.connect": "Conectare",
  "settings.connect-desc": "Testează conexiunea și pornește sincronizarea",
  "settings.connect-btn": "Conectează",
  "offline-create": "Fără conexiune — sarcina nu poate fi creată. Reconectați-vă și încercați din nou.",
  "cancel": "Anulare",
  "create": "Creare",
  "subtask-of": "Subsarcină a „{title}”",
  "subtask-placeholder": "Titlu… (@etichetă p1 mâine acceptate)",
  "command.refresh": "OpenTodo: reîmprospătează",
  "command.insert-block": "OpenTodo: inserează un bloc",
  "command.not-configured": "OpenTodo Shortcodes: neconectat — setările pluginului",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Arată mai multe (${n})`,
  "parse-error": {
    "expected-name": "Nume așteptat",
    "unterminated-quote": "Ghilimele închise greșit",
    "unexpected-text": (pos: number) => `Text neașteptat la poziția ${pos}`,
    "expected-closing-paren": "Paranteză de închidere așteptată",
    "invalid-energy": (val: string) => `Nivel de energie invalid: ${val} (deep, medium sau low)`,
    "unknown-term": (pos: number) => `Termen necunoscut la poziția ${pos}`,
    "expected-date": (pos: number) => `Valoare de dată așteptată la poziția ${pos}`,
  },
  "task-count": (open, done) => {
    let s: string;
    if (open === 1) s = `${open} sarcină`;
    else if (open === 0 || (open % 100 > 1 && open % 100 < 20)) s = `${open} sarcini`;
    else s = `${open} de sarcini`;
    if (done > 0) {
      if (done === 1) s += ` · ${done} finalizată`;
      else s += ` · ${done} finalizate`;
    }
    return s;
  },
  "render-error": (msg) => `Eroare de afișare: ${msg}`,
  "filter-error": (msg) => `Eroare de filtru: ${msg}`,
  "task-created": (title) => `Sarcină creată: ${title}`,
  "create-failed": (msg) => `Creare eșuată: ${msg}`,
  "update-failed": (msg) => `Actualizare eșuată: ${msg}`,
  "delete-confirm": (title) => `Ștergi "${title}"?`,
  "connect-failed": (msg) => `Conexiune eșuată: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: conexiune eșuată — ${msg}`,
  "load-error": (msg) => `Nu s-au putut încărca sarcinile: ${msg}`,
  "connected": (version) => `Conectat la OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Conectat la ${url} ca ${user} · OpenTodo ${version}`,
  "credits.made-by": () => " de ",
  "credits.report-bug": () => ({
    before: "",
    linkText: "Raportează o eroare",
    after: " · ",
  }),
  "credits.request-feature": () => ({
    before: "",
    linkText: "solicită o nouă funcție",
    after: "",
  }),
};
