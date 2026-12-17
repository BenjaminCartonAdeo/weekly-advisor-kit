# weekly-advisor-kit

Kit du plugin weekly-advisor : revue hebdomadaire des sessions d'agents de code —
collecte télémétrique, audit qualité, veille écosystème, drafting de skills,
remédiation harness-eval et rapport final.

## Navigation

- `README.md` — présentation et usage général
- `INSTALL.md` — installation, configuration et exécution des étapes
- `doc/architecture/README.md` — architecture du kit et du pipeline
- `doc/spec/` — spec fonctionnelle du plugin (8 chapitres)

## Structure

- `.opencode/skills/` — skills du plugin weekly-advisor, une par étape du pipeline
- `.opencode/plugins/weekly-advisor-engine/` — moteur Python (agrégation, décisions)
- `packages/opencode-weekly-advisor/` — paquet npm du plugin TypeScript (cœur neutre + adaptateurs V1/V2)
- `.opencode/agents/` et `.opencode/commands/` — harnais de travail
- `.harness-eval/rules/` — règles custom du scanner harness-eval (ne pas modifier)
- `scripts/install.mjs` — installeur manifesté (sha256, cible configurable) — voie dev/legacy
- `scripts/sync-version.mjs` — alignement version moteur (`pyproject.toml`) → `packages/opencode-weekly-advisor/package.json` (`--check` pour la CI)
- `scripts/sync-to-target.sh` / `scripts/check-drift.sh` — synchronisation kit → cible cron et garde anti-drift
- `scripts/tests/` — tests de contrat node (`node --test scripts/tests/*.test.mjs`)

## Gate CI et installeur

- **CI** (`.github/workflows/ci.yml`, 3 jobs) : `ts` (npm ci, typecheck + tests du
  paquet plugin TS), `test` (matrice Ubuntu/Windows : ruff check/format, 1212 tests
  pytest + coverage lcov, `uv build` + contenu du wheel, entrée duale Node 24,
  tests de contrat node, gate G1 `check-flow-docs.mjs`, smoke `--non-strict`
  toujours exécuté + smoke strict V1/V2 opt-in, anti-drift `SKIP` si cible absente),
  `repowise` (couverture/sécurité/risque non bloquantes au démarrage, après
  vérification bloquante que le rapport lcov est résolu).
- **Publication npm** (`.github/workflows/publish.yml`, manuel `workflow_dispatch`) :
  `npm ci` → build (`dist/` + `engine/` + `assets/`) → `npm pack` avec assertions de
  contenu → `node scripts/sync-version.mjs` → `npm publish --provenance --access public`.
  Voie d'installation principale : `opencode plugin add opencode-weekly-advisor`
  (ou `"plugins": ["opencode-weekly-advisor"]`).
- **Version & changesets** : `pyproject.toml` du moteur est la source de vérité ;
  `scripts/sync-version.mjs --check` vérifie l'alignement du paquet npm sans écrire
  (`package.json` n'est réécrit qu'au publish, jamais commité). `.changeset/config.json`
  est la configuration minimale changesets (`access: public`, `baseBranch: main`).
- **Installeur manifesté** (voie dev/legacy) : `node scripts/install.mjs <dry-run|install|upgrade|doctor|uninstall>`
  — manifeste `.weekly-advisor-manifest.json` (sha256) construit depuis `git ls-files`
  (seuls les fichiers suivis sont installés), cible via `--target` /
  `$WEEKLY_INSTALL_TARGET` / `$WEEKLY_SYNC_TARGET` (défaut `../Adeo`), codes de
  sortie `0` succès, `1` erreur/problème, `2` usage invalide. Détails : `INSTALL.md` §2.11.

## Usage

Les étapes s'exécutent via les sous-commandes du plugin (voir `INSTALL.md`).
Chaque skill décrit son étape : sélection des candidats, transcription, veille,
drafting, remédiation, rapport. Vérifier la sortie du scanner harness-eval avant
de déclarer un livrable valide.