import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Caricamento…",
  "empty": "Nessuna attività corrisponde a questo filtro.",
  "retry": "Riprova",
  "refresh": "Aggiorna",
  "edit-title": "Modifica titolo",
  "open-in-opentodo": "Apri in OpenTodo",
  "delete-task": "Elimina attività",
  "add-subtask": "Aggiungi sottoattività…",
  "due-today": "Per oggi",
  "due-tomorrow": "Per domani",
  "due-next-week": "Tra una settimana",
  "clear-due": "Rimuovi data",
  "priority": "Priorità",
  "subtask-created": "Sottoattività creata",
  "task-deleted": "Attività eliminata",
  "title-saved": "Titolo aggiornato",
  "add-task": "Aggiungi un'attività…",
  "settings.connected": "Connesso",
  "settings.disconnect": "Disconnetti",
  "settings.disconnect-desc": "Il token, i progetti e le etichette nella cache verranno rimossi da questo dispositivo.",
  "settings.disconnect-btn": "Disconnetti",
  "settings.default-project": "Progetto predefinito",
  "settings.default-project-desc": "Progetto per le attività create senza filtro di progetto (vuoto = Inbox)",
  "settings.server-url": "Indirizzo del server",
  "settings.server-url-desc": "Il tuo server OpenTodo (es. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token di accesso completo da Impostazioni → Integrazioni → Token API",
  "settings.connect": "Connessione",
  "settings.connect-desc": "Testare la connessione e avviare la sincronizzazione",
  "settings.connect-btn": "Connetti",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Mostra di più (${n})`,
  "parse-error": {
    "expected-name": "Nome previsto",
    "unterminated-quote": "Virgolette non chiuse",
    "unexpected-text": (pos: number) => `Testo imprevisto alla posizione ${pos}`,
    "expected-closing-paren": "Parentesi di chiusura prevista",
    "invalid-energy": (val: string) => `Livello di energia non valido: ${val} (deep, medium o low)`,
    "unknown-term": (pos: number) => `Termine sconosciuto alla posizione ${pos}`,
    "expected-date": (pos: number) => `Valore di data previsto alla posizione ${pos}`,
  },
  "task-count": (open, done) => {
    let s = `${open} attività`;
    if (done > 0) s += ` · ${done} completat${done !== 1 ? "e" : "a"}`;
    return s;
  },
  "render-error": (msg) => `Errore di rendering: ${msg}`,
  "filter-error": (msg) => `Errore di filtro: ${msg}`,
  "task-created": (title) => `Attività creata: ${title}`,
  "create-failed": (msg) => `Creazione fallita: ${msg}`,
  "update-failed": (msg) => `Aggiornamento non riuscito: ${msg}`,
  "delete-confirm": (title) => `Eliminare "${title}"?`,
  "connect-failed": (msg) => `Connessione fallita: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: connessione fallita — ${msg}`,
  "load-error": (msg) => `Impossibile caricare le attività: ${msg}`,
  "connected": (version) => `Connesso a OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Connesso a ${url} come ${user} · OpenTodo ${version}`,
};
