/**
 * weekly-advisor — résolution des chemins du kit (neutre, sans SDK).
 *
 * Aucune dépendance à un SDK : ce module ne connaît que `node:path` /
 * `node:fs` / `node:child_process` et l'environnement fourni. Les adaptateurs
 * s'en servent pour construire leur {@link RuntimeApi}, ce qui garantit une
 * seule implémentation de la résolution de racines.
 *
 * Deux layouts coexistent :
 * - **paquet npm** (nominal) : le moteur Python est livré dans
 *   `<racine-du-paquet>/engine` (`files` du `package.json`) ;
 * - **kit source** (développement) : `WEEKLY_KIT_ROOT` ou `WEEKLY_ENGINE_DIR`
 *   désignent explicitement le moteur.
 *
 * Précédence de racine, du plus prioritaire au moins prioritaire :
 *
 * ```text
 * 1. WEEKLY_KIT_ROOT
 * 2. WEEKLY_ENGINE_DIR          (racine = répertoire parent du moteur)
 * 3. <packageRoot>/engine      (racine déduite de import.meta.url)
 * 4. v1-worktree
 * 5. v1-directory
 * 6. v2-directory
 * 7. v2-project-directory
 * 8. cwd
 * ```
 *
 * La config est lue dans le fichier utilisateur
 * `~/.config/opencode/weekly-advisor/config.json` (ou `$XDG_CONFIG_HOME`), avec
 * repli sur `<moteur>/weekly-telemetry-config.json`. Le JSON runtime produit
 * porte `project_root` (projet courant) et un `output_dir` absolu dans le
 * projet : jamais dans `node_modules`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

import type { EngineLoc } from "./types.ts"

/** Nom du dossier moteur, relatif à la racine du kit ou du paquet. */
export const ENGINE_DIRNAME = "engine"

/** Fichier d'ancre glissante, relatif à `output_dir`. */
export const ANCHOR_FILE = "anchor-last.txt"

/** Timeout du bootstrap `uv sync`, en ms. */
const BOOTSTRAP_TIMEOUT_MS = 120_000

/**
 * Racine du paquet npm, déduite de l'emplacement de ce module :
 * `dist/paths.js` → `..` (racine du paquet), et en source `src/paths.ts` → `..`
 * également. `import.meta.url` est la seule source fiable : le paquet peut être
 * installé dans un `node_modules` arbitraire.
 */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

/**
 * Candidats de racine, du plus prioritaire au moins prioritaire. L'ordre est
 * normatif : il est vérifié par les tests du paquet.
 */
export interface RootCandidate {
  /** Étiquette lisible, utilisée dans les messages d'échec de test. */
  readonly label: string;
  /** Valeur candidate, déjà absolue côté adaptateur. */
  readonly value: string | undefined;
}

/** Environnement effectif, par défaut `process.env`. */
export type Env = Readonly<Record<string, string | undefined>>

/** Abrège `process.env` sans muter l'environnement du processus. */
export function defaultEnv(): Env {
  return process.env
}

/**
 * Expansion `~` alignée sur `Path.expanduser()` côté moteur Python (v6.2.c).
 *
 * @param target chemin pouvant commencer par `~`
 * @returns `os.homedir()` pour `~`, `homedir/<reste>` pour `~/` et `~\`, sinon
 *   la valeur inchangée
 */
export function expandHome(target: string): string {
  if (target === "~") return os.homedir()
  if (target.startsWith("~/") || target.startsWith("~\\")) return path.join(os.homedir(), target.slice(2))
  return target
}

/**
 * Emplacement du moteur pour une racine donnée.
 *
 * `WEEKLY_ENGINE_DIR` est un override explicite (moteur hors paquet, kit
 * source) ; sinon le moteur est `<root>/engine`.
 *
 * @param root racine du kit
 * @param env environnement de lecture, `process.env` par défaut
 * @returns chemin absolu du moteur
 */
export function engineDirectory(root: string, env: Env = defaultEnv()): string {
  const override = env.WEEKLY_ENGINE_DIR?.trim()
  if (override) return path.resolve(expandHome(override))
  return path.join(root, ENGINE_DIRNAME)
}

/** Le candidat porte-t-il réellement un moteur weekly-advisor ? */
export function hasEngineDirectory(candidate: string): boolean {
  return fs.existsSync(path.join(candidate, ENGINE_DIRNAME))
}

/**
 * Résout la racine du kit, fail-closed : si aucun candidat ne contient de
 * moteur, la meilleure estimation est tout de même rendue pour que le
 * préflight puisse rapporter un `rc=3` explicite plutôt que de lever.
 *
 * La racine du paquet est candidate en interne (déduite de `import.meta.url`)
 * et n'est retenue que si elle porte un moteur : un paquet installé sans
 * `engine/` ne peut pas masquer un `WEEKLY_KIT_ROOT` ou un contexte valide.
 *
 * @param candidates sources de racines du contexte, dans l'ordre documenté ;
 *   toute source non applicable est passée `undefined` ou omise
 * @param env environnement de lecture, `process.env` par défaut
 * @param packageRoot racine du paquet (injectable pour les tests)
 * @returns racine du kit
 */
export function resolveKitRoot(
  candidates: readonly RootCandidate[],
  env: Env = defaultEnv(),
  packageRoot: string = PACKAGE_ROOT,
): string {
  const configured = env.WEEKLY_KIT_ROOT?.trim()
  if (configured) return path.resolve(expandHome(configured))
  const engineOverride = env.WEEKLY_ENGINE_DIR?.trim()
  if (engineOverride) return path.dirname(path.resolve(expandHome(engineOverride)))
  for (const candidate of [{ label: "package-root", value: packageRoot }, ...candidates]) {
    if (!candidate.value) continue
    // La racine du paquet n'est retenue que si elle porte un moteur : c'est le
    // seul candidat interne, et un paquet sans engine ne doit pas gagner.
    if (candidate.label === "package-root" && !hasEngineDirectory(candidate.value)) continue
    return candidate.value
  }
  return process.cwd()
}

/**
 * Fichier de config utilisateur : `$XDG_CONFIG_HOME` ou `~/.config`, puis
 * `opencode/weekly-advisor/config.json`.
 *
 * @param env environnement de lecture, `process.env` par défaut
 * @returns chemin absolu du fichier (pas nécessairement existant)
 */
export function userConfigPath(env: Env = defaultEnv()): string {
  const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config")
  return path.join(configHome, "opencode", "weekly-advisor", "config.json")
}

/**
 * Fichier de config livré avec le moteur.
 *
 * @param engine répertoire du moteur
 * @returns `<moteur>/weekly-telemetry-config.json`
 */
export function engineConfigPath(engine: string): string {
  return path.join(engine, "weekly-telemetry-config.json")
}

/**
 * Config effective : utilisateur si présent, sinon celle du moteur.
 *
 * @param engine répertoire du moteur
 * @param env environnement de lecture
 * @returns chemin du fichier à lire (pas nécessairement existant)
 */
export function resolveConfigPath(engine: string, env: Env = defaultEnv()): string {
  const user = userConfigPath(env)
  return fs.existsSync(user) ? user : engineConfigPath(engine)
}

/**
 * Interpréteur du venv du moteur, selon la plateforme.
 *
 * @param engine répertoire du moteur
 * @returns `.venv/bin/python` (POSIX) ou `.venv\\Scripts\\python.exe` (Windows)
 */
export function venvPython(engine: string): string {
  return process.platform === "win32"
    ? path.join(engine, ".venv", "Scripts", "python.exe")
    : path.join(engine, ".venv", "bin", "python")
}

/** Interpréteur déjà présent : `WEEKLY_PYTHON` puis le venv du moteur. */
function existingPython(engine: string, env: Env): string | undefined {
  const explicit = env.WEEKLY_PYTHON?.trim()
  if (explicit && fs.existsSync(explicit)) return explicit
  const venv = venvPython(engine)
  return fs.existsSync(venv) ? venv : undefined
}

/**
 * Interpréteur utilisable, avec bootstrap paresseux : `WEEKLY_PYTHON` →
 * `<engine>/.venv/.../python` → `uv sync --project <engine>`.
 *
 * `uv` absent (ou sync en échec) produit une erreur **explicite** : jamais un
 * crash brut, et jamais un faux vert. Le préflight la convertit en `rc=3`
 * porteur du message ; un appel direct à `resolveEngine` la laisse remonter.
 *
 * @param engine répertoire du moteur
 * @param env environnement de lecture
 * @returns chemin de l'interpréteur
 * @throws si aucun interpréteur n'existe et que le bootstrap échoue
 */
export function ensurePython(engine: string, env: Env = defaultEnv()): string {
  const existing = existingPython(engine, env)
  if (existing) return existing
  const venv = venvPython(engine)
  try {
    execFileSync("uv", ["sync", "--project", engine], {
      cwd: engine,
      env: { ...process.env, ...env },
      stdio: "pipe",
      timeout: BOOTSTRAP_TIMEOUT_MS,
    })
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).split("\n")[0]
    throw new Error(
      `interpréteur Python introuvable et bootstrap « uv sync --project ${engine} » impossible (${detail}) — ` +
        `installer uv, définir WEEKLY_PYTHON, ou créer le venv : uv sync --project ${engine} --extra dev`,
    )
  }
  if (!fs.existsSync(venv)) {
    throw new Error(`bootstrap « uv sync --project ${engine} » terminé sans créer ${venv}`)
  }
  return venv
}

/** Un chemin traverse-t-il un segment `node_modules` ? */
function isInsideNodeModules(target: string): boolean {
  return path.resolve(target).split(path.sep).includes("node_modules")
}

/** Répertoire de sortie par défaut, dans le projet : jamais dans un paquet installé. */
function projectOutputDir(projectRoot: string): string {
  return path.join(projectRoot, ".weekly-advisor", "reports")
}

/**
 * Localise le moteur, l'interpréteur, la config et l'output dir.
 *
 * Le JSON rendu dans {@link EngineLoc.config} est le JSON runtime : `project_root`
 * est le projet courant et `output_dir` est absolu dans le projet. Un
 * `output_dir` explicite absolu est respecté, sauf s'il tombe dans
 * `node_modules` (le paquet installé n'est jamais un répertoire d'écriture) :
 * le défaut projet est alors repris.
 *
 * @param root racine du kit
 * @param env environnement de lecture, `process.env` par défaut
 * @param projectRoot racine du projet pour `output_dir`, `root` par défaut
 * @returns localisation du moteur
 * @throws si le moteur est absent, ou si aucun interpréteur n'est utilisable
 */
export function resolveEngine(root: string, env: Env = defaultEnv(), projectRoot?: string): EngineLoc {
  const engine = engineDirectory(root, env)
  const project = path.resolve(projectRoot ?? root)
  if (!fs.existsSync(engine)) {
    throw new Error(`moteur introuvable: ${engine} (installer le paquet ou définir WEEKLY_ENGINE_DIR)`)
  }
  const python = ensurePython(engine, env)
  const configPath = resolveConfigPath(engine, env)
  let config: Record<string, unknown> = {}
  if (fs.existsSync(configPath)) {
    config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>
  }
  // Expansion `~` des clés de chemins — sémantique identique au moteur Python
  // (`expanduser()`), pour que l'ancre et tout usage TS voient la même racine.
  const expanded = { ...config }
  for (const key of ["project_root", "output_dir", "kit_root"]) {
    const value = expanded[key]
    if (typeof value === "string" && value.startsWith("~")) expanded[key] = expandHome(value)
  }
  const configuredOut = expanded["output_dir"]
  const fallbackOut = projectOutputDir(project)
  const requestedOut =
    typeof configuredOut === "string" && configuredOut.length > 0
      ? path.isAbsolute(configuredOut)
        ? configuredOut
        : path.resolve(project, configuredOut)
      : fallbackOut
  const outputDir = isInsideNodeModules(requestedOut)
    ? isInsideNodeModules(fallbackOut)
      ? (() => {
          throw new Error(`output_dir interdit dans node_modules: ${requestedOut}`)
        })()
      : fallbackOut
    : requestedOut
  expanded["project_root"] = project
  expanded["output_dir"] = outputDir
  return { engine, python, config: expanded, outputDir, configPath }
}
