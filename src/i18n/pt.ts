import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Carregando…",
  "empty": "Nenhuma tarefa corresponde a este filtro.",
  "retry": "Tentar novamente",
  "refresh": "Atualizar",
  "add-task": "Adicionar tarefa…",
  "settings.connected": "Conectado",
  "settings.disconnect": "Desconectar",
  "settings.disconnect-desc": "O token, projetos e etiquetas em cache serão removidos deste dispositivo.",
  "settings.disconnect-btn": "Desconectar",
  "settings.default-project": "Projeto padrão",
  "settings.default-project-desc": "Projeto para tarefas criadas sem filtro de projeto (vazio = Inbox)",
  "settings.server-url": "Endereço do servidor",
  "settings.server-url-desc": "Seu servidor OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Token API",
  "settings.api-token-desc": "Token de acesso completo em Configurações → Integrações → Tokens API",
  "settings.connect": "Conexão",
  "settings.connect-desc": "Testar a conexão e iniciar a sincronização",
  "settings.connect-btn": "Conectar",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Ver mais (${n})`,
  "task-count": (open, done) => {
    let s = `${open} tarefa${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` · ${done} concluída${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg) => `Erro de renderização: ${msg}`,
  "filter-error": (msg) => `Erro de filtro: ${msg}`,
  "task-created": (title) => `Tarefa criada: ${title}`,
  "create-failed": (msg) => `Falha ao criar: ${msg}`,
  "update-failed": (msg) => `Falha ao atualizar: ${msg}`,
  "connect-failed": (msg) => `Falha na conexão: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: falha na conexão — ${msg}`,
  "load-error": (msg) => `Não foi possível carregar as tarefas: ${msg}`,
  "connected": (version) => `Conectado ao OpenTodo ${version}`,
  "settings.connected-desc": (url, user, version) =>
    `Conectado a ${url} como ${user} · OpenTodo ${version}`,
};
