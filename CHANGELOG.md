# Changelog

Tous les changements notables de ce projet sont documentés dans ce fichier.

Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) et le
projet adhère au [Versionnage sémantique](https://semver.org/lang/fr/).

**Source de vérité de la version** : `.opencode/plugins/weekly-advisor-engine/pyproject.toml`
(et `__version__` dans `weekly_telemetry_aggregator/__init__.py`). Le paquet
TypeScript `.opencode/plugins/weekly-advisor` reprend la même version ; une
release ne fait bouger qu'un seul numéro. Aucun tag git n'existe à ce jour.

## [Unreleased]

## [0.4.1] - 2026-12-14

### Added

- Artefact du paquet `.opencode/plugins/weekly-advisor` déclaré :
  - `files` limité aux modules TypeScript livrés (`paths.ts`, `preflight.ts`,
    `runtime.ts`, `tool-registry.ts`, `types.ts`, `adapters/*.ts`) : les tests
    (`test/`), `tsconfig.json`, `node_modules/` et le lockfile sont exclus ;
  - `exports` explicite pour les modules publics (`./runtime`,
    `./tool-registry`, `./paths`, `./preflight`, `./types`, `./adapters/v1`,
    `./adapters/v2`, `./package.json`) ;
  - `sideEffects: false`.

### Notes

- `version` reste `0.4.1`, alignée sur le moteur Python (`weekly-advisor-engine`
  0.4.1), seule source de vérité.
- Pas d'export `"."` : le point d'entrée chargé par OpenCode est le fichier
  voisin `.opencode/plugins/weekly-advisor.ts`, hors du répertoire du paquet et
  donc hors de l'artefact npm. Le paquet reste local-only (`private: true`) et
  distribué par copie de fichiers via le kit.
- Vérifié avec `npm pack --dry-run` : l'artefact contient `package.json`, les
  cinq modules racine et les deux adaptateurs, sans test ni `tsconfig.json`.
