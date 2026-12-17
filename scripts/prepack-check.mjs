#!/usr/bin/env node
/**
 * Gate `prepack` du paquet `opencode-weekly-advisor`.
 *
 * Refuse d'empaqueter si :
 * - `dist/index.js` est absent ;
 * - `dist/index.js` est plus ancien qu'un fichier de `src/` (build périmé) ;
 * - `engine/pyproject.toml` est absent (moteur non copié) ;
 * - `assets/` est absent (assets non copiés).
 *
 * Le message liste la cause exacte et le remède (`npm run build`), pour que la
 * CI et un pack local échouent de la même façon, sans tarball partiel.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PKG = path.join(ROOT, "packages", "opencode-weekly-advisor")
const DIST_INDEX = path.join(PKG, "dist", "index.js")
const SRC = path.join(PKG, "src")
const ENGINE_MANIFEST = path.join(PKG, "engine", "pyproject.toml")
const ASSETS = path.join(PKG, "assets")

/** Échoue avec un message actionnable. */
function fail(reason) {
  process.stderr.write(`prepack-check: ${reason}\n  remède : npm --prefix packages/opencode-weekly-advisor run build\n`)
  process.exit(1)
}

if (!fs.existsSync(DIST_INDEX)) fail(`absent : ${path.relative(ROOT, DIST_INDEX)}`)

/** mtime le plus récent d'un arbre. */
function newestMtime(target) {
  const stat = fs.statSync(target)
  if (!stat.isDirectory()) return stat.mtimeMs
  let newest = stat.mtimeMs
  for (const entry of fs.readdirSync(target)) {
    newest = Math.max(newest, newestMtime(path.join(target, entry)))
  }
  return newest
}

const distMtime = fs.statSync(DIST_INDEX).mtimeMs
if (newestMtime(SRC) > distMtime) fail(`périmé : ${path.relative(ROOT, DIST_INDEX)} plus ancien que src/`)

if (!fs.existsSync(ENGINE_MANIFEST)) fail(`absent : ${path.relative(ROOT, ENGINE_MANIFEST)}`)
if (!fs.existsSync(ASSETS)) fail(`absent : ${path.relative(ROOT, ASSETS)}`)

process.stderr.write("prepack-check ok: dist/index.js à jour, engine et assets présents\n")
