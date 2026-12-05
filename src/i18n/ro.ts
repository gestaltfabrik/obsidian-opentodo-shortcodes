import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Se încarcă…",
  "empty": "Nicio sarcină nu corespunde acestui filtru.",
  "retry": "Reîncearcă",
  "refresh": "Reîmprospătare",
  "add-task": "Adaugă o sarcină…",
  "settings.connected": "Conectat",
  "settings.disconnect": "Deconectare",
  "settings.disconnect-desc": "Tokenul, proiectele și etichetele din cache vor fi șterse de pe acest dispozitiv.",
  "settings.disconnect-btn": "Deconectează",
  "settings.default-project": "Proiect implicit",
  "settings.default-project-desc": "Proiect pentru sarcinile create fără filtru de proiect (gol = Inbox)",
  "settings.server-url": "Adresa serverului",
  "settings.server-url-desc": "Serverul dumneavoastră OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acces complet din Setări → Integrări → Tokenuri API",
  "settings.connect": "Conectare",
  "settings.connect-desc": "Testează conexiunea și pornește sincronizarea",
  "settings.connect-btn": "Conectează",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Arată mai multe (${n})`,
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
  "connect-failed": (msg) => `Conexiune eșuată: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: conexiune eșuată — ${msg}`,
  "load-error": (msg) => `Nu s-au putut încărca sarcinile: ${msg}`,
  "connected": (version) => `Conectat la OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Conectat la ${url} ca ${user} · OpenTodo ${version}`,
};
