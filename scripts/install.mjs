#!/usr/bin/env node
/**
 * weekly-advisor-kit — manifest-based installer.
 *
 * Assets are the distribution payload of the kit, restricted to files tracked by
 * git (`git ls-files`) so local artefacts (coverage, egg-info, node_modules,
 * temporary tests, ...) can never enter the manifest or the installed target.
 * Every asset is hashed with sha256 and recorded in a manifest written next to
 * the installed files:
 *
 *   <target>/.weekly-advisor/manifest.json
 *
 * Subcommands:
 *   --dry-run             list assets + sha256 without writing anything
 *   install               install assets into target
 *   upgrade               update an existing installation (adds/updates/removes)
 *   doctor                verify installed files against their manifest
 *   uninstall             remove files managed by the installed manifest
 *
 * Target defaults to the user's OpenCode config directory:
 *   $XDG_CONFIG_HOME/opencode (fallback: ~/.config/opencode)
 * and can be overridden with `--target <dir>` or `WEEKLY_INSTALL_TARGET`.
 *
 * Exit codes: 0 success/healthy, 1 runtime or health failure, 2 usage error.
 */
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..")
const MANIFEST_REL = path.join(".weekly-advisor", "manifest.json")
const MANIFEST_SCHEMA_VERSION = 1

/** Distribution roots, relative to the repository root. */
const ASSET_PREFIXES = [
  ".opencode/plugins/",
  ".opencode/agents/",
  ".opencode/commands/",
  ".opencode/skills/",
  ".harness-eval/rules/",
]

/** Exact tracked files that are part of the distribution payload. */
const ASSET_FILES = new Set([
  ".opencode/plugins/weekly-advisor.ts",
])

/** Local artefacts that must never appear in a manifest, even if tracked. */
const EXCLUDED_SEGMENTS = new Set([
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".ruff_cache",
  ".mypy_cache",
  "dist",
  "coverage",
  "htmlcov",
  ".git",
  ".idea",
])

class InstallerError extends Error {
  constructor(message, exitCode = 1) {
    super(message)
    this.name = "InstallerError"
    this.exitCode = exitCode
  }
}

/** @param {string} message */
function usageError(message) {
  return new InstallerError(`${message}\nRun: node scripts/install.mjs --help`, 2)
}

function usage() {
  return `weekly-advisor-kit installer

Usage:
  node scripts/install.mjs --dry-run [--target <dir>]
  node scripts/install.mjs install   [--target <dir>]
  node scripts/install.mjs upgrade   [--target <dir>]
  node scripts/install.mjs doctor    [--target <dir>]
  node scripts/install.mjs uninstall [--target <dir>]

Options:
  --target <dir>   Installation root (default: $XDG_CONFIG_HOME/opencode or ~/.config/opencode)
  --dry-run, -n    Show the plan without writing (with install/upgrade/uninstall too)
  --json           Emit machine-readable JSON (dry-run, doctor)
  --help, -h       Show this help

Environment:
  WEEKLY_INSTALL_TARGET   Default target when --target is omitted
`
}

function defaultTarget() {
  const configured = process.env.WEEKLY_INSTALL_TARGET?.trim()
  if (configured) return path.resolve(configured)
  const configHome = process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config")
  return path.resolve(configHome, "opencode")
}

/**
 * Parse CLI arguments.
 * @param {string[]} argv
 */
function parseArgs(argv) {
  let command = null
  let dryRun = false
  let json = false
  let help = false
  let target = null

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--help" || arg === "-h") {
      help = true
    } else if (arg === "--dry-run" || arg === "-n") {
      dryRun = true
    } else if (arg === "--json") {
      json = true
    } else if (arg === "--target") {
      const value = argv[i + 1]
      if (!value || value.startsWith("--")) throw usageError("--target requires a directory")
      target = value
      i += 1
    } else if (arg.startsWith("--target=")) {
      target = arg.slice("--target=".length)
      if (!target) throw usageError("--target requires a directory")
    } else if (arg.startsWith("-")) {
      throw usageError(`unknown option: ${arg}`)
    } else if (command === null) {
      if (!["install", "upgrade", "doctor", "uninstall"].includes(arg)) {
        throw usageError(`unknown command: ${arg}`)
      }
      command = arg
    } else {
      throw usageError(`unexpected argument: ${arg}`)
    }
  }

  if (help) return { command: "help", dryRun, json, target }
  if (command === null) {
    if (!dryRun) throw usageError("missing command")
    return { command: "dry-run", dryRun: true, json, target }
  }
  if (dryRun && command === "doctor") {
    return { command: "doctor", dryRun: true, json, target }
  }
  if (dryRun && (command === "install" || command === "upgrade")) {
    return { command: "dry-run", dryRun: true, json, target, intent: command }
  }
  if (dryRun && command === "uninstall") {
    return { command: "uninstall", dryRun: true, json, target }
  }
  return { command, dryRun, json, target }
}

/** @param {string} target */
function resolveTarget(target) {
  return path.resolve(target ?? defaultTarget())
}

/** @param {string} relPath */
function isExcluded(relPath) {
  const segments = relPath.split("/")
  if (segments.some((segment) => EXCLUDED_SEGMENTS.has(segment))) return true
  if (segments.some((segment) => segment.endsWith(".egg-info"))) return true
  const base = segments[segments.length - 1]
  if (base === ".coverage" || base.startsWith(".coverage.")) return true
  if (base.endsWith(".pyc") || base.endsWith(".pyo") || base.endsWith(".log")) return true
  // Engine test fixtures/tests are development-only, not runtime assets.
  if (relPath.startsWith(".opencode/plugins/weekly-advisor-engine/tests/")) return true
  if (relPath.startsWith(".opencode/plugins/weekly-advisor-engine/reports/")) return true
  return false
}

/** @param {string} relPath */
function isAssetPath(relPath) {
  if (isExcluded(relPath)) return false
  if (ASSET_FILES.has(relPath)) return true
  return ASSET_PREFIXES.some((prefix) => relPath.startsWith(prefix))
}

/** @param {string} relPath */
function assertSafeRelativePath(relPath) {
  if (
    typeof relPath !== "string" ||
    relPath.length === 0 ||
    relPath.startsWith("/") ||
    relPath.includes("\\") ||
    relPath.split("/").some((segment) => segment === ".." || segment === "." || segment === "")
  ) {
    throw new InstallerError(`unsafe manifest path: ${JSON.stringify(relPath)}`)
  }
}

/** @param {string} relPath */
function sha256File(relPath) {
  const absolute = path.join(REPO_ROOT, relPath)
  const hash = createHash("sha256")
  hash.update(fs.readFileSync(absolute))
  return hash.digest("hex")
}

function git(args) {
  try {
    return execFileSync("git", ["-C", REPO_ROOT, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (error) {
    const detail = error?.stderr?.trim() || error?.message || String(error)
    throw new InstallerError(`git ${args[0]} failed: ${detail}`)
  }
}

/**
 * Build the asset manifest from git-tracked files only.
 * @returns {{ schemaVersion: number, name: string, sourceCommit: string | null, assets: Array<{ path: string, sha256: string, size: number }> }}
 */
function buildManifest() {
  const listed = git(["ls-files", "-z"])
  const tracked = listed.split("\0").filter(Boolean)
  const paths = tracked.filter(isAssetPath).sort((a, b) => a.localeCompare(b))

  if (paths.length === 0) {
    throw new InstallerError("no git-tracked assets found (is git ls-files available in this repo?)")
  }

  let sourceCommit = null
  try {
    sourceCommit = git(["rev-parse", "HEAD"]).trim() || null
  } catch {
    sourceCommit = null
  }

  const assets = paths.map((relPath) => {
    assertSafeRelativePath(relPath)
    const absolute = path.join(REPO_ROOT, relPath)
    const stat = fs.statSync(absolute)
    if (!stat.isFile()) throw new InstallerError(`asset is not a regular file: ${relPath}`)
    return { path: relPath, sha256: sha256File(relPath), size: stat.size }
  })

  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    name: "weekly-advisor-kit",
    sourceCommit,
    assets,
  }
}

/** @param {string} target */
function manifestPath(target) {
  return path.join(target, MANIFEST_REL)
}

/** @param {string} target */
function readInstalledManifest(target) {
  const file = manifestPath(target)
  if (!fs.existsSync(file)) return null
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (error) {
    throw new InstallerError(`invalid installed manifest (${file}): ${error.message}`)
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    parsed.schemaVersion !== MANIFEST_SCHEMA_VERSION ||
    !Array.isArray(parsed.assets)
  ) {
    throw new InstallerError(`unsupported installed manifest: ${file}`)
  }
  for (const asset of parsed.assets) {
    if (typeof asset?.path !== "string" || typeof asset?.sha256 !== "string") {
      throw new InstallerError(`corrupt installed manifest entry in ${file}`)
    }
    assertSafeRelativePath(asset.path)
  }
  return parsed
}

/** @param {string} target @param {ReturnType<typeof buildManifest>} manifest */
function writeInstalledManifest(target, manifest) {
  const file = manifestPath(target)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const payload = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    name: manifest.name,
    installedAt: new Date().toISOString(),
    sourceCommit: manifest.sourceCommit,
    assets: manifest.assets,
  }
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8")
  fs.renameSync(tmp, file)
}

/** @param {string} target @param {string} relPath */
function installFile(target, relPath) {
  assertSafeRelativePath(relPath)
  const source = path.join(REPO_ROOT, relPath)
  const destination = path.join(target, ...relPath.split("/"))
  const resolved = path.resolve(destination)
  const resolvedTarget = path.resolve(target)
  if (resolved !== resolvedTarget && !resolved.startsWith(`${resolvedTarget}${path.sep}`)) {
    throw new InstallerError(`refusing to write outside target: ${relPath}`)
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  const mode = fs.statSync(source).mode & 0o777
  const tmp = `${destination}.tmp-${process.pid}`
  fs.copyFileSync(source, tmp)
  fs.chmodSync(tmp, mode)
  if (fs.existsSync(destination) && process.platform === "win32") fs.rmSync(destination, { force: true })
  fs.renameSync(tmp, destination)
}

/** @param {string} target @param {string} relPath */
function removeInstalledFile(target, relPath) {
  assertSafeRelativePath(relPath)
  const destination = path.join(target, ...relPath.split("/"))
  if (!fs.existsSync(destination)) return false
  fs.rmSync(destination, { force: true })
  return true
}

/** @param {string} target @param {string[]} relPaths */
function pruneEmptyDirectories(target, relPaths) {
  const dirs = new Set()
  const root = path.resolve(target)
  for (const relPath of relPaths) {
    let current = path.dirname(path.resolve(target, ...relPath.split("/")))
    while (current.startsWith(`${root}${path.sep}`)) {
      dirs.add(current)
      current = path.dirname(current)
    }
  }
  const manifestDir = path.dirname(manifestPath(target))
  if (manifestDir.startsWith(`${root}${path.sep}`)) dirs.add(manifestDir)
  const ordered = [...dirs].sort((a, b) => b.length - a.length)
  for (const dir of ordered) {
    try {
      fs.rmdirSync(dir)
    } catch (error) {
      if (error?.code !== "ENOTEMPTY" && error?.code !== "ENOENT") throw error
    }
  }
}

/** @param {ReturnType<typeof buildManifest>["assets"]} assets */
function formatAssetLines(assets) {
  return assets.map((asset) => `${asset.sha256}  ${String(asset.size).padStart(8)}  ${asset.path}`)
}

/** @param {string} target @param {ReturnType<typeof buildManifest>} manifest @param {boolean} json */
function printDryRun(target, manifest, json) {
  if (json) {
    console.log(
      JSON.stringify(
        {
          target,
          commit: manifest.sourceCommit,
          assets: manifest.assets.map((asset) => ({ path: asset.path, sha256: asset.sha256, size: asset.size })),
        },
        null,
        2,
      ),
    )
    return
  }
  console.log(`target: ${target}`)
  if (manifest.sourceCommit) console.log(`commit: ${manifest.sourceCommit}`)
  console.log(`assets: ${manifest.assets.length}`)
  for (const line of formatAssetLines(manifest.assets)) console.log(line)
}

/** @param {string} target @param {ReturnType<typeof buildManifest>} manifest @param {{ dryRun?: boolean, forceUpgrade?: boolean }} options */
function doInstall(target, manifest, options = {}) {
  if (options.dryRun) {
    printPlan(target, manifest, options)
    return 0
  }
  fs.mkdirSync(target, { recursive: true })
  for (const asset of manifest.assets) installFile(target, asset.path)
  writeInstalledManifest(target, manifest)
  console.log(`installed ${manifest.assets.length} assets into ${target}`)
  return 0
}

/** @param {string} target @param {ReturnType<typeof buildManifest>} manifest */
function printPlan(target, manifest) {
  console.log(`target: ${target}`)
  if (manifest.sourceCommit) console.log(`commit: ${manifest.sourceCommit}`)
  for (const line of formatAssetLines(manifest.assets)) console.log(line)
  console.log(`plan: install ${manifest.assets.length} assets (dry-run, nothing written)`)
}

/** @param {string} target @param {ReturnType<typeof buildManifest>} manifest */
function doUpgrade(target, manifest) {
  const previous = readInstalledManifest(target)
  if (!previous) {
    throw new InstallerError(`no installed manifest at ${manifestPath(target)} — run install first`, 1)
  }
  const previousByPath = new Map(previous.assets.map((asset) => [asset.path, asset]))
  const nextByPath = new Map(manifest.assets.map((asset) => [asset.path, asset]))
  let added = 0
  let updated = 0
  let unchanged = 0
  for (const asset of manifest.assets) {
    const old = previousByPath.get(asset.path)
    const destination = path.join(target, ...asset.path.split("/"))
    const exists = fs.existsSync(destination)
    if (!old) added += 1
    else if (old.sha256 !== asset.sha256 || !exists) updated += 1
    else if (sha256Destination(destination) !== asset.sha256) updated += 1
    else unchanged += 1
    installFile(target, asset.path)
  }
  let removed = 0
  for (const old of previous.assets) {
    if (nextByPath.has(old.path)) continue
    if (removeInstalledFile(target, old.path)) removed += 1
  }
  writeInstalledManifest(target, manifest)
  pruneEmptyDirectories(
    target,
    previous.assets.filter((old) => !nextByPath.has(old.path)).map((old) => old.path),
  )
  console.log(
    `upgraded ${target}: ${added} added, ${updated} updated, ${removed} removed, ${unchanged} unchanged`,
  )
  return 0
}

/** @param {string} filePath */
function sha256Destination(filePath) {
  const hash = createHash("sha256")
  hash.update(fs.readFileSync(filePath))
  return hash.digest("hex")
}

/** @param {string} target @param {ReturnType<typeof buildManifest>} sourceManifest @param {boolean} json */
function doDoctor(target, sourceManifest, json) {
  const installed = readInstalledManifest(target)
  if (!installed) {
    if (json) {
      console.log(JSON.stringify({ target, healthy: false, reason: "not-installed" }, null, 2))
    } else {
      console.error(`not installed: no manifest at ${manifestPath(target)}`)
    }
    return 1
  }
  const missing = []
  const modified = []
  const ok = []
  for (const asset of installed.assets) {
    const destination = path.join(target, ...asset.path.split("/"))
    if (!fs.existsSync(destination)) {
      missing.push(asset.path)
      continue
    }
    const actual = sha256Destination(destination)
    if (actual !== asset.sha256) modified.push(asset.path)
    else ok.push(asset.path)
  }
  const installedByPath = new Map(installed.assets.map((asset) => [asset.path, asset]))
  const sourceByPath = new Map(sourceManifest.assets.map((asset) => [asset.path, asset]))
  const addedInSource = sourceManifest.assets
    .filter((asset) => !installedByPath.has(asset.path))
    .map((asset) => asset.path)
  const removedInSource = installed.assets
    .filter((asset) => !sourceByPath.has(asset.path))
    .map((asset) => asset.path)
  const outdated = sourceManifest.assets
    .filter((asset) => {
      const current = installedByPath.get(asset.path)
      return current && current.sha256 !== asset.sha256
    })
    .map((asset) => asset.path)

  const healthy =
    missing.length === 0 &&
    modified.length === 0 &&
    addedInSource.length === 0 &&
    removedInSource.length === 0 &&
    outdated.length === 0

  if (json) {
    console.log(
      JSON.stringify(
        {
          target,
          healthy,
          installed: installed.assets.length,
          ok: ok.length,
          missing,
          modified,
          sourceDrift: { added: addedInSource, removed: removedInSource, outdated },
        },
        null,
        2,
      ),
    )
    return healthy ? 0 : 1
  }

  console.log(`target: ${target}`)
  console.log(`manifest: ${manifestPath(target)}`)
  console.log(`assets: ${installed.assets.length} (${ok.length} ok)`)
  if (missing.length) console.log(`missing: ${missing.join(", ")}`)
  if (modified.length) console.log(`modified: ${modified.join(", ")}`)
  if (addedInSource.length) console.log(`not installed yet: ${addedInSource.join(", ")}`)
  if (removedInSource.length) console.log(`obsolete files: ${removedInSource.join(", ")}`)
  if (outdated.length) console.log(`outdated: ${outdated.join(", ")}`)
  if (healthy) {
    console.log("doctor: OK")
    return 0
  }
  console.log("doctor: PROBLEMS FOUND (run upgrade, or reinstall/uninstall as needed)")
  return 1
}

/** @param {string} target @param {boolean} dryRun */
function doUninstall(target, dryRun) {
  const installed = readInstalledManifest(target)
  if (!installed) {
    console.log(`not installed: no manifest at ${manifestPath(target)}`)
    return 0
  }
  if (dryRun) {
    for (const asset of installed.assets) console.log(`remove ${asset.path}`)
    console.log(`plan: uninstall ${installed.assets.length} assets (dry-run, nothing written)`)
    return 0
  }
  let removed = 0
  for (const asset of installed.assets) {
    if (removeInstalledFile(target, asset.path)) removed += 1
  }
  const manifest = manifestPath(target)
  fs.rmSync(manifest, { force: true })
  pruneEmptyDirectories(
    target,
    installed.assets.map((asset) => asset.path),
  )
  console.log(`uninstalled ${removed} assets from ${target}`)
  return 0
}

function main() {
  let parsed
  try {
    parsed = parseArgs(process.argv.slice(2))
  } catch (error) {
    if (error instanceof InstallerError) {
      console.error(`error: ${error.message}`)
      return error.exitCode
    }
    throw error
  }

  if (parsed.command === "help") {
    console.log(usage())
    return 0
  }

  const target = resolveTarget(parsed.target)
  try {
    if (parsed.command === "dry-run") {
      const manifest = buildManifest()
      printDryRun(target, manifest, parsed.json)
      return 0
    }
    if (parsed.command === "install") {
      return doInstall(target, buildManifest())
    }
    if (parsed.command === "upgrade") {
      return doUpgrade(target, buildManifest())
    }
    if (parsed.command === "doctor") {
      return doDoctor(target, buildManifest(), parsed.json)
    }
    if (parsed.command === "uninstall") {
      return doUninstall(target, parsed.dryRun)
    }
    throw usageError(`unknown command: ${parsed.command}`)
  } catch (error) {
    if (error instanceof InstallerError) {
      console.error(`error: ${error.message}`)
      return error.exitCode
    }
    console.error(`error: ${error?.message ?? String(error)}`)
    return 1
  }
}

process.exitCode = main()
