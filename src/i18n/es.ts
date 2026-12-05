import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Cargando…",
  "empty": "Ninguna tarea coincide con este filtro.",
  "retry": "Reintentar",
  "refresh": "Actualizar",
  "edit-title": "Editar título",
  "open-in-opentodo": "Abrir en OpenTodo",
  "delete-task": "Eliminar tarea",
  "add-subtask": "Añadir subtarea…",
  "due-today": "Para hoy",
  "due-tomorrow": "Para mañana",
  "due-next-week": "En una semana",
  "clear-due": "Quitar fecha",
  "priority": "Prioridad",
  "subtask-created": "Subtarea creada",
  "task-deleted": "Tarea eliminada",
  "title-saved": "Título actualizado",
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
  "parse-error": {
    "expected-name": "Se esperaba un nombre",
    "unterminated-quote": "Nombre entre comillas sin cerrar",
    "unexpected-text": (pos: number) => `Texto inesperado en la posición ${pos}`,
    "expected-closing-paren": "Se esperaba un paréntesis de cierre",
    "invalid-energy": (val: string) => `Nivel de energía inválido: ${val} (deep, medium o low)`,
    "unknown-term": (pos: number) => `Término desconocido en la posición ${pos}`,
    "expected-date": (pos: number) => `Se esperaba una fecha en la posición ${pos}`,
  },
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
  "delete-confirm": (title) => `¿Eliminar "${title}"?`,
  "connect-failed": (msg) => `Error de conexión: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: error de conexión — ${msg}`,
  "load-error": (msg) => `No se pudieron cargar las tareas: ${msg}`,
  "connected": (version) => `Conectado a OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Conectado a ${url} como ${user} · OpenTodo ${version}`,
};
