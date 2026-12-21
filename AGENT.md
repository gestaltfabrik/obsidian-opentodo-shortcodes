# AGENT.md — conventions du projet

Plugin Obsidian **OpenTodo Shortcodes** (TypeScript, build esbuild → `main.js`).

## Build et tests

- **Toute modification du code source (`src/`) doit être suivie d'un rebuild** (`npm run build` ou script équivalent) pour que `main.js` soit à jour et testable dans Obsidian.
- Lancer les tests (`vitest`) quand cela s'applique avant de considérer le travail terminé.

## Journal des modifications — `logs/`

Le dossier `logs/` est **gitignoré** (non versionné). Il contient la mémoire de travail de la session.

- **`logs/YYYY-MM-DD.md`** : une note par jour. À chaque session de modifications, vérifier que la note du jour existe (la créer sinon), puis **ajouter une entrée en fin de liste** :
  - Format de l'entrée : `## Session <heure>` (heure locale, ex. `## Session 14:05`), suivie de la liste des modifications réalisées (fichiers touchés, nature du changement, version/release le cas échéant).
- **`logs/TODO.md`** : mémo des choses prévues. Tenu à jour à chaque session : ajouter les nouvelles tâches prévues, retirer (ou cocher) celles qui sont faites.

## Releases

Voir `VERSIONING.md` pour la procédure de release (script `scripts/`).
