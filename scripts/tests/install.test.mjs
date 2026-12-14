import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TEST_DIR, "..", "..")
const INSTALLER = path.join(REPO_ROOT, "scripts", "install.mjs")

function runInstaller(args, env = {}) {
  return spawnSync(process.execPath, [INSTALLER, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, ...env },
  })
}

function tempRoot() {
  const base = fs.existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir()
  return fs.mkdtempSync(path.join(base, "wa-install-test-"))
}

test("--dry-run lists tracked assets with sha256 and writes nothing", () => {
  const root = tempRoot()
  const target = path.join(root, "target")
  try {
    const result = runInstaller(["--dry-run", "--target", target])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /^target: /m)
    const lines = result.stdout.split("\n").filter((line) => /^[0-9a-f]{64}\s+\d+\s+/.test(line))
    assert.ok(lines.length > 0, "expected at least one asset line")
    for (const line of lines) {
      const rel = line.trim().split(/\s+/)[2]
      assert.ok(rel, "asset path present")
      assert.doesNotMatch(rel, /(^|\/)(node_modules|\.venv|__pycache__|\.coverage|coverage)(\/|$)/)
      assert.doesNotMatch(rel, /\.egg-info\//)
      assert.doesNotMatch(rel, /\/tests\//)
    }
    assert.equal(fs.existsSync(target), false, "dry-run must not create target")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("install → doctor → upgrade → uninstall on a temporary target", () => {
  const root = tempRoot()
  const target = path.join(root, "target")
  try {
    const dry = runInstaller(["--dry-run", "--target", target, "--json"])
    assert.equal(dry.status, 0, dry.stderr)
    const dryJson = JSON.parse(dry.stdout)
    const tracked = new Set(
      execFileSync("git", ["-C", REPO_ROOT, "ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean),
    )
    for (const asset of dryJson.assets) {
      assert.ok(tracked.has(asset.path), `asset must be git-tracked: ${asset.path}`)
      assert.match(asset.sha256, /^[0-9a-f]{64}$/)
    }
    assert.equal(fs.existsSync(target), false)

    const install = runInstaller(["install", "--target", target])
    assert.equal(install.status, 0, install.stderr)
    const manifestFile = path.join(target, ".weekly-advisor", "manifest.json")
    assert.ok(fs.existsSync(manifestFile))
    const installed = JSON.parse(fs.readFileSync(manifestFile, "utf8"))
    assert.equal(installed.assets.length, dryJson.assets.length)
    assert.ok(fs.existsSync(path.join(target, ".opencode", "plugins", "weekly-advisor.ts")))

    const doctor = runInstaller(["doctor", "--target", target])
    assert.equal(doctor.status, 0, doctor.stdout + doctor.stderr)
    assert.match(doctor.stdout, /doctor: OK/)

    const upgraded = runInstaller(["upgrade", "--target", target])
    assert.equal(upgraded.status, 0, upgraded.stderr)
    assert.match(upgraded.stdout, /0 added, 0 updated, 0 removed/)

    const firstAsset = installed.assets[0].path
    fs.appendFileSync(path.join(target, ...firstAsset.split("/")), "\ntampered\n")
    const broken = runInstaller(["doctor", "--target", target])
    assert.equal(broken.status, 1)
    assert.match(broken.stdout, /modified:/)

    const repaired = runInstaller(["upgrade", "--target", target])
    assert.equal(repaired.status, 0, repaired.stderr)
    assert.equal(runInstaller(["doctor", "--target", target]).status, 0)

    const uninstall = runInstaller(["uninstall", "--target", target])
    assert.equal(uninstall.status, 0, uninstall.stderr)
    assert.equal(fs.existsSync(manifestFile), false)
    assert.equal(fs.existsSync(path.join(target, ".opencode", "plugins", "weekly-advisor.ts")), false)

    const again = runInstaller(["uninstall", "--target", target])
    assert.equal(again.status, 0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
