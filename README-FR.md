# OpenTodo Shortcodes

Plugin Obsidian pour afficher et gérer des tâches [OpenTodo](https://open-todo.app/) directement dans vos notes, via des blocs de code filtrés.

![OpenTodo Shortcodes — bloc de tâches dans une note](assets/opentodo-shortcodes.png)

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/gstltfbrk)

🇬🇧 [Read in English](README.md)

## Pourquoi ?

Vous utilisez OpenTodo pour gérer vos tâches et Obsidian pour vos notes. Ce plugin fait le lien : intégrez un bloc `opentodo` dans n'importe quelle note pour afficher une liste de tâches filtrée, les compléter d'un clic et en créer de nouvelles, le tout synchronisé en temps réel.

Cas d'usage typiques :

- **Note quotidienne :** afficher les tâches du jour avec `due = today` ou `overdue | due = {{date:DD/MM/YYYY}}`
- **Page projet :** lister les tâches d'un projet avec `#MonProjet`, groupées par section
- **Tableau de bord :** combiner plusieurs blocs avec des filtres différents (urgent, en retard, cette semaine…)

## Installation

Depuis Obsidian : **Réglages → Modules complémentaires → Parcourir**, chercher **« OpenTodo Shortcodes »**, installer et activer. Également disponible sur la [page du catalogue officiel](https://community.obsidian.md/plugins/opentodo-shortcodes).

Prérequis : Obsidian **1.13.2 ou supérieur**.

### Manuellement, depuis une release (alternative)

1. Aller sur la [page des releases](https://github.com/gestaltfabrik/obsidian-opentodo-shortcodes/releases)
2. Télécharger les trois fichiers de la dernière version : `main.js`, `manifest.json` et `styles.css`
3. Créer le dossier `<vault>/.obsidian/plugins/opentodo-shortcodes/`
4. Y copier les trois fichiers
5. Dans Obsidian : Réglages → Modules complémentaires → Activer « OpenTodo Shortcodes »

> Les releases sont générées automatiquement par GitHub Actions à chaque nouveau tag. Pour mettre à jour, remplacer les trois fichiers par ceux de la dernière release — ou simplement mettre à jour depuis le panneau Modules complémentaires, qui propose chaque nouvelle release automatiquement.

### Depuis les sources

```bash
git clone https://github.com/gestaltfabrik/obsidian-opentodo-shortcodes.git
cd obsidian-opentodo-shortcodes
npm install
npm run build
```

Copier `main.js`, `manifest.json` et `styles.css` dans le dossier du plugin.


## Configuration

1. Ouvrir **Réglages → OpenTodo Shortcodes**
2. Renseigner l'**adresse du serveur** (ex. : `todo.example.com`)
3. Renseigner le **jeton API** (depuis OpenTodo : Réglages → Intégrations → Jetons API)
4. Cliquer sur **Connecter**

Une fois connecté, l'écran affiche le nom d'utilisateur, la version du serveur et les réglages d'affichage :

| Réglage | Défaut | Effet |
|---|---|---|
| **Modifier les tâches** | activé | Édition du titre, case à cocher, menu contextuel et bouton de sous-tâche dans les blocs. Désactivé : les blocs sont en lecture seule et un clic sur le titre ouvre la tâche dans OpenTodo. |
| **Ajouter des tâches** | activé | Champ de saisie en haut des blocs (la commande « Ajouter une tâche » reste disponible dans tous les cas). |
| **Métadonnées des tâches** | activé | Ligne sous le titre : date, priorité, projet, étiquettes, badges. L'option de bloc `nometa` est prioritaire. |
| **Intervalle d'actualisation (secondes)** | 30 | Fréquence d'interrogation du serveur (minimum 10). |

L'option de bloc `noinput` est prioritaire sur **Ajouter des tâches** ; `nometa` sur **Métadonnées des tâches**.

## Utilisation

Insérer un bloc de code avec le langage `opentodo` :

````markdown
```opentodo
due = today
```
````

Trois commandes sont disponibles depuis la palette de commandes (Ctrl/Cmd+P) :

- **Rafraîchir** — force un échange de synchronisation ;
- **Construire un bloc** — ouvre un configurateur visuel : empilez des conditions de filtre (projet, étiquette, priorité, dates, mots-clés…), combinez-les avec ET/OU, choisissez les options du bloc (tri, limite, sous-tâches…), prévisualisez le code généré et les tâches correspondantes en direct, puis **insérez-le au curseur ou copiez-le dans le presse-papiers** ;
- **Ajouter une tâche** — capture rapide depuis n'importe où dans Obsidian (assignez-lui un raccourci dans Réglages → Raccourcis) : tapez un titre et la syntaxe rapide est analysée en direct — `@étiquette`, `#projet`, `p1`–`p4`, dates… — avec un aperçu de ce qui sera appliqué. Sans `#projet` ni date, la tâche va dans la boîte de réception.

Pendant la saisie d'un token `#projet` ou `@étiquette` dans les champs de saisie (champ du bloc, capture rapide, modale sous-tâche, édition inline d'un titre), un popup de suggestions liste les noms existants qui correspondent — naviguez avec les flèches, validez avec Entrée/Tab. Les noms avec espaces sont quotés automatiquement ; un nom inconnu n'est jamais créé.

Le bloc affiche :

- un compteur de tâches (ouvertes / terminées) et, quand le flux temps réel (SSE) est connecté, un point vert (voir [Synchronisation](#synchronisation)) ;
- un champ de saisie pour créer une tâche ;
- la liste des tâches correspondant au filtre.

Chaque tâche montre son titre, sa date, sa priorité, son projet et ses étiquettes, ainsi qu'un badge si elle est récurrente ou une habitude. **Cliquez sur le titre d'une tâche pour l'éditer en ligne** (Entrée valide, Échap annule) ; le `+` qui apparaît au survol ajoute une sous-tâche ; la petite icône de lien (ou Ctrl/Cmd+clic) ouvre la tâche dans OpenTodo. À l'enregistrement, la même syntaxe rapide que la création s'applique : `@étiquette`, `#projet`, `p1`–`p4`, dates… sont extraits du texte modifié, le reste devient le titre.

### Éditer les tâches

**Clic droit (menu contextuel)** sur une tâche pour des actions rapides :

- **Éditer la tâche** : éditeur complet en modale — titre, échéance en langage naturel (même grammaire que la création rapide : `demain 15h30`, `dans 3 jours`, `15/01/2027`), priorité, projet, étiquettes et description ; identique sur ordinateur et mobile
- **Replanifier** : pour aujourd'hui, demain, dans une semaine, ou retirer la date
- **Priorité** : P1 à P4
- **Étiquettes** : ajouter/retirer une étiquette synchronisée (✓ marque celles déjà posées)
- **Modifier le titre** : édition en ligne (idem clic sur le titre)
- **Ajouter une sous-tâche** : hérite du projet et de la date du parent
- **Supprimer** (avec confirmation)

## Syntaxe des filtres

Les filtres utilisent la syntaxe de requête d'OpenTodo. Ils sont évalués côté client sur l'ensemble des tâches synchronisées. **Les mots-clés et les valeurs de date sont compris en français et en anglais** (voir [Syntaxe française](#syntaxe-française)).

### Opérateurs logiques

| Syntaxe | Description |
|---------|-------------|
| `&` | ET |
| `\|` | OU |
| `!` | NON |
| `(…)` | Groupement |

### Filtres disponibles

| Filtre | Exemple | Description |
|--------|---------|-------------|
| `#projet` | `#Travail` | Tâches du projet |
| `##projet` | `##Travail` | Tâches du projet et de ses sous-projets |
| `@étiquette` | `@urgent` | Tâches avec l'étiquette |
| `p1` à `p4` | `p1` | Tâches de priorité 1 (haute) à 4 (normale) |
| `due = …` | `due = today` | Date d'échéance |
| `deadline = …` | `deadline <= friday` | Date limite |
| `created = …` | `created = this week` | Date de création |
| `start = …` | `start > today` | Date de début |
| `overdue` | `overdue` | Tâches en retard |
| `today` | `today` | Tâches du jour |
| `tomorrow` | `tomorrow` | Tâches de demain |
| `no date` | `no date` | Tâches sans date |
| `no project` | `no project` | Tâches sans projet |
| `no labels` | `no labels` | Tâches sans étiquette |
| `someday` | `someday` | Tâches « un jour » |
| `blocked` | `blocked` | Tâches bloquées |
| `completed` | `completed` | Tâches terminées |
| `search:texte` | `search:facture` | Recherche dans le titre et les notes |
| `section:nom` | `section:En cours` | Tâches d'une section |
| `energy:niveau` | `energy:deep` | Niveau d'énergie (`deep`, `medium`, `low`) |
| `assignee:…` | `assignee:none` | Assignée à quelqu'un (`any`), à personne (`none`), ou à un identifiant de compte donné (jokers acceptés) — `assigné:` accepté aussi |
| `estimate …` | `estimate > 30` | Estimation en minutes — `estimate:90`, `estimate > 30`, `estimate <= 2h` |
| `no estimate` | `no estimate` | Tâches sans estimation (`sans estimation`) |
| `has subtasks` | `has subtasks` | Tâches ayant au moins une sous-tâche (`avec sous-tâche`) |
| `no subtasks` | `no subtasks` | Tâches sans sous-tâche (`sans sous-tâche`) |

### Valeurs de date

| Valeur | Exemple |
|--------|---------|
| `today`, `tomorrow`, `yesterday` | Dates relatives |
| Jours de la semaine | `monday`, `friday` |
| `DD/MM/YYYY` | `05/12/2026` |
| `YYYY-MM-DD` | `2026-12-05` |
| `N days` / `N days ago` | `3 days`, `7 days ago` |
| `this/last/next week/month/quarter` | `this week`, `next month` |

### Opérateurs de comparaison

`<`, `<=`, `=`, `>=`, `>`, `before`, `after`

### Exemples

```
overdue | due = today
```

```
#Travail & p1
```

```
due >= today & due <= friday & !completed
```

```
##Projets & @urgent
```

## Options du bloc

Les options se placent sur des lignes séparées dans le bloc, en plus du filtre :

````markdown
```opentodo
#MonProjet
sections
subtasks
sort: due
more: 10
```
````

### Tableau des options

| Option | Description | Combinable avec |
|--------|-------------|-----------------|
| `sort: priority` | Tri par priorité puis par date (par défaut) | toutes |
| `sort: due` | Tri par date d'échéance | toutes |
| `sort: created` | Tri par date de création | toutes |
| `sort: title` | Tri alphabétique | toutes |
| `sort: … desc` | Inverse n'importe quel tri (ex. `sort: due desc`) | toutes |
| `limit: N` | Affiche uniquement les N premières tâches | `sort`, `sections`, `subtasks` |
| `more: N` | Affiche N tâches puis un bouton « Voir plus » qui en charge N de plus | `sort`, `sections`, `subtasks` |
| `subtasks` | Affiche les sous-tâches indentées sous leur parent | `sort`, `limit`, `more`, `sections` |
| `sections` | Groupe les tâches par section avec en-têtes | `sort`, `limit`, `more`, `subtasks` |
| `show: completed` | Inclut les tâches terminées (barrées en fin de liste) | toutes |
| `noinput` | Masque le champ de création (dashboards lecture seule, vues projetées) | toutes |
| `nometa` | Masque la ligne de métadonnées (date, priorité, projet, étiquettes, badges) — rendu titre seul | toutes |

> **Note :** `limit` et `more` sont mutuellement exclusifs. Si les deux sont présents, `limit` a priorité.
>
> Avec `sections`, `limit` et `more` s'appliquent **par section**.

## Création rapide de tâches

Le champ de saisie en haut du bloc permet de créer des tâches avec une syntaxe rapide :

| Syntaxe | Effet |
|---------|-------|
| `#Projet` | Assigne au projet (s'il existe dans OpenTodo) |
| `#"Nom avec espaces"` | Projet dont le nom contient des espaces |
| `@Étiquette` | Ajoute l'étiquette |
| `@"Nom avec espaces"` | Étiquette avec espaces |
| `p1`, `p2`, `p3`, `p4` | Définit la priorité |
| `14:00`, `9h`, `15h30` | Définit une heure (appliquée à la date d'échéance) |
| `demain`, `lundi`, `vendredi`… | Date relative (français et anglais) |
| `aujourd'hui`, `après-demain`, `hier` | Dates en français |
| `ce soir`, `dans 3 jours`, `il y a 2 jours` | Phrases de date |
| `05/12/2026` | Date absolue DD/MM/YYYY |
| `2026-12-05` | Date absolue YYYY-MM-DD |

Les éléments reconnus sont retirés du titre de la tâche. Si un `#projet` ou une `@étiquette` n'existe pas dans OpenTodo, le texte reste dans le titre. Si plusieurs dates sont saisies, la **première gagne** et les suivantes restent dans le titre.

Les valeurs saisies ont priorité sur les défauts extraits du filtre. Par exemple, dans un bloc filtré par `#Travail & due = today`, une tâche créée sans `#` ni date héritera du projet « Travail » et de la date du jour.

**Exemple :** `Appeler le client #Travail @urgent p2 demain` crée une tâche « Appeler le client » avec le projet Travail, l'étiquette urgent, la priorité 2 et l'échéance à demain.

## Syntaxe française

Les filtres et la création rapide comprennent les mots-clés et valeurs de date en français. La syntaxe anglaise reste entièrement supportée.

### Mots-clés de filtre

| Français | Anglais |
|----------|---------|
| `aujourd'hui` | `today` |
| `demain` | `tomorrow` |
| `en retard` | `overdue` |
| `terminé` | `completed` |
| `ouvert` | `open` |
| `sous-tâche` | `subtask` |
| `bloqué` / `débloqué` | `blocked` / `unblocked` |
| `sans date` / `sans projet` / `sans étiquette` | `no date` / `no project` / `no labels` |
| `sans estimation` / `sans sous-tâche` / `avec sous-tâche` | `no estimate` / `no subtasks` / `has subtasks` |
| `matin` / `après-midi` / `soir` | `morning` / `afternoon` / `evening` |
| `habitude` / `récurrent` | `habit` / `recurring` |
| `un jour` | `someday` |

### Valeurs de date (après `=`, `<`, `>`, `before`, `after`…)

| Français | Résout en |
|---------|-----------|
| `aujourd'hui`, `demain`, `hier`, `après-demain` | Dates relatives |
| `lundi` … `dimanche` | Jours de la semaine |
| `ce soir` | Aujourd'hui |
| `dans 3 jours` | +3 jours |
| `il y a 2 jours` | −2 jours |
| `3 jours` | +3 jours |
| `cette semaine` / `ce mois` / `ce trimestre` | Période en cours |
| `la semaine dernière` / `le mois prochain`… | Périodes relatives |

### Création rapide

`Appeler le client #Travail @urgent p2 demain` fonctionne comme l'exemple anglais. En plus : `ce soir`, `dans 3 jours`, `il y a 2 jours`, `hier`.

**Exemple :** `Rapport dans 3 jours #Travail` crée une tâche « Rapport » à échéance dans 3 jours, dans le projet Travail.

## Intégration avec les modèles

Le plugin fonctionne avec le module **Modèles** d'Obsidian. Dans un modèle de note quotidienne :

````markdown
## Tâches du jour

```opentodo
overdue | due = {{date:DD/MM/YYYY}}
```
````

La variable `{{date:DD/MM/YYYY}}` est remplacée par la date du jour (ex. : `05/12/2026`) au moment de la création de la note. Le plugin reçoit la date résolue.

## Synchronisation

Le plugin utilise le même protocole de synchronisation que l'application OpenTodo, et toutes ses requêtes passent par le `requestUrl` d'Obsidian (voir [Requêtes réseau](#requêtes-réseau)) :

- **Chargement initial** : tâches, projets, étiquettes et sections sont récupérés au démarrage — un cache local affiche instantanément le dernier état connu en attendant ;
- **Sync exchange** incrémental par curseur pour rattraper les changements faits ailleurs ;
- **Polling** : toutes les **30 secondes** par défaut. Modifiable via le réglage **Intervalle d'actualisation (secondes)** (minimum 10).

### Limite connue : pas de temps réel

Les changements faits dans l'application OpenTodo (ou sur un autre appareil) ne sont **pas poussés** vers Obsidian : ils apparaissent au polling suivant, soit jusqu'à *Intervalle d'actualisation* secondes plus tard. Les changements faits **dans** Obsidian sont appliqués immédiatement (le bloc se redessine tout de suite) — seul le sens « serveur → Obsidian » attend le polling.

Un chemin temps réel existe dans le code (Server-Sent Events sur `GET /api/v1/sync/events`) et rendrait les mises à jour instantanées. Il exige `fetch()` et non `requestUrl` — `requestUrl` bufferise toute la réponse et ne sait pas streamer — et `fetch` est soumis au CORS : la requête part de l'origine `app://obsidian.md` d'Obsidian. Les serveurs OpenTodo standards ne répondent pas à ce préflight (`OPTIONS` → `405`, aucun `Access-Control-Allow-Origin`), donc le flux reste inactif et le plugin interroge le serveur. Un point vert apparaît dans l'en-tête du bloc quand le flux est actif.

**Serveurs auto-hébergés** : on peut activer le flux côté serveur en répondant au préflight CORS sur `/api/v1/sync/events` avec `Access-Control-Allow-Origin: app://obsidian.md` et `Access-Control-Allow-Headers: authorization, accept, cache-control` (une règle de reverse-proxy devant l'API fait aussi l'affaire). C'est une configuration propre à chaque installation, que tout le monde ne peut pas (ou ne sait pas) faire — c'est pourquoi le plugin retombe sur le polling au lieu de l'exiger. Si OpenTodo envoie un jour ces en-têtes par défaut, le temps réel fonctionnerait sans rien changer.

Les tâches créées depuis Obsidian portent une origine `obsidian` avec un lien `obsidian://` qui permet de retrouver la note source depuis OpenTodo.

## Requêtes réseau

Le plugin ne parle qu'**à votre serveur OpenTodo** — plus une image de badge statique — et n'envoie rien ailleurs. Tout passe par le `requestUrl` d'Obsidian (donc suit ses réglages de proxy), sauf le flux temps réel optionnel :

| Requête | Quand |
|---|---|
| `GET /healthz`, `GET /api/v1/me` | **Connecter** (réglages) : tester les identifiants, afficher la version du serveur |
| `GET /api/v1/tasks`, `/api/v1/projects`, `/api/v1/labels`, `/api/v1/sections` | au démarrage (chargement initial) |
| `POST /api/v1/sync` | synchronisation incrémentale : au démarrage, à chaque polling, et au clic sur Rafraîchir |
| `POST /api/v1/tasks` | création d'une tâche ou d'une sous-tâche |
| `PATCH /api/v1/tasks/{id}` | modification d'une tâche : titre inline, éditeur, complétion, réouverture, menu contextuel |
| `DELETE /api/v1/tasks/{id}` | suppression d'une tâche |
| `GET /api/v1/sync/events` | flux temps réel, via `fetch` — voir *Limite connue* ci-dessus (échoue silencieusement sans en-têtes CORS côté serveur) |
| `https://img.shields.io/…` | l'image du badge « Buy Me a Coffee » sur la page de réglages (image statique, tierce) |

Chaque requête vers votre serveur porte votre jeton API dans un en-tête `Authorization: Bearer …` et part vers l'adresse que vous avez configurée. Aucune télémétrie, aucune analytique, aucun autre endpoint.

## Soutenir le projet

Si ce plugin vous est utile au quotidien, vous pouvez me soutenir en m'offrant un café 🙌

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/gstltfbrk)

