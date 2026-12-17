#!/usr/bin/env node
/**
 * Build du paquet `opencode-weekly-advisor` :
 *
 * 1. `tsc -p packages/opencode-weekly-advisor/tsconfig.json` → `dist/` ;
 * 2. copie du moteur Python `.opencode/plugins/weekly-advisor-engine` →
 *    `packages/opencode-weekly-advisor/engine/` (caches, venv et artefacts
 *    d'exécution exclus : seuls les fichiers source partent dans le tarball) ;
 * 3. copie de `src/assets` → `assets/` (Markdown skills/agents/commands).
 *
 * Les copies sont refaites de zéro à chaque build : aucun fichier supprimé en
 * amont ne peut survivre dans le paquet.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PKG = path.join(ROOT, "packages", "opencode-weekly-advisor")
const ENGINE_SRC = path.join(ROOT, ".opencode", "plugins", "weekly-advisor-engine")
const ENGINE_DST = path.join(PKG, "engine")
const ASSETS_SRC = path.join(PKG, "src", "assets")
const ASSETS_DST = path.join(PKG, "assets")
const TSC = path.join(ROOT, "node_modules", "typescript", "bin", "tsc")

/** Répertoires et fichiers d'exécution jamais livrés. */
const SKIP = new Set([
  ".git",
  ".venv",
  "__pycache__",
  ".pytest_cache",
  ".ruff_cache",
  ".mypy_cache",
  "node_modules",
  "dist",
  "coverage",
  "reports",
])

/**
 * Copie récursive du moteur en excluant les artefacts d'exécution.
 *
 * @param {string} from répertoire source
 * @param {string} to répertoire destination
 */
function copyEngine(from, to) {
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP.has(entry.name) || entry.name.endsWith(".egg-info") || entry.name.endsWith(".pyc")) continue
    const source = path.join(from, entry.name)
    const target = path.join(to, entry.name)
    if (entry.isDirectory()) copyEngine(source, target)
    else if (entry.isFile()) fs.copyFileSync(source, target)
  }
}

execFileSync(process.execPath, [TSC, "-p", path.join(PKG, "tsconfig.json")], {
  cwd: ROOT,
  stdio: "inherit",
})

fs.rmSync(ENGINE_DST, { recursive: true, force: true })
copyEngine(ENGINE_SRC, ENGINE_DST)

fs.rmSync(ASSETS_DST, { recursive: true, force: true })
fs.cpSync(ASSETS_SRC, ASSETS_DST, { recursive: true })

process.stdout.write(`build ok: ${path.relative(ROOT, PKG)}/dist, engine, assets\n`)
