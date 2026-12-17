#!/usr/bin/env node
/**
 * Synchronise la version du paquet npm `opencode-weekly-advisor` avec le moteur
 * Python, seule source de vérité.
 *
 * Lecture : `.opencode/plugins/weekly-advisor-engine/pyproject.toml` (`[project] version`).
 * Écriture : `packages/opencode-weekly-advisor/package.json` (`version`).
 *
 * Modes :
 * - défaut : réécrit `package.json` si la version diverge (appelé au publish,
 *   jamais commité par le workflow) ;
 * - `--check` : ne touche à rien, exit `1` en cas de divergence — mode CI.
 *
 * Codes de sortie : `0` aligné (ou synchronisé), `1` divergence/erreur,
 * `2` usage invalide.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PYPROJECT = path.join(ROOT, ".opencode", "plugins", "weekly-advisor-engine", "pyproject.toml")
const PACKAGE_JSON = path.join(ROOT, "packages", "opencode-weekly-advisor", "package.json")

/** Semver strict (MAJOR.MINOR.PATCH, pré-release et build facultatifs). */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/** Chemin affichable, relatif à la racine du kit. */
function rel(target) {
  return path.relative(ROOT, target)
}

/** Échoue avec un message actionnable (exit 1). */
function fail(reason) {
  process.stderr.write(`sync-version: ${reason}\n`)
  process.exit(1)
}

/** Usage invalide (exit 2). */
function usage(reason) {
  process.stderr.write(`sync-version: ${reason}\nusage: node scripts/sync-version.mjs [--check]\n`)
  process.exit(2)
}

/**
 * Lit `[project] version` du pyproject, sans dépendance TOML.
 *
 * @returns {string} version déclarée par le moteur
 */
function readEngineVersion() {
  const lines = fs.readFileSync(PYPROJECT, "utf8").split(/\r?\n/)
  let section = ""
  for (const line of lines) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/)
    if (header) {
      section = header[1].trim()
      continue
    }
    if (section !== "project") continue
    const match = line.match(/^\s*version\s*=\s*["']([^"']+)["']/)
    if (match) return match[1]
  }
  fail(`version introuvable dans [project] de ${rel(PYPROJECT)}`)
}

const args = process.argv.slice(2)
for (const arg of args) {
  if (arg === "--check") continue
  if (arg === "--help" || arg === "-h") {
    process.stdout.write(
      "usage: node scripts/sync-version.mjs [--check]\n" +
        "  --check  vérifie l'alignement sans réécrire package.json (exit 1 si divergence)\n",
    )
    process.exit(0)
  }
  usage(`option inconnue : ${arg}`)
}

const engineVersion = readEngineVersion()
if (!SEMVER.test(engineVersion)) {
  fail(`version non semver dans ${rel(PYPROJECT)} : ${JSON.stringify(engineVersion)}`)
}

const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, "utf8"))
const packageVersion = pkg.version

if (packageVersion === engineVersion) {
  process.stdout.write(`sync-version ok: ${engineVersion} (${rel(PACKAGE_JSON)} aligné)\n`)
  process.exit(0)
}

if (args.includes("--check")) {
  process.stderr.write(
    `sync-version: divergence ${rel(PACKAGE_JSON)}=${packageVersion} ≠ ${rel(PYPROJECT)}=${engineVersion}\n` +
      "  remède : node scripts/sync-version.mjs\n",
  )
  process.exit(1)
}

pkg.version = engineVersion
fs.writeFileSync(PACKAGE_JSON, `${JSON.stringify(pkg, null, 2)}\n`)
process.stdout.write(`sync-version: ${packageVersion} -> ${engineVersion} (${rel(PACKAGE_JSON)})\n`)
