import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import { engineConfigPath, engineDirectory, venvPython } from "../src/paths.ts"
import { preflight } from "../src/preflight.ts"

/** Environnement isolé : la config utilisateur réelle ne fuit jamais dans un test. */
function isolatedEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    XDG_CONFIG_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "wa-config-")),
    ...extra,
  }
}

function makeKit(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wa-preflight-"))
  const engine = engineDirectory(root, {})
  const python = venvPython(engine)
  fs.mkdirSync(path.dirname(python), { recursive: true })
  fs.mkdirSync(path.join(engine, "weekly_telemetry_aggregator"), { recursive: true })
  fs.writeFileSync(path.join(engine, "weekly_telemetry_aggregator", "main.py"), "")
  fs.writeFileSync(engineConfigPath(engine), "{}")
  fs.writeFileSync(python, "")
  return root
}

test("preflight accepts a complete kit (rc=0, no message)", () => {
  const root = makeKit()
  const result = preflight(root, isolatedEnv())
  assert.equal(result.rc, 0)
  assert.equal(result.engine_ok, true)
  assert.equal(result.python_ok, true)
  assert.equal(result.config_ok, true)
  assert.equal(result.py_count, 1)
  assert.equal(result.message, undefined)
})

test("preflight accepts WEEKLY_PYTHON override", () => {
  const root = makeKit()
  fs.rmSync(venvPython(engineDirectory(root, {})))
  const fake = path.join(root, "python-override")
  fs.writeFileSync(fake, "")
  const result = preflight(root, isolatedEnv({ WEEKLY_PYTHON: fake }))
  assert.equal(result.rc, 0)
  assert.equal(result.python_ok, true)
})

test("preflight fails closed with rc=3 and names each broken invariant", () => {
  const missing = fs.mkdtempSync(path.join(os.tmpdir(), "wa-missing-"))
  const missingResult = preflight(missing, isolatedEnv())
  assert.equal(missingResult.rc, 3)
  assert.equal(missingResult.engine_ok, false)
  assert.match(missingResult.message ?? "", /^kit weekly-advisor introuvable depuis worktree=/)
  assert.match(missingResult.message ?? "", /opencode plugin add opencode-weekly-advisor/)
  assert.match(missingResult.message ?? "", /WEEKLY_ENGINE_DIR/)
  assert.doesNotMatch(missingResult.message ?? "", /WEEKLY_KIT_ROOT/)

  const root = makeKit()
  const engine = engineDirectory(root, {})
  fs.writeFileSync(engineConfigPath(engine), "{not json")
  const badConfig = preflight(root, isolatedEnv())
  assert.equal(badConfig.rc, 3)
  assert.equal(badConfig.config_ok, false)
  assert.equal(badConfig.engine_ok, true)

  fs.writeFileSync(engineConfigPath(engine), "{}")
  fs.rmSync(path.join(engine, "weekly_telemetry_aggregator"), { recursive: true, force: true })
  const noPy = preflight(root, isolatedEnv())
  assert.equal(noPy.rc, 3)
  assert.equal(noPy.py_count, 0)
})

test("preflight reports an explicit python failure when uv is absent", () => {
  const root = makeKit()
  fs.rmSync(venvPython(engineDirectory(root, {})))
  const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), "wa-no-uv-"))
  const result = preflight(root, isolatedEnv({ PATH: emptyPath }))
  assert.equal(result.rc, 3)
  assert.equal(result.python_ok, false)
  assert.match(result.message ?? "", /python: interpréteur Python introuvable/)
  assert.match(result.message ?? "", /uv sync --project/)
})
