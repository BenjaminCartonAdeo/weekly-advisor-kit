# Changelog

Tous les changements notables de ce projet sont documentés dans ce fichier.

Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) et le
projet adhère au [Versionnage sémantique](https://semver.org/lang/fr/).

## [Unreleased]

## [0.4.1] - 2026-12-14

### Added

- Métadonnées de paquet du plugin `.opencode/plugins/weekly-advisor` : liste
  `files` limitée aux modules TypeScript d'exécution (point d'entrée neutre,
  adaptateurs V1/V2, runtime, registre d'outils, chemins, préflight, types),
  hors tests et configuration de compilation.
- Carte `exports` explicite pour les modules publics (`runtime`,
  `tool-registry`, `paths`, `preflight`, `types`, `adapters/v1`,
  `adapters/v2`) et marqueur `sideEffects: false`.
- Scripts `lint`, `ci` et `pack:check` en complément de `typecheck` et `test`.
- Gate CI TypeScript du paquet plugin et tests unitaires Node associés.

### Notes

- Version alignée sur le moteur Python (`weekly-advisor-engine` 0.4.1).
- Paquet toujours local-only (`private: true`) : le plugin est distribué via le
  kit et auto-découvert par opencode, sans publication npm.
