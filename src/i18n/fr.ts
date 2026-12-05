export const strings = {
  "loading": "Chargement…",
  "empty": "Aucune tâche ne correspond à ce filtre.",
  "retry": "Réessayer",
  "refresh": "Rafraîchir",
  "add-task": "Ajouter une tâche…",
  "settings.connected": "Connecté",
  "settings.disconnect": "Déconnexion",
  "settings.disconnect-desc": "Le jeton, les projets et étiquettes en cache seront supprimés de cet appareil.",
  "settings.disconnect-btn": "Déconnecter",
  "settings.default-project": "Projet par défaut",
  "settings.default-project-desc": "Projet pour les tâches créées sans filtre de projet (vide = Inbox)",
  "settings.server-url": "Adresse du serveur",
  "settings.server-url-desc": "Votre serveur OpenTodo (ex. todo.example.com)",
  "settings.api-token": "Jeton API",
  "settings.api-token-desc": "Jeton d'accès complet depuis Réglages → Intégrations → Jetons API",
  "settings.connect": "Connexion",
  "settings.connect-desc": "Tester la connexion et lancer la synchronisation",
  "settings.connect-btn": "Connecter",
};

export const templates = {
  "show-more": (n: number) => `Voir plus (${n})`,
  "task-count": (open: number, done: number) => {
    let s = `${open} tâche${open !== 1 ? "s" : ""}`;
    if (done > 0) s += ` · ${done} terminée${done !== 1 ? "s" : ""}`;
    return s;
  },
  "render-error": (msg: string) => `Erreur de rendu : ${msg}`,
  "filter-error": (msg: string) => `Erreur de filtre : ${msg}`,
  "task-created": (title: string) => `Tâche créée : ${title}`,
  "create-failed": (msg: string) => `Échec de création : ${msg}`,
  "update-failed": (msg: string) => `Échec de mise à jour : ${msg}`,
  "connect-failed": (msg: string) => `Échec de connexion : ${msg}`,
  "sync-failed": (msg: string) => `OpenTodo Shortcodes : échec de connexion — ${msg}`,
  "load-error": (msg: string) => `Impossible de charger les tâches : ${msg}`,
  "connected": (version: string) => `Connecté à OpenTodo ${version}`,
  "settings.connected-desc": (url: string, user: string, version: string) =>
    `Connecté à ${url} en tant que ${user} · OpenTodo ${version}`,
};
