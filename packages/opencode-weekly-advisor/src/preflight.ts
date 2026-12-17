/**
 * weekly-advisor — pré-flight déterministe (neutre, sans SDK).
 *
 * Même ordre de vérification que la version d'origine (moteur → interpréteur →
 * config → comptage `.py`), même `rc` (`0` ou `3`) et message stable : il est
 * affiché tel quel à l'agent et repris par les tests de contrat. Toute
 * reformulation casse `weekly_preflight rc=3 — ...` côté documentation comme
 * côté test.
 *
 * Le message d'échec ne présente pas `WEEKLY_KIT_ROOT` comme la voie nominale :
 * le paquet s'installe (`opencode plugin add opencode-weekly-advisor`) et le
 * moteur se désigne par `WEEKLY_ENGINE_DIR` en développement.
 *
 * Fail-closed : `rc !== 0` ⇒ aucun run. `preflightOrThrow` (voir `runtime.ts`)
 * est le seul point de levée.
 */
import fs from "node:fs"
import path from "node:path"

import {
  defaultEnv,
  engineDirectory,
  ensurePython,
  resolveConfigPath,
  type Env,
} from "./paths.ts"
import type { PreflightResult } from "./types.ts"

/** Nombre de modules `.py` sous le moteur — un moteur vide est un kit mort. */
function countPythonFiles(engine: string): number {
  let pyCount = 0
  const visit = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(child)
      else if (entry.isFile() && entry.name.endsWith(".py")) pyCount += 1
    }
  }
  visit(engine)
  return pyCount
}

/** La config est-elle du JSON lisible ? Absente = valeurs par défaut, donc OK. */
function isConfigUsable(configPath: string): boolean {
  if (!fs.existsSync(configPath)) return true
  try {
    JSON.parse(fs.readFileSync(configPath, "utf8"))
    return true
  } catch {
    return false
  }
}

/**
 * Pré-flight du kit. Jamais d'exception : un kit absent est un `rc=3` porteur
 * d'un message, jamais une exception à propager plus haut dans la pile.
 *
 * @param root racine du kit à valider
 * @param env environnement de lecture, `process.env` par défaut
 * @returns verdict ; `rc === 3` porte `message`
 */
export function preflight(root: string, env: Env = defaultEnv()): PreflightResult {
  const engine = engineDirectory(root, env)
  const engineOk = fs.existsSync(engine) && fs.statSync(engine).isDirectory()
  let pythonOk = false
  let configOk = false
  let pyCount = 0
  let pythonError: string | undefined
  if (engineOk) {
    // Bootstrap paresseux : si le venv manque, `ensurePython` tente
    // `uv sync --project <engine>`. Son échec (uv absent inclus) est un
    // `python_ok=false` explicite, jamais un crash.
    try {
      ensurePython(engine, env)
      pythonOk = true
    } catch (error) {
      pythonError = (error instanceof Error ? error.message : String(error)).split("\n").join(" ")
    }
    configOk = isConfigUsable(resolveConfigPath(engine, env))
    pyCount = countPythonFiles(engine)
  }
  const ok = engineOk && pythonOk && configOk && pyCount > 0
  return {
    rc: ok ? 0 : 3,
    worktree: root,
    engine_ok: engineOk,
    python_ok: pythonOk,
    config_ok: configOk,
    py_count: pyCount,
    ...(ok
      ? {}
      : {
          message:
            `kit weekly-advisor introuvable depuis worktree=${root} ` +
            `(engine=${engine}, engine_ok=${engineOk}, python_ok=${pythonOk}, config_ok=${configOk}, py_count=${pyCount})` +
            `${pythonError ? ` ; python: ${pythonError}` : ""} — ` +
            `installer le plugin (opencode plugin add opencode-weekly-advisor) ` +
            `ou définir WEEKLY_ENGINE_DIR=<moteur weekly-advisor>`,
        }),
  }
}
