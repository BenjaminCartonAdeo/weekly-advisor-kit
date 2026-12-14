import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import { ANCHOR_FILE } from "../paths.ts"
import { WeeklyRuntime } from "../runtime.ts"

function makeKit(pythonBody = "printf 'ok\\n'\n"): { root: string; python: string; outputDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wa-runtime-"))
  const engine = path.join(root, ".opencode", "plugins", "weekly-advisor-engine")
  const python = path.join(root, "fake-python.sh")
  fs.mkdirSync(path.join(engine, "weekly_telemetry_aggregator"), { recursive: true })
  fs.writeFileSync(path.join(engine, "weekly_telemetry_aggregator", "engine.py"), "# fake\n")
  const outputDir = path.join(root, "reports")
  fs.writeFileSync(
    path.join(engine, "weekly-telemetry-config.json"),
    JSON.stringify({ output_dir: outputDir }),
  )
  fs.writeFileSync(python, `#!/bin/sh\nset -eu\n${pythonBody}`)
  fs.chmodSync(python, 0o755)
  return { root, python, outputDir }
}

test("two runtimes on two roots never share state", () => {
  const a = makeKit()
  const b = makeKit()
  const rtA = new WeeklyRuntime({ location: { v1Worktree: a.root }, env: { WEEKLY_PYTHON: a.python } })
  const rtB = new WeeklyRuntime({ location: { v1Worktree: b.root }, env: { WEEKLY_PYTHON: b.python } })
  assert.equal(rtA.root, a.root)
  assert.equal(rtB.root, b.root)
  assert.equal(rtA.worktree, a.root)
  assert.equal(rtA.engine.outputDir, a.outputDir)
  assert.equal(rtB.engine.outputDir, b.outputDir)
})

test("preflightOrThrow passes on a valid kit and throws the frozen message otherwise", () => {
  const kit = makeKit()
  const rt = new WeeklyRuntime({ location: { v1Worktree: kit.root }, env: { WEEKLY_PYTHON: kit.python } })
  assert.doesNotThrow(() => rt.preflightOrThrow())

  const missing = fs.mkdtempSync(path.join(os.tmpdir(), "wa-rt-missing-"))
  const broken = new WeeklyRuntime({ location: { v1Worktree: missing }, env: {} })
  assert.throws(() => broken.preflightOrThrow(), /^Error: weekly_preflight rc=3 — /)
})

test("anchor is explicit when provided, persisted, stable intra-day and validated on read", () => {
  const kit = makeKit()
  const rt = new WeeklyRuntime({ location: { v1Worktree: kit.root }, env: { WEEKLY_PYTHON: kit.python } })
  assert.equal(rt.anchorArg("2026-01-02T03:04:05Z"), "2026-01-02T03:04:05Z")
  assert.deepEqual(rt.anchorArgs("2026-01-02T03:04:05Z"), ["--anchor", "2026-01-02T03:04:05Z"])

  const first = rt.readOrCreateAnchor()
  assert.match(first, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
  assert.equal(fs.readFileSync(path.join(kit.outputDir, ANCHOR_FILE), "utf8"), first)
  assert.equal(rt.readOrCreateAnchor(), first, "même journée ⇒ ancre stable")

  fs.writeFileSync(path.join(kit.outputDir, ANCHOR_FILE), "not-a-date")
  assert.throws(() => rt.readOrCreateAnchor(), /ancre invalide/)
})

test("runCli trims stdout and surfaces frozen exit error", async () => {
  const ok = makeKit("printf 'hello\\n'\n")
  const okRt = new WeeklyRuntime({ location: { v1Worktree: ok.root }, env: { WEEKLY_PYTHON: ok.python } })
  assert.equal(await okRt.runCli(["doctor"], 10_000), "hello")

  const failing = makeKit("printf 'boom\\n' >&2\nexit 17\n")
  const failRt = new WeeklyRuntime({
    location: { v1Worktree: failing.root },
    env: { WEEKLY_PYTHON: failing.python },
  })
  await assert.rejects(failRt.runCli(["doctor"], 10_000), /weekly_telemetry_aggregator doctor → exit 17/)
})

test("stageJsonPayload validates JSON, creates a temp file and cleans it up", () => {
  const kit = makeKit()
  const rt = new WeeklyRuntime({ location: { v1Worktree: kit.root }, env: { WEEKLY_PYTHON: kit.python } })
  assert.throws(() => rt.stageJsonPayload("{bad", "usage"), /weekly_skill_curate usage JSON invalide/)

  const staged = rt.stageJsonPayload('{"ok":true}', "usage")
  assert.equal(fs.existsSync(staged.file), true)
  assert.equal(fs.readFileSync(staged.file, "utf8"), '{"ok":true}')
  staged.cleanup()
  assert.equal(fs.existsSync(staged.file), false)
})

test("runCli honours an already-aborted signal", async () => {
  const kit = makeKit()
  const rt = new WeeklyRuntime({ location: { v1Worktree: kit.root }, env: { WEEKLY_PYTHON: kit.python } })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    rt.runCli(["doctor"], 10_000, controller.signal),
    /weekly_telemetry_aggregator doctor → annulé \(AbortSignal\)/,
  )
})
