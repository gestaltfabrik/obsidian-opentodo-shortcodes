import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Cargando…",
  "empty": "Ninguna tarea coincide con este filtro.",
  "retry": "Reintentar",
  "refresh": "Actualizar",
  "add-task": "Añadir una tarea…",
  "settings.connected": "Conectado",
  "settings.disconnect": "Desconectar",
  "settings.disconnect-desc": "El token, los proyectos y etiquetas en caché se eliminarán de este dispositivo.",
  "settings.disconnect-btn": "Desconectar",
  "settings.default-project": "Proyecto predeterminado",
  "settings.default-project-desc": "Proyecto para tareas creadas sin filtro de proyecto (vacío = Inbox)",
  "settings.server-url": "Dirección del servidor",
  "settings.server-url-desc": "Tu servidor OpenTodo (ej. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acceso completo desde Ajustes → Integraciones → Tokens API",
  "settings.connect": "Conexión",
  "settings.connect-desc": "Probar la conexión e iniciar la sincronización",
  "settings.connect-btn": "Conectar",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Ver más (${n})`,
  "task-count": (open, done) => {
    let s = `${open} tarea${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` · ${done} completada${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Error de renderizado: ${msg}`,
  "filter-error": (msg) => `Error de filtro: ${msg}`,
  "task-created": (title) => `Tarea creada: ${title}`,
  "create-failed": (msg) => `Error al crear: ${msg}`,
  "update-failed": (msg) => `Error al actualizar: ${msg}`,
  "connect-failed": (msg) => `Error de conexión: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: error de conexión — ${msg}`,
  "load-error": (msg) => `No se pudieron cargar las tareas: ${msg}`,
  "connected": (version) => `Conectado a OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Conectado a ${url} como ${user} · OpenTodo ${version}`,
};
