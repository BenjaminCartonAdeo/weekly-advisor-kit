# INSTALL.md — Installation & validation du kit

Guide pas à pas pour installer, configurer et valider `weekly-advisor-kit` sur un poste.
Temps total : ~10 min (hors run complet de test : ~8-12 min).

> **Installation pilotée par agent ?** Utilisez [`INSTALL_PROMPT.md`](INSTALL_PROMPT.md) :
> collez son contenu dans une session OpenCode (substituez `<TARGET>`), ou demandez à un
> agent de lire `https://raw.githubusercontent.com/BenjaminCartonAdeo/weekly-advisor-kit/master/INSTALL_PROMPT.md`
> et de l'exécuter. Ce guide reste la référence humaine (explications, dépannage, cron).

> Vue d'ensemble et architecture : [`README.md`](README.md) · Contrat fonctionnel : [`doc/spec/`](doc/spec/README.md)

## 1. Prérequis (binaires du poste)

| Binaire | Minimum | Installation | Vérification |
|---|---|---|---|
| `opencode` | V1 ≥ 1.18.29 — ou V2 `2.*` (alpha) | `curl -fsSL https://opencode.ai/install \| bash` | `opencode --version` |
| `uv` | — | `curl -LsSf https://astral.sh/uv/install.sh \| sh` | `uv --version` |
| `harness-eval` | ≥ 7.9.0 | `uv tool install harness-eval` — paquet **PyPI**, pas npm | `harness-eval --version` (versions supérieures acceptées ; le doctor alerte sous le minimum ; absent → étape 5 fatale, gate de portabilité du drafting ignorée avec note ⚠) |
| `git`, `python` | ≥ 3.11 | gestionnaire du poste | `git --version`, `python3 --version` |
| `bun` | optionnel | framework officiel | **non requis au runtime** — utile seulement pour éditer le plugin TS (typages `@opencode-ai/plugin`) ; opencode fournit le module au chargement |

**Auth modèle** (une fois par poste) : `opencode auth login` — le modèle est passé par
`--model` (cron, quickstart), jamais en dur dans l'agent.

**Ligne d'opencode** : le kit est dual V1/V2 — V1 supporté `>= 1.18.29 < 2.0.0`
(plancher déclaré dans `.opencode/package.json`, lockfile `1.18.32` ; les
versions `1.18.25`–`1.18.28` ne sont **pas** supportées), V2 `2.*` (alpha) sans
SDK en dépendance (types structurels). Le plugin charge paresseusement
l'adaptateur de la ligne hôte (`server` → V1, `setup` → V2) ; voir §2.9 pour la
validation smoke.

## 2. Étapes

**Voie npm (recommandée, plugin seul).**

```sh
opencode plugin add opencode-weekly-advisor
```

ou dans `opencode.json` : `"plugins": ["opencode-weekly-advisor"]`. Le paquet publié
contient le plugin compilé (`dist/`), le moteur Python (`engine/`) et les assets
Markdown (`assets/`). La configuration (§2.3), les permissions (§2.4) et le run de
validation (§2.5–2.6) restent nécessaires ; les sections de déploiement du kit
complet (§2.10, §2.11) concernent la voie dépôt. Les étapes ci-dessous décrivent
cette voie dépôt (développement / legacy).

### 2.1 Clone

```sh
git clone https://github.com/BenjaminCartonAdeo/weekly-advisor-kit.git && cd weekly-advisor-kit
```

### 2.2 venv + moteur

```sh
uv sync --project .opencode/plugins/weekly-advisor-engine --extra dev
```

Le venv vit dans le projet moteur (`.opencode/plugins/weekly-advisor-engine/.venv`) —
le plugin enveloppe le résout seul, aucune variable d'environnement. L'extra `dev`
est **OBLIGATOIRE** (`pytest`, `ruff`) : sans lui ces outils sont désinstallés et
les tests/lint ne peuvent pas tourner.

### 2.3 Configuration — adaptation OBLIGATOIRE avant tout run

Fichier : `.opencode/plugins/weekly-advisor-engine/weekly-telemetry-config.json`

| Clé | Rôle | Valeur commitée |
|---|---|---|
| `project_root` | **Chemin ABSOLU du repo audité** — celui qui contient `.opencode/` | placeholder `/path/to/weekly-advisor-kit` ✋ |
| `output_dir` | Chemin ABSOLU des artefacts (rapports JSON/MD ; chaque run écrit dans `runs/<date>-<uuid8>/`, alias `runs/current`) | placeholder `/path/to/weekly-advisor-kit/reports` ✋ |
| `html_report_dir` | (optionnel) Dossier du **rapport HTML autonome** publié à chaque assemble — défaut `<project_root>/reports/html` (`weekly-report-latest.html` + copie datée) ; `""` désactive la génération (v6.1) | absent → défaut activé |
| `open_browser` | Ouverture automatique du rapport HTML dans le navigateur après l'assemble — mettre `false`, ou poser la variable d'environnement `WEEKLY_NO_BROWSER=1` pour un cron headless | `true` |
| `kit_root` | (optionnel) Worktree du kit pour la synchro best-effort des drafts auto-rédigés (`commit-draft`, v6.0.l) | absent → désactivé |
| `harness_include` | Profil et globs allowlistés pour l'étape `harness` (projection étendue au harnais détecté) | `advisory` (policy + documentation) |
| `session_sources` | Sources de sessions actives (liste d'objets `{type, ...}` : `opencode`, `claude-code`, `copilot-cli`) ; clé extra `cost_rate_usd_per_mtok` = surcharge du taux d'estimation. **Codex n'est jamais une source de sessions** : cible de drafting seule (`.agents/`) | `[{"type": "opencode"}]` |
| `draft_targets` | Cible de drafting mono-cible : liste de harnais (override), `[]` (legacy toutes cibles), absent/invalide (détection auto par marqueurs) | détection auto |
| `harness_auto_fix_rules` | Règles explicitement autorisées pour l'application automatique | `[]` (aucune) |
| `harness_auto_fix_max_files` | Nombre maximum de fichiers modifiés par remédiation | `1` |
| `git_name` / `git_email` | Identité des commits auto-rédigés (drafting) | `Weekly Advisor` / `weekly-advisor@localhost` (déjà neutres) |

Les deux placeholders sont **volontaires** : tant qu'ils ne sont pas adaptés, `weekly_doctor`
échoue proprement (exit 2) au lieu de lancer un run sur un mauvais chemin.

```sh
sed -i 's|/path/to/weekly-advisor-kit|/home/<TOI>/Dev/weekly-advisor-kit|g' \
    .opencode/plugins/weekly-advisor-engine/weekly-telemetry-config.json
# ou éditez à la main : nano .opencode/plugins/weekly-advisor-engine/weekly-telemetry-config.json
```

> **Installation manuelle** : substituez les **DEUX** placeholders (`project_root` **et**
> `output_dir`). L'installation agent-driven les adapte automatiquement — pas la manuelle.
> Un placeholder oublié est détecté par `weekly_doctor` avec un PROBLEM dédié :
> « config jamais adaptée à cette installation — substituer project_root/output_dir
> dans weekly-telemetry-config.json (placeholders /path/to/ détectés) ».

Toutes les autres clés ont des défauts raisonnables (fenêtre 7 j, budgets, seuils,
veille `watch`). `~` est supporté des deux côtés — le moteur Python (`expanduser()`)
et le plugin TS (`os.homedir()`) l'expandent avec la même sémantique ; un chemin
absolu reste recommandé. Personnalisez `watch` (sources de veille) et les budgets selon votre usage.

#### Lien de configuration vers la racine du kit

Le moteur charge `weekly-telemetry-config.json` depuis le répertoire de travail
(cwd). Quand `project_root` pointe vers un **autre dépôt** que `output_dir`
(cas normal : auditer `service-invoicing-ai-commons`, stocker les rapports
dans `weekly-advisor-kit/reports`), créez un lien depuis la racine du kit :

```sh
ln -s .opencode/plugins/weekly-advisor-engine/weekly-telemetry-config.json weekly-telemetry-config.json
```

Sans ce lien, le run depuis la racine du kit tombe sur les valeurs par défaut,
et les drafts auto-rédigés atterrissent dans le kit au lieu du repo audité.

**Vues groupées (compatibilité)** : en interne, `TelemetryConfig` expose des **vues en
lecture seule** regroupées — `sources`, `storage`, `cost`, `curation` — construites sur
les mêmes champs plats historiques. Le fichier JSON **ne change pas** : mêmes clés,
même forme, aucune migration. Les vues sont un confort de code, pas un nouveau format.

#### Contrat JSON, provenance et statuts

Le transport inter-étapes est exclusivement le fichier JSON daté dans
`<output_dir>/runs/current/` : les gros payloads passent par un chemin de fichier
temporaire, jamais dans `argv`, et ne sont jamais recopiés dans le prompt de join.
La provenance minimale à conserver est `anchor`, `generated_at`, `source` (ou
`sources`), `run_dir` et `artifact_inputs`; les rapports doivent aussi conserver les
pointeurs vers les entrées absentes ou présentes. `start_time` est l'horodatage de
début de chaque worker et `elapsed_s` sa durée wall-clock jusqu'au contrat retour.

Le budget de délégation est dur : coordinateur seul, 3 workers T/V/H maximum,
`K ≤ audit_max_sessions` audits, puis 3 workers D/I/C, sans fan-out. Un worker a
10 min maximum, un passage par étape et 3 tours de diagnostic. Briefing vide ou
incomplet interdit le spawn ; sortie vide = une seule retry, puis `rc=1`.

Blocage exact : tout `rc=2`, crash critique, skill primaire absente (`skills_loaded.ok=false`
sur A/D/C), ou gate non exécutable (timeout, crash scanner, sortie illisible) arrête
le run sans rapport. Un worker silencieux ou timeout est `rc=1` fail-soft ; les
warnings seuls produisent un run partiel (`rc=1`). Les statuts `missing`, `truncated`
et `timeout` sont explicites, avec `worker_status` pour le statut original, et sont
écrits dans `weekly-timings-<date>.json`.

#### Veille : `watch_distill` (étape 2.2) et sources radar

La clé `watch_distill` pilote la **distillation déterministe** de l'écosystème
(étape 2.2) — valeurs commitées par défaut :

| Sous-clé | Rôle | Défaut |
|---|---|---|
| `enabled` | `false` → étape sautée (exit 2, le flux aval retombe sur l'écosystème complet) | `true` |
| `top_n` | Nombre max de fiches candidates écrites | `30` |
| `quotas` | Répartition `{new, improvable, resurfaced}` des fiches | `{12, 8, 5}` |
| `weights` | Poids du scoring (`authority, relevance, freshness, multi_source, traction`) | `{25, 30, 20, 15, 10}` |
| `memory_file` | Mémoire inter-run (JSONL), chemin relatif à `output_dir` | `watch-memory.jsonl` |
| `retention_weeks` | Purge mémoire au-delà de N semaines | `26` |
| `min_candidates` | Seuil sous lequel la skill 3.5 déclenche le filet B (phase 0) | `20` |

Les fiches bloquées sécurité ne sont jamais soumises au LLM : elles vivent dans
l'**annexe sécurité** du findings final (écrite par `watch-validate`, étape 3.6).

Une entrée `"type": "radar"` dans `watch` interroge un serveur MCP déclaré dans
le fichier `opencode.json` **à la racine du projet** (clé `mcp.<name>.url`) —
le kit est livré avec `agents-radar` déjà déclaré ; sans cette déclaration, la
source se dégrade en warning avec repli RSS (`rss_fallback`).
Le profil `strict` limite le lint aux surfaces de politique et aux entrypoints de
plugins ; `advisory` ajoute `packages/opencode-weekly-advisor/src/assets/skills/**/SKILL.md`, leurs références et leurs
exemples. Les chemins sont toujours relatifs au projet et la projection est temporaire.
Les exclusions générées/vendor (`node_modules`, moteur, venv, caches, bytecode,
`.git`, `dist/build/coverage`) restent obligatoires ; `exclude_patterns` ne peut qu'en
ajouter.
Un fichier `.opencode/` qui ne correspond à aucun profil apparaît comme warning dans le
digest (`harness_include.unscoped_files`) au lieu d'être scanné silencieusement.

#### Drafting mono-cible & gate de portabilité

**Placement mono-cible** : chaque projet est rattaché à **un** harnais de drafting,
résolu par détection de marqueurs au `project_root` (priorité `claude-code` >
`opencode` > `copilot-cli` > `codex`), surchargeable par `draft_targets` (`[]` =
mode legacy). Aucun marqueur → défaut `opencode` + warning du doctor (exit 1).

Choisissez explicitement votre harnais cible dans `draft_targets` si vous ne voulez
pas dépendre de la détection automatique. Exemple pour forcer OpenCode :

```json
"draft_targets": ["opencode"]
```

Valeurs possibles : `claude-code`, `opencode`, `copilot-cli`, `codex`.

| Marqueur projet | Harnais | Cibles de projection des drafts |
|---|---|---|
| `.claude/` | claude-code | `.claude/skills` |
| `.opencode/` | opencode | `packages/opencode-weekly-advisor/src/assets/skills` |
| `.github/prompts/` ou `.github/skills/` | copilot-cli | `.github/prompts`, `.github/skills` |
| `.agents/` | codex | `.agents` |

**Zéro symlink** : la projection étape 5 et les artefacts générés sont de vraies
copies, jamais de liens.

**Gate de portabilité** (`weekly_commit_draft`) : avant chaque commit de draft,
`harness-eval skill-verify` est lancé avec `cwd` = **racine projet** (chargement des
règles custom `.harness-eval/rules/portability.yaml`, ids `custom/portability/*`).
- ≥ 1 finding `error` → **commit refusé, fix manuel requis** ;
- warnings seuls → commit autorisé, note jointe ;
- binaire `harness-eval` absent → **note ⚠ gate ignorée** (fail-soft — gap d'install, signalé par le doctor) ;
- timeout, crash du scanner ou sortie illisible → **commit refusé** (« gate non exécutable ») — jamais de faux vert.

**Comportement par artefact (honnête)** : `harness-eval skill-verify` n'inspecte que
les dossiers **skills** (`SKILL.md` + fichiers frères). Pour une **command**, la gate
est **skippée explicitement** — non applicable — et le résultat
  du tool affiche une note de skip visible (« Gate portabilité non applicable aux
commands… ») : le commit part sans gate, jamais de silence ni de faux vert.

**Règles custom partiellement inactives (moteur 7.15.0)** : deux des cinq règles de
`.harness-eval/rules/portability.yaml` sont **skippées silencieusement** (message sur
`stderr`, invisible en usage normal) — `custom/portability/frontmatter-minimal` (« regex
exceeds 256 characters, skipping ») et `custom/portability/no-hardcoded-tool-names`
(« regex looks prone to catastrophic backtracking, skipping »). Seules
`multi-platform-invocation`, `project-relative-paths` et `self-contained-scripts`
restent actives : la gate ne vérifie donc **plus** le frontmatter minimal ni les noms
d'outils codés en dur. Ne pas modifier ce fichier de règles (contrainte AGENTS.md) ;
relire la sortie `stderr` du scanner après toute montée de version.

#### WAVE 2.5 — curation gated et manifeste dry-run

La curation intervient **après la jointure de WAVE 2** (drafting, insights et cohérence)
et **avant le tail** (`report_prep` → assemble). Elle consomme le findings
`weekly-coherence-findings-<date>.json`, le catalogue des skills et les données TTL, puis
écrit le manifeste déterministe `skill-curate-<date>.json` dans `runs/current/`.

**No-apply par défaut :** sans `apply=true`, l'étape est strictement dry-run. Elle ne
déplace, ne supprime, ne fusionne et n'édite aucun skill ou command ; elle produit seulement
le manifeste à vérifier. Une application est hors du chemin automatique et requiert une
validation humaine explicite, puis un appel séparé avec `apply=true`. **Gate politique :
même en `apply`, seule l'action `archive` est exécutée** (déplacement idempotent vers
`_archive/<date>/`, jamais de suppression) ; `merge`, `reference`, `pin`, `delete` et
`recalibrate` restent des propositions, sans opération fichiers. La protection
`origin=user` demeure active. Manifeste absent, illisible ou incohérent : signaler, jamais
appliquer implicitement.

### 2.4 Permissions user + auth (une fois par poste)

```sh
mkdir -p ~/.config/opencode
# ~/.config/opencode/opencode.json :
# { "permission": { "*": "allow" } }
opencode auth login
```

`"*": "allow"` est requis en **non-interactif** : une permission `ask` est auto-rejetée en
run cron (mesuré v5.32).

### 2.5 Validation — tests + doctor

```sh
cd .opencode/plugins/weekly-advisor-engine
uv run python -m pytest -q     # 1212 tests — tout doit passer
cd ../../..
opencode run --agent weekly-advisor --model <votre-modèle> \
    --dir . "Exécute weekly_doctor et donne son verdict"
```

Le résultat de l'exécution `pytest` est la **source de vérité** : la validation
est réussie si les tests exécutés passent. Pour diagnostiquer une variation du
décompte, lancer explicitement `uv run python -m pytest --collect-only -q`
depuis le dossier moteur ; cette collecte est informative et ne remplace pas
l'exécution. Un **count mismatch** entre documentation, collecte et exécution
est un avertissement seulement, jamais un motif de blocage. En revanche, les
contrats de gate restent bloquants : échec du doctor bloquant, d'une gate docs ↔
code, du lint/format requis ou de la gate de portabilité arrête la validation ou
refuse le commit selon l'étape.

Attendu : **« Kit OK ... Prêt pour un run »** (exit 0). Sinon, les causes sont listées
(exit 1 = avertissements, exit 2 = blocant — voir §6 Dépannage).

`--model` est explicite : en non-interactif, sans modèle résolu par la config, le run
échoue.

### 2.6 Run complet de test (recommandé)

```sh
opencode run --port 4097 --agent weekly-advisor --model <votre-modèle> \
    --dir . "Lance la revue hebdomadaire"
```

- Durée : ~8-12 min (orchestration parallèle en waves de subagents ; `weekly_harness` ≈ 100 s à elle seule)
- Artefact attendu : le **rapport HTML** `<project_root>/reports/html/weekly-report-<date>.html`
  (+ `weekly-report-latest.html`) — il s'ouvre automatiquement dans votre navigateur ;
  l'archive `<output_dir>/runs/current/weekly-report-<date>.md` (alias stable `runs/current/`)
  reste **le signal** du run. Cron headless ? Exportez `WEEKLY_NO_BROWSER=1`
- Si un run a déjà eu lieu aujourd'hui : les données du jour sont exclues des totaux et le
  drafting aura 0 candidat (comportement normal) — pour un run pleinement informatif,
  lancer le premier run un lundi avec une semaine d'historique

### 2.7 Cron (production)

```cron
SHELL=/bin/bash
PATH=/home/<TOI>/.local/bin:/usr/local/bin:/usr/bin:/bin
0 6 * * 1 opencode run --port 4096 --agent weekly-advisor \
    --model <votre-modèle> \
    --dir /home/<TOI>/Dev/weekly-advisor-kit "Lance la revue hebdomadaire" \
    >> /var/log/weekly-advisor.log 2>&1
```

- **Comportement externe inchangé** : le point d'entrée est identique à l'exécution
  séquentielle historique — seule l'orchestration interne change, le run s'exécute
  désormais en **waves parallèles de subagents** (branches télémétrie/veille/harnais
  en parallèle, puis drafting/insights/cohérence). Le signal (rapport présent =
  run terminé, rapport absent = échec), l'exit 1/2 et `WEEKLY_NO_BROWSER` restent
  inchangés ; la durée indicative passe à ~8-12 min
- **Rien de plus sur PATH** : la pipeline résout elle-même python (`<moteur>/.venv/bin/python`)
  et `harness-eval` via le plugin ; seul `git` doit rester résolu (défaut)
- **Signal** : rapport présent = run terminé ; **rapport absent** = échec → alerter ;
  le log contient la cause
- **Cron headless** : exporter `WEEKLY_NO_BROWSER=1` dans la ligne crontab (ou `open_browser: false`
  en config) — sinon l'agent tente d'ouvrir un navigateur à chaque run (tentative sans
  conséquence sur un serveur sans affichage, mais un warning est loggé)
- **Heartbeat externe recommandé** (ex. healthchecks.io) pingé en début de run : seul
  maillon qui alerte si le cron lui-même ne tourne pas (spéc §0.5)

#### Lire un log de run

Le log d'un run (cron §2.7 ou exécution manuelle) mélange la sortie du wrapper
et celle d'opencode. La colonne « statut » du renderer opencode peut afficher
`Unknown` :

```text
⚙ weekly_preflight Unknown
⚙ weekly_report_contract Unknown
✗ weekly_report_assemble {"anchor":"2026-10-03"} failed
```

`Unknown` **n'est pas un statut d'échec** : opencode rend l'**argument** de
l'appel d'outil, pas son résultat — un outil appelé sans argument affiche donc
`Unknown`. Les quatre outils du kit qui ne prennent aucun argument
(`weekly_preflight`, `weekly_doctor`, `weekly_report_contract`,
`weekly_self_cost`) apparaissent tous ainsi dans un run sain. Le statut réel
d'une ligne est porté par son **préfixe** :

| Préfixe | Statut réel |
|---|---|
| `⚙` | exécuté sans erreur (le résultat n'est pas affiché) |
| `✗` | échec de l'outil — la cause suit dans la ligne |
| `FATAL` / `FATALE` | arrêt |

Un `✗`/`FATAL` est aussi ce que le wrapper du cron reconnaît comme
**sentinelle** d'échec fatal quand aucun rapport HTML frais n'est produit.
Pour lire un log :
chercher un préfixe `✗` ou `FATAL` réel, jamais un `Unknown` isolé.

### 2.8 Windows

Support natif : le plugin résout l'interpréteur Python dans cet ordre — `WEEKLY_PYTHON`,
puis `<moteur>/.venv/Scripts/python.exe` (layout venv Windows), puis `.venv/bin/python`
(POSIX/WSL). Le venv créé par `uv sync` vit donc en `.venv\Scripts\` sans action de votre
côté, et les flux stdout/stderr sont forcés en UTF-8.

- **Secours** : si le venv vit ailleurs, définir `WEEKLY_PYTHON=C:\chemin\vers\python.exe`
- **Planification** (équivalent du cron §2.7, une ligne) :

```powershell
schtasks /Create /SC WEEKLY /D LUN /ST 06:00 /TN weekly-advisor /TR "opencode run --port 4096 --agent weekly-advisor --model <votre-modele> --dir C:\Dev\weekly-advisor-kit \"Lance la revue hebdomadaire\""
```

- **WSL** : déjà couvert par la doc Linux (§2) — sous WSL, ignorez cette section et suivez
  les étapes POSIX (le venv sera en `.venv/bin/python`, détecté automatiquement).

### 2.9 Compatibilité OpenCode V1/V2 (smoke harness)

Validation des deux runtimes sans hôte (`scripts/smoke-dual-runtime.mjs`) :

```sh
OPENCODE_V1_BIN=/chemin/opencode-v1 OPENCODE_V2_BIN=/chemin/opencode-v2 \
V1_EXPECTED_VERSION=1.19.5 V2_EXPECTED_VERSION=2.4.1 \
node scripts/smoke-dual-runtime.mjs            # strict (défaut)
```

- **Env** : `OPENCODE_V1_BIN`, `OPENCODE_V2_BIN`, `V1_EXPECTED_VERSION`,
  `V2_EXPECTED_VERSION`, `WEEKLY_KIT_ROOT` (racine du kit, sinon découverte
  depuis cwd).
- **Flags** : `--strict` (défaut), `--non-strict`, `--quiet`.
- **Strict (défaut)** : les deux binaires et les deux versions attendues sont
  **obligatoires** ; binaire manquant, binaires identiques ou version attendue
  manquante → refus de démarrer, exit `3`. Tout check en échec → exit `1`.
  Tout passe → exit `0`.
- **Non-strict** : un binaire/version absent produit un verdict `SKIPPED`
  explicite (jamais de `PASSED` silencieux), exit `0`.
- Rapport écrit dans `reports/smoke-dual-runtime-report.json`.

**CI** : `.github/workflows/ci.yml` exécute toujours le self-test `--non-strict`
(il ne peut pas échouer — il ne prouve rien sur de vrais binaires V1/V2).
L'étape stricte de compatibilité est **opt-in** : elle ne tourne que lorsque
les binaires sont provisionnés (`OPENCODE_V1_BIN`/`OPENCODE_V2_BIN`), et la
garde vit dans le shell (`shell: bash`) car un `if:` d'étape GitHub Actions ne
voit pas l'`env:` d'étape — **le CI ne prouve donc pas la compatibilité V1/V2**.

**État de validation réelle** : un run strict avec de vrais binaires a été
exécuté le 2026-09-26 — V1 `1.19.5`, V2 `2.4.1` : identification des binaires,
point d'entrée et contrainte de package passés ; le check registre a alors
rapporté un comptage (0, 0) et le run est sorti en `1`. Le registre charge
aujourd'hui 21/19 via le même loader Node 24 — relancez le smoke strict pour un
verdict à jour.

**Installer les binaires V1 + V2 côte à côte** — `scripts/install-opencode-v2.sh`
fige la V1 (copie immuable versionnée) et installe la V2 **sans jamais écraser
le binaire V1** ni exécuter l'installeur officiel V2 (qui écrase V1) :

```sh
scripts/install-opencode-v2.sh --dry-run    # affiche le plan
scripts/install-opencode-v2.sh --verify     # état courant seul
scripts/install-opencode-v2.sh              # installe/aligne la dernière V2
```

Les données sont isolées par version (`XDG_DATA_HOME`/`XDG_STATE_HOME`/
`XDG_CACHE_HOME` ; `opencode.db` reste lisible par le moteur) ; la config
`~/.config/opencode/` est **partagée volontairement** (aucune clé `plugin`).
`--version <v>`, `--force`, `--keep <n>` disponibles. Puis lancez le smoke strict
ci-dessus pour prouver la coexistence.

### 2.10 Kit → cible du cron (sync + garde anti-drift)

Quand le kit est développé **dans un dépôt** et que le cron tourne **dans un
autre** (ex. `../Adeo`), le dépôt de développement reste la source de vérité et
l'autre doit en être le reflet exact. Sans ça, le cron exécute un moteur
obsolète sans aucun signal.

```sh
scripts/sync-to-target.sh              # plan de transfert — DÉFAUT, n'écrit rien
scripts/sync-to-target.sh --apply      # transfère (cible + rsync requis)
scripts/check-drift.sh                 # verdict : 0 aligné, 1 dérive, 2 usage
```

- **Périmètres — 7 unités**, c'est-à-dire tout ce que le cron exécute pour la
  revue hebdomadaire :

  | # | Unité | Type |
  |---|-------|------|
  | 1 | `.opencode/plugins/weekly-advisor-engine` | répertoire |
  | 2 | `packages/opencode-weekly-advisor/src/assets/skills/weekly*/` | répertoire (une skill par répertoire) |
  | 3 | `packages/opencode-weekly-advisor/src` | répertoire (plugin TypeScript) |
  | 4 | `packages/opencode-weekly-advisor/src/assets/agents` | répertoire (agents) |
  | 5 | `packages/opencode-weekly-advisor/src/assets/commands/weekly-review.md` | **fichier unique** |
  | 6 | `.opencode/plugins/weekly-advisor.ts` | **fichier unique** (point d'entrée) |
  | 7 | `.harness-eval/rules` | répertoire (règles `harness-eval`) |

  Rien d'autre n'est touché — ni `.venv`, ni `reports/`, ni `node_modules/`, ni
  `dist/`, ni caches. Les exclusions s'appliquent sur le **nom de base** à
  n'importe quelle profondeur (pas de motif ancré sur le chemin relatif : un
  `^dist$` ne matche pas `dist/weekly_advisor-0.4.1-py3-none-any.whl`).

  Les unités n° 5 et 6 sont des fichiers, pas des répertoires : elles sont
  traitées explicitement par les deux scripts. Une garde qui les comparerait via
  les helpers répertoire comparerait deux listes vides et renverrait
  « aligné ». L'unité n° 6 est le fichier qu'OpenCode charge pour enregistrer
  les outils du plugin : une version périmée côté cible n'affecte pas les
  unités 1-5, elle casse le plugin entier — silencieusement, verdict vert.
  Les unités 3, 4 et 5 ont été ajoutées après coup — avant, `check-drift.sh`
  pouvait répondre `OK` avec un plugin, des agents et une commande périmés côté
  cron.

  L'unité n° 7 est le seul répertoire du périmètre **hors de `.opencode/`**. Le
  cron ne l'exécute pas : la gate de portabilité (`harness-eval skill-verify`)
  la lit, et elle ne charge les règles que depuis la racine qu'elle résout —
  `WEEKLY_KIT_ROOT`, c'est-à-dire la **cible** côté cron. Un jeu de règles
  périmé côté cible fait donc passer la gate sur des critères qui n'ont plus
  rien à voir avec le kit : commit-draft refusé à tort, ou accepté à tort. Le
  moteur (`harness_scope.py`, `harness_rules_fingerprint`) en fait autant pour
  l'empreinte de baseline. Ni les scripts ni le moteur ne lisaient ce
  répertoire avant cet ajout — un **manque de couverture**, pas une divergence
  observée : les deux copies de `portability.yaml` étaient identiques octet pour
  octet au moment où la 7ᵉ unité a été créée.
  Le test `INSTALL.md §2.10 documente les 7 unités réellement vérifiées`
  verrouille cette table contre les scripts.
- **Cible** : `WEEKLY_SYNC_TARGET` ou `--target <racine>` ; défaut
  `<dirname du kit>/Adeo`. Jamais codée en dur dans les scripts.
- **Tolérances** : `weekly-telemetry-config.json` (valeurs `project_root` /
  `output_dir` propres au poste) et `weekly_advisor.egg-info/SOURCES.txt`
  (artefact de build). Elles sont exclues du verdict **mais signalées** à chaque
  run — une anomalie sur ces chemins reste visible.
- **Quand les lancer** : `--dry-run` avant toute livraison dans la cible ;
  `--apply` une fois le plan validé ; `check-drift.sh` systématiquement (en local
  et en CI). `--apply` refuse de démarrer si la cible n'existe pas.
- **CI** : `.github/workflows/ci.yml` exécute `check-drift.sh`. La cible n'existe
  pas sur un runner GitHub → `SKIP` explicite, exit `0` (pas d'échec rouge). Pour
  un contrôle réel en CI, il faut une étape de checkout de la cible et
  `WEEKLY_SYNC_TARGET` pointant dessus.
- **`rsync` requis uniquement pour `--apply`** : le plan s'affiche sans lui.

### 2.11 Installeur manifesté (`scripts/install.mjs`) — voie dev/legacy

Déploiement reproductible et vérifiable du kit vers une cible, sans `rsync` ni
liste de fichiers codée en dur. Depuis la publication npm du plugin, l'installation
standard est `opencode plugin add opencode-weekly-advisor` (voir §2) ; cet
installeur reste la voie de développement et de déploiement du kit complet vers une
cible existante (cron, poste de dev). Le script est en Node (stdlib uniquement) et
s'exécute depuis la racine du kit.

```sh
node scripts/install.mjs dry-run   --target ../Adeo
node scripts/install.mjs install   --target ../Adeo --dry-run
node scripts/install.mjs install   --target ../Adeo
node scripts/install.mjs doctor    --target ../Adeo --json
node scripts/install.mjs upgrade   --target ../Adeo --dry-run
node scripts/install.mjs upgrade   --target ../Adeo
node scripts/install.mjs uninstall --target ../Adeo --dry-run
```

**Manifeste sha256.** Le manifeste `.weekly-advisor-manifest.json` est écrit à la
racine de la cible : `{ "version": 1, "algorithm": "sha256", "files": [{
"path", "sha256", "size" }] }`, chemins relatifs POSIX triés. Il est construit à
partir de `git ls-files` : **seuls les fichiers suivis par git** sont installés et
hachés — aucun artefact local (`node_modules`, `__pycache__`, `.coverage`,
`*.egg-info`, tests temporaires) ne peut entrer dans le manifeste, même sur un
arbre de travail sale. Chaque copie est re-hachée après écriture et échoue si le
sha256 diffère de l'attendu. Un fichier suivi absent du disque ou non régulier
(symlink, sous-module) fait échouer la construction du manifeste.

| Sous-commande | Effet | Options |
|---|---|---|
| `dry-run` | Liste les assets et leurs sha256, n'écrit rien | `--json`, `--target` |
| `install` | Copie les assets et écrit le manifeste dans la cible | `--force`, `--dry-run`, `--target` |
| `upgrade` | Applique ajouts/mises à jour/suppressions depuis le kit et élague les fichiers retirés (dossiers vides compris) | `--dry-run`, `--target` |
| `doctor` | Vérifie le manifeste et les hashes de la cible ; signale fichiers manquants, hashes divergents, entrées non suivies par git et mises à jour disponibles | `--json`, `--target` |
| `uninstall` | Supprime les fichiers listés dans le manifeste et le manifeste lui-même (jamais les fichiers étrangers à la cible) | `--dry-run`, `--target` |

- **Cible configurable** : `--target <dir>` (ou `--target=<dir>`) prioritaire,
  puis `$WEEKLY_INSTALL_TARGET`, puis `$WEEKLY_SYNC_TARGET`, puis par défaut
  `<parent du kit>/Adeo`. La cible est résolue en absolu ; elle ne peut pas être
  le kit lui-même, un dossier à l'intérieur du kit ou un dossier qui le contient.
  Tous les chemins du manifeste sont validés et confinés dans la cible.
- **Garde-fous** : `install` refuse une cible déjà porteuse d'un manifeste
  (« utiliser `upgrade` ») et tout fichier cible existant différent (conflits
  listés `CONFLIT <chemin>`, aucune écriture partielle) sauf `--force` ; une cible
  existante non répertoire est refusée. `upgrade` exige un manifeste existant.
- **Options transverses** : `--dry-run` simule `install`/`upgrade`/`uninstall`
  (et se comporte comme la sous-commande `dry-run` seul) ; `--json` n'est accepté
  que par `dry-run` et `doctor` ; `--force` n'a de sens qu'avec `install` ;
  `-h`/`--help` affiche l'aide.
- **Codes de sortie** : `0` succès, `1` erreur ou problème détecté (conflit,
  hash divergent, manifeste absent/invalide), `2` usage invalide (sous-commande
  inconnue, option ou valeur manquante).
- **`doctor`** compare le manifeste installé au manifeste courant du kit : il
  écrit `OK installation saine dans <cible>` (exit `0`) ou `PROBLEM ...` /
  `FAIL ...` (exit `1`), et signale en `INFO` une mise à jour disponible. En
  `--json` : `{ command, target, ok, problems, infos }`.

### 2.12 Gate CI (`.github/workflows/ci.yml`)

La CI GitHub Actions s'organise en trois jobs :

| Job | Déclencheur / OS | Étapes |
|---|---|---|
| `ts` | push, PR, dispatch — Ubuntu, Node 24 | `npm --prefix .opencode ci` (lockfile public, registre npmjs), typecheck du paquet plugin TS, tests du paquet plugin |
| `test` | push, PR, dispatch — matrice Ubuntu + Windows | `uv sync --frozen --all-extras`, `ruff check`, `ruff format --check`, 1212 tests pytest (couverture lcov + upload sur Linux), `uv build` + vérification du contenu du wheel, validation de l'entrée duale Node 24 (`--experimental-strip-types`), tests de contrat node (Ubuntu), gate G1 `check-flow-docs.mjs`, smoke `--non-strict` toujours exécuté, smoke strict V1/V2 opt-in si les binaires sont provisionnés, garde anti-drift (`SKIP` explicite si la cible est absente) |
| `repowise` | après `test` — Ubuntu | vérifie que le rapport lcov téléchargé est résolu (bloquant), puis gates repowise couverture/sécurité/risque en `continue-on-error: true` (non bloquantes au démarrage) |

- Le smoke `--non-strict` de `test` ne prouve rien sur de vrais binaires V1/V2 ;
  le smoke strict reste **opt-in** (variables `OPENCODE_V1_BIN`/`OPENCODE_V2_BIN`
  provisionnées), avec la garde dans le shell `bash` (§2.9). **Le CI ne prouve
  donc pas la compatibilité V1/V2.**
- La garde anti-drift `scripts/check-drift.sh` renvoie `SKIP` exit `0` quand la
  cible du cron n'existe pas sur le runner ; pour un contrôle réel, pointer
  `WEEKLY_SYNC_TARGET` vers une cible checkoutée.
- Les contrats de gate (lint, format, tests de contrat node, G1, packaging,
  résolution du rapport de couverture) sont bloquants ; un écart de décompte de
  tests documenté est seulement un warning (§2.5).
- **Publication npm** : workflow séparé `.github/workflows/publish.yml`, déclenché
  manuellement (`workflow_dispatch`) : `npm ci`, build (`dist/` + `engine/` +
  `assets/`), `npm pack` avec assertions de contenu, `node scripts/sync-version.mjs`
  (version du paquet alignée sur `pyproject.toml`, source de vérité), puis
  `npm publish --provenance --access public`. `node scripts/sync-version.mjs --check`
  vérifie l'alignement sans réécrire `package.json`.

## 3. Mise à jour

Voie npm : `opencode plugin add opencode-weekly-advisor` (ou
`npm update opencode-weekly-advisor`), puis relancer `weekly_doctor`.

Voie dépôt :

```sh
git pull
uv sync --project .opencode/plugins/weekly-advisor-engine --extra dev
cd .opencode/plugins/weekly-advisor-engine && uv run python -m pytest -q
cd ../../..
opencode run --agent weekly-advisor --model <votre-modèle> \
    --dir . "Exécute weekly_doctor et donne son verdict"
```

`doctor` est à relancer après chaque mise à jour (contrat spec §4 — capacité « Diagnostic » et §5.1).

Installation gérée par l'installeur manifesté (§2.11) : `node scripts/install.mjs upgrade --target <cible>`
puis `node scripts/install.mjs doctor --target <cible>` ; en cas de hash divergent côté
cible, `doctor` indique le fichier exact et `upgrade` le réaligne depuis le kit.

## 4. Désinstallation

Voie npm : `npm uninstall opencode-weekly-advisor` (ou retirer l'entrée
`"plugins": ["opencode-weekly-advisor"]` de `opencode.json`).

Voie dépôt :

```sh
crontab -e   # retirer la ligne weekly-advisor
rm -rf <clone>   # supprime venv, moteur, artefacts locaux
rm ~/.config/opencode/opencode.json   # si vous ne voulez pas garder la permission allow
```

Pour une cible installée par le manifeste : `node scripts/install.mjs uninstall --target <cible>`
(retire uniquement les fichiers du manifeste et le manifeste lui-même).

Rien d'autre à nettoyer : aucun service, aucun fichier hors du repo et de `output_dir`.

## 5. Pièges connus

- **Tests** : uniquement depuis le dossier moteur — depuis la racine, l'import `tests`
  échoue (sensibilité au cwd, documentée)
- **Décompte des tests** : le décompte n'est pas une gate. Utiliser `pytest
  --collect-only -q` comme diagnostic explicite ; seul le résultat de l'exécution
  `pytest` fait foi. Un écart de décompte produit un warning, tandis que les
  contrats de gate restent bloquants.
- **Assemble consomme le draft** : un `weekly_report_assemble` réussi supprime
  `weekly-report-draft` — pour un nouvel assemble, relancer `weekly_report_prep` d'abord
  (sinon erreur RC=2 « draft inexistant »)
- **Passe 6.5** : les `weekly-coherence-findings-<date>.json` existants du jour sont
  conservés (archive) — la fraîcheur est garantie au premier run du jour
- **Re-run du même jour** : écrase le summary ; si la fenêtre diffère (> 1 h), la baseline
  insights du run suivant est perdue — le CLI avertit (garde v5.31.c)
- **Auto-exclusion** : le run s'exclut lui-même des totaux (session active + filtre de
  titre `advisor_run_title`) — pas de pollution, mais un 2ᵉ run le même jour est vide

## 6. Dépannage

| Symptôme | Cause | Solution |
|---|---|---|
| doctor : `PROBLEM: project_root ... ne contient pas .opencode/` (exit 2) | config non adaptée (placeholder) | adapter `project_root` (§2.3) |
| doctor : `PROBLEM: output_dir non accessible ... '/path'` (exit 2) | `output_dir` placeholder | adapter `output_dir` (§2.3) |
| `No module named pytest` | install sans l'extra `dev` | `uv sync --project .opencode/plugins/weekly-advisor-engine --extra dev` |
| tool : `venv introuvable: ...` | venv absent | §2.2 |
| tool : `moteur introuvable: ... (structure du kit corrompue)` | `.opencode/` incomplet | re-cloner proprement |
| doctor : `opencode introuvable` | PATH du shell d'appel (cron minimal) | prérequis §1 + PATH du cron |
| doctor : base non détectée / « version d'OpenCode non supportée » | opencode < 1.18, DB jamais initialisée, ou schéma inconnu | mettre à jour opencode ; lancer `opencode` une fois ; `opencode auth login` pour initialiser la base |
| `exit 2` sur un tool | étape bloquée (base verrouillée, schéma, réseau...) | lire le message (dernières lignes remontées par le plugin) ; lancer `weekly_doctor` |
| run complet sans rapport final | exit 2 d'une étape → arrêt sans rapport (par conception) | log du cron : cause exacte |
| modèle non résolu en non-interactif | aucun `--model` ni config modèle | passer `--model` explicitement (quickstart/cron) |
| warning doctor « config introuvable au cwd ni au project_root » | CLI lancé **sans** `--config` hors layout kit | normal en CLI autonome ; via l'agent (qui passe `--config`), ce warning n'apparaît pas (v6.0.a) |

## 7. Développement

```sh
# tests (depuis le dossier moteur)
cd .opencode/plugins/weekly-advisor-engine
uv run python -m pytest -q

# lint python
uvx ruff check weekly_telemetry_aggregator tests

# édition du plugin TS (optionnel) : typages @opencode-ai/plugin
cd .opencode && bun install
```

Le plugin est un **cœur neutre + adaptateurs** : `plugins/weekly-advisor.ts` est le
point d'entrée (`{id, server, setup}`), `plugins/weekly-advisor/` porte la logique
(`tool-registry.ts` = source de vérité unique des 21 tools/19 sous-commandes,
`runtime.ts`, `paths.ts`, `preflight.ts`, `types.ts`) et `plugins/weekly-advisor/adapters/`
charge le runtime (`v1.ts` via `server`, `v2.ts` via `setup`). Éditez `tool-registry.ts`
pour toute surface d'outil — jamais le point d'entrée.

Ajouter un tool = ajouter une sous-commande CLI (`cli.py`) **puis** déclarer son spec dans
`tool-registry.ts` : le CLI reste testable sans opencode, le plugin est une enveloppe sans
logique. Les règles d'audit déclaratives vivent dans
`weekly_telemetry_aggregator/rules/*.md` ; `debug-rule` (CLI seule, non exposée comme tool)
est le playground read-only pour explorer champs, distributions et évaluation d'une règle
sur le run actif.
