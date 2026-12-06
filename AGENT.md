# AGENT.md — conventions du projet

Plugin Obsidian **OpenTodo Shortcodes** (TypeScript, build esbuild → `main.js`).

## Build et tests

- **Toute modification du code source (`src/`) doit être suivie d'un rebuild** (`npm run build` ou script équivalent) pour que `main.js` soit à jour et testable dans Obsidian.
- Lancer les tests (`vitest`) quand cela s'applique avant de considérer le travail terminé.

## Guidelines Karpathy — `skills/karpathy-guidelines/`

Le dossier `skills/` est **gitignoré**. Le texte intégral est dans `skills/karpathy-guidelines/SKILL.md` (source : `multica-ai/andrej-karpathy-skills` sur GitHub) ; ces règles s'appliquent **pour tout ce qu'on fait** dans ce projet. Synthèse :

1. **Réfléchir avant de coder** — ne pas supposer ; expliciter ses hypothèses, demander en cas de doute ; si plusieurs interprétations existent, les présenter au lieu d'en choisir une en silence ; signaler s'il existe une approche plus simple.
2. **Simplicité d'abord** — le minimum de code qui résout le problème ; rien de spéculatif (pas de fonctionnalités au-delà de la demande, pas d'abstractions à usage unique, pas de configurabilité non demandée).
3. **Changements chirurgicaux** — ne toucher que ce qui est nécessaire ; ne pas « améliorer » le code adjacent ; suivre le style existant ; ne nettoyer que ses propres orphelins.
4. **Exécution pilotée par objectif** — définir des critères de succès vérifiables (tests qui reproduisent le bug, etc.) et boucler jusqu'à vérification.

## Journal des modifications — `logs/`

Le dossier `logs/` est **gitignoré** (non versionné). Il contient la mémoire de travail de la session.

- **`logs/YYYY-MM-DD.md`** : une note par jour. À chaque session de modifications, vérifier que la note du jour existe (la créer sinon), puis **ajouter une entrée en fin de liste** :
  - Format de l'entrée : `## Session <heure>` (heure locale, ex. `## Session 14:05`), suivie de la liste des modifications réalisées (fichiers touchés, nature du changement, version/release le cas échéant).
- **`logs/TODO.md`** : mémo des choses prévues. Tenu à jour à chaque session : ajouter les nouvelles tâches prévues, retirer (ou cocher) celles qui sont faites.

## Releases

Voir `VERSIONING.md` pour la procédure de release (script `scripts/`).
