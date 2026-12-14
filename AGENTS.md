# weekly-advisor-kit — conventions agents

Kit de distribution du plugin OpenCode **weekly-advisor** : revue hebdomadaire des
sessions d'agents de code — collecte télémétrique, audit qualité, veille écosystème,
drafting de skills, remédiation harness-eval et rapport final HTML/MD.
Le moteur de calcul est 100 % déterministe (Python) ; le LLM n'intervient que sur les
étapes qualitatives encadrées par des skills et des contrats anti-hallucination.

## Navigation

- `README.md` — présentation, prérequis, installeur manifeste, usage, gate CI complète
- `INSTALL.md` — installation détaillée (installeur, config, cron, dépannage, sync + drift)
- `INSTALL_PROMPT.md` — installation autonome pilotée par agent (contrat strict)
- `doc/architecture/README.md` — architecture du kit et du pipeline
- `doc/spec/` — spécification fonctionnelle (8 chapitres)
- `CHANGELOG.md` — historique des versions

## Structure

| Chemin | Rôle |
|---|---|
| `.opencode/plugins/weekly-advisor.ts` | Point d'entrée dual `{ id, server, setup }` (V1/V2), sans logique métier |
| `.opencode/plugins/weekly-advisor/` | Cœur neutre TS : `runtime.ts`, `paths.ts`, `preflight.ts`, `types.ts`, `tool-registry.ts` (source de vérité des 21 outils / 19 sous-commandes), `adapters/v1.ts` et `adapters/v2.ts` |
| `.opencode/plugins/weekly-advisor-engine/` | Moteur Python (agrégation, décisions, CLI, règles déclaratives, tests pytest) |
| `.opencode/agents/` | Agents OpenCode (`weekly-advisor`, `weekly-advisor-worker`, `harness-remediator`) |
| `.opencode/commands/` | Commandes OpenCode (`weekly-review.md`, `weekly-report.md`, `harness-remediate.md`) |
| `.opencode/skills/` | Skills du pipeline, une par étape |
| `.harness-eval/rules/` | Règles custom du scanner harness-eval — **ne pas modifier** |
| `scripts/install.mjs` | Installeur manifeste (assets git-tracked, sha256, `install`/`upgrade`/`doctor`/`uninstall`/`--dry-run`) |
| `scripts/tests/` | Contrats Node (`node --test`) : plugin, preflight, smoke, exit, worker, install, sync/drift |
| `scripts/check-flow-docs.mjs` | Gate docs ↔ code G1 (surfaces tools/CLI/artefacts/chaînage/comptes/steps) |
| `scripts/smoke-dual-runtime.mjs` | Smoke harness V1/V2 (`--strict` / `--non-strict` / `--quiet`) |
| `scripts/check-drift.sh`, `scripts/sync-to-target.sh` | Garde anti-drift et synchronisation kit → cible du cron |
| `.github/workflows/ci.yml` | Gate CI complète (jobs `ts`, `test`, `repowise`) |

## Gate CI complète (commandes de référence)

Depuis la racine du dépôt :

```sh
npm run ci
```

`ci` = `typecheck` → `lint` → `test`, soit :

```sh
npm run typecheck     # tsc -p tsconfig.json --noEmit (racine)
npm run lint          # typecheck + cd engine && uv run ruff check .
npm run test:ts       # node --test scripts/tests/plugin-*.test.mjs
npm run test:py       # cd engine && uv run pytest -q && uv run ruff check .
npm run test:scripts  # node --test scripts/tests/*.test.mjs && node scripts/check-flow-docs.mjs
npm run smoke         # node scripts/smoke-dual-runtime.mjs --non-strict --quiet
```

Vérifications additionnelles exécutées par la CI :

```sh
# Job ts : paquet plugin (Node 24)
npm --prefix .opencode ci
npm --prefix .opencode/plugins/weekly-advisor run typecheck
npm --prefix .opencode/plugins/weekly-advisor test

# Job test : matrice Ubuntu + Windows, lint/format/tests/packaging
cd .opencode/plugins/weekly-advisor-engine
uv sync --frozen --all-extras
uv run ruff check .
uv run ruff format --check .
uv run python -m pytest -q
uv build

# Smoke strict V1/V2 (opt-in, binaires requis ; sinon garde shell → skip)
OPENCODE_V1_BIN=... OPENCODE_V2_BIN=... node scripts/smoke-dual-runtime.mjs --strict --quiet

# Garde anti-drift (SKIP explicite si la cible n'existe pas)
bash scripts/check-drift.sh
```

Comportement CI de `.github/workflows/ci.yml` :

- **`ts`** — installation par lockfile public, typecheck et tests du paquet plugin.
- **`test`** (Ubuntu + Windows) — Python : lint, format, pytest (coverage lcov sur Linux),
  `uv build` et contrôle de la présence de `templates/report_template.md.j2` dans la wheel ;
  Node : validation du point d'entrée dual, contrats `scripts/tests/*.test.mjs` (Ubuntu),
  `check-flow-docs.mjs`, smoke `--non-strict --quiet` puis étape stricte opt-in,
  `check-drift.sh`.
- **`repowise`** — gates `coverage`, `security`, `risk` (non bloquantes au démarrage).

## Règles de contribution

- **Ne supprimer aucun test existant.** Toute correction ou fonctionnalité conserve la
  suite en place ; ajouter ou adapter les tests concernés.
- **Périmètre strict** : ne modifier que les fichiers de la tâche ; ne pas toucher aux
  changements existants d'autres agents ; ne pas commiter hors sujet.
- **Tests moteur uniquement depuis le dossier moteur** (`cd .opencode/plugins/weekly-advisor-engine`) :
  depuis la racine, l'import `tests` échoue (sensibilité au cwd documentée).
- **Extra `dev` obligatoire** pour le moteur : `uv sync --project .opencode/plugins/weekly-advisor-engine --extra dev`.
- **Surface d'outil** : éditer `tool-registry.ts`, jamais le point d'entrée
  `.opencode/plugins/weekly-advisor.ts`. Ajouter un tool = ajouter la sous-commande CLI
  (`cli.py` / façade `cli_commands`) **puis** déclarer son spec dans `tool-registry.ts`.
- **Docs ↔ code** : après tout changement de surface, lancer `node scripts/check-flow-docs.mjs`.
  Les comptes de tests dans `README.md` / `INSTALL.md` / CI doivent rester cohérents
  (un écart est un warning non bloquant, mais les contrats de flux sont bloquants).
- **Règles harness-eval** : ne pas modifier `.harness-eval/rules/portability.yaml`
  (contrainte projet) ; relire `stderr` du scanner après toute montée de version.
- **Installeur** : les assets sont exclusivement les fichiers suivis par git ; ne pas
  ajouter de chemin hors des préfixes de distribution sans mettre à jour
  `scripts/install.mjs` et `scripts/tests/install.test.mjs`. Valider toute modification par
  `node --test scripts/tests/install.test.mjs` (cible temporaire jetable).
- **Format de commit** : [Conventional Commits](https://www.conventionalcommits.org/)
  (`feat:`, `fix:`, `docs:`, `ci:`, `test:`, `chore:`…), un commit par unité logique.
- **Arbre de travail propre** en fin de tâche : aucun fichier non suivi ni modification
  résiduelle hors livrable commité.
- **Données sensibles** : ne jamais commiter de secrets, tokens, chemins personnels
  absolus, ni artefacts locaux (`reports/`, `.venv/`, `node_modules/`, caches).
- **Pas d'écriture en mode plan** ; demander avant toute décision architecturale, tout
  changement de schéma ou toute action destructive (suppression de fichiers suivis, reset,
  réécriture d'historique).
- **Déterminisme** : le moteur ne doit pas appeler de LLM pour les chiffres ; les sorties
  JSON doivent rester reproductibles et porter la provenance (`anchor`, `generated_at`,
  `source`/`sources`, `run_dir`, `artifact_inputs` selon le cas).
- **Statuts** : un `rc=2` bloquant arrête le run sans rapport ; warnings et
  timeout/silence worker restent `rc=1` fail-soft ; une sortie vide n'autorise qu'une
  retry puis `rc=1`.

## Usage

Les étapes s'exécutent via les sous-commandes du plugin (voir `INSTALL.md`).
Chaque skill décrit son étape : sélection des candidats, transcription, veille,
drafting, remédiation, rapport. Vérifier la sortie du scanner harness-eval avant
de déclarer un livrable valide.
