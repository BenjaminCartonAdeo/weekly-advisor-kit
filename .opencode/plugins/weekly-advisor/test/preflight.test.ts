import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import { preflight } from "../preflight.ts"

function makeKit(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wa-preflight-"))
  const engine = path.join(root, ".opencode", "plugins", "weekly-advisor-engine")
  const python =
    process.platform === "win32"
      ? path.join(engine, ".venv", "Scripts", "python.exe")
      : path.join(engine, ".venv", "bin", "python")
  fs.mkdirSync(path.dirname(python), { recursive: true })
  fs.mkdirSync(path.join(engine, "weekly_telemetry_aggregator"), { recursive: true })
  fs.writeFileSync(path.join(engine, "weekly_telemetry_aggregator", "main.py"), "")
  fs.writeFileSync(path.join(engine, "weekly-telemetry-config.json"), "{}")
  fs.writeFileSync(python, "")
  return root
}

test("preflight accepts a complete kit (rc=0, no message)", () => {
  const root = makeKit()
  const result = preflight(root, {})
  assert.equal(result.rc, 0)
  assert.equal(result.engine_ok, true)
  assert.equal(result.python_ok, true)
  assert.equal(result.config_ok, true)
  assert.equal(result.py_count, 1)
  assert.equal(result.message, undefined)
})

test("preflight accepts WEEKLY_PYTHON override", () => {
  const root = makeKit()
  const python =
    process.platform === "win32"
      ? path.join(root, ".opencode", "plugins", "weekly-advisor-engine", ".venv", "Scripts", "python.exe")
      : path.join(root, ".opencode", "plugins", "weekly-advisor-engine", ".venv", "bin", "python")
  fs.rmSync(python)
  const fake = path.join(root, "python-override")
  fs.writeFileSync(fake, "")
  const result = preflight(root, { WEEKLY_PYTHON: fake })
  assert.equal(result.rc, 0)
  assert.equal(result.python_ok, true)
})

test("preflight fails closed with rc=3 and names each broken invariant", () => {
  const missing = fs.mkdtempSync(path.join(os.tmpdir(), "wa-missing-"))
  const missingResult = preflight(missing, {})
  assert.equal(missingResult.rc, 3)
  assert.equal(missingResult.engine_ok, false)
  assert.match(missingResult.message ?? "", /^kit weekly-advisor introuvable depuis worktree=/)
  assert.match(missingResult.message ?? "", /weekly-advisor-engine/)

  const root = makeKit()
  const engine = path.join(root, ".opencode", "plugins", "weekly-advisor-engine")
  fs.writeFileSync(path.join(engine, "weekly-telemetry-config.json"), "{not json")
  const badConfig = preflight(root, {})
  assert.equal(badConfig.rc, 3)
  assert.equal(badConfig.config_ok, false)
  assert.equal(badConfig.engine_ok, true)

  fs.writeFileSync(path.join(engine, "weekly-telemetry-config.json"), "{}")
  fs.rmSync(path.join(engine, "weekly_telemetry_aggregator"), { recursive: true, force: true })
  const noPy = preflight(root, {})
  assert.equal(noPy.rc, 3)
  assert.equal(noPy.py_count, 0)
})
