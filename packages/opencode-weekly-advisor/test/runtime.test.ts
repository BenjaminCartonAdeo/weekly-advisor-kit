import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import { ANCHOR_FILE, engineConfigPath, engineDirectory, hasEngineDirectory } from "../src/paths.ts"
import { WeeklyRuntime } from "../src/runtime.ts"

/**
 * Environnement isolé : ni `HOME` ni `XDG_CONFIG_HOME` réels ne fuient dans un
 * test, donc jamais la config utilisateur de la machine.
 */
function isolatedEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    HOME: fs.mkdtempSync(path.join(os.tmpdir(), "wa-home-")),
    XDG_CONFIG_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "wa-config-")),
    ...extra,
  }
}

/** Faux interpréteur exécutable : jamais le python réel de la machine. */
function fakePython(root: string, body = "printf 'ok\\n'\n"): string {
  const python = path.join(root, "fake-python.sh")
  fs.writeFileSync(python, `#!/bin/sh\nset -eu\n${body}`)
  fs.chmodSync(python, 0o755)
  return python
}

interface Kit {
  root: string
  python: string
  outputDir: string
}

/** Kit jetable dans un répertoire temporaire unique, moteur et config factices. */
function makeKit(pythonBody?: string): Kit {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wa-runtime-"))
  const engine = engineDirectory(root, {})
  fs.mkdirSync(path.join(engine, "weekly_telemetry_aggregator"), { recursive: true })
  fs.writeFileSync(path.join(engine, "weekly_telemetry_aggregator", "engine.py"), "# fake\n")
  const outputDir = path.join(root, "reports")
  fs.writeFileSync(engineConfigPath(engine), JSON.stringify({ output_dir: outputDir }))
  return { root, python: fakePython(root, pythonBody), outputDir }
}

/**
 * Racine de paquet vide : sans `engine/`, elle est toujours ignorée. Les tests
 * n'observent donc jamais l'`engine/` construit du vrai paquet, ni sa config.
 */
function emptyPackageRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "wa-package-"))
}

function makeRuntime(
  kit: Kit,
  extra: Record<string, string | undefined> = {},
  options: { packageRoot?: string } = {},
): WeeklyRuntime {
  return new WeeklyRuntime({
    location: { v1Worktree: kit.root, projectDirectory: kit.root },
    env: isolatedEnv({ WEEKLY_KIT_ROOT: kit.root, WEEKLY_PYTHON: kit.python, ...extra }),
    packageRoot: options.packageRoot ?? emptyPackageRoot(),
  })
}

test("two runtimes on two roots never share state", () => {
  const a = makeKit()
  const b = makeKit()
  const rtA = makeRuntime(a)
  const rtB = makeRuntime(b)
  assert.equal(rtA.root, a.root)
  assert.equal(rtB.root, b.root)
  assert.equal(rtA.worktree, a.root)
  assert.equal(rtA.engine.outputDir, a.outputDir)
  assert.equal(rtB.engine.outputDir, b.outputDir)
})

test("root precedence: environment overrides the context", () => {
  const kit = makeKit()
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "wa-other-"))
  assert.equal(makeRuntime(kit, { WEEKLY_KIT_ROOT: other }).root, other)
  assert.equal(
    makeRuntime(kit, { WEEKLY_KIT_ROOT: undefined, WEEKLY_ENGINE_DIR: engineDirectory(kit.root, {}) }).root,
    kit.root,
  )
})

test("a built package engine never silently wins over an explicit context", () => {
  const context = makeKit()
  const builtPackage = makeKit()
  assert.equal(hasEngineDirectory(builtPackage.root), true)
  const runtime = makeRuntime(context, {}, { packageRoot: builtPackage.root })
  assert.equal(runtime.root, context.root)
})

test("package-root is ignored when it carries no engine", () => {
  const kit = makeKit()
  const runtime = new WeeklyRuntime({
    location: { v1Worktree: kit.root, projectDirectory: kit.root },
    env: isolatedEnv({ WEEKLY_PYTHON: kit.python }),
    packageRoot: emptyPackageRoot(),
  })
  assert.equal(runtime.root, kit.root)
})

test("runtime output dir defaults to the project when config is empty", () => {
  const kit = makeKit()
  fs.writeFileSync(engineConfigPath(engineDirectory(kit.root, {})), "{}")
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "wa-project-"))
  const runtime = new WeeklyRuntime({
    location: { v1Worktree: kit.root, projectDirectory: project },
    env: isolatedEnv({ WEEKLY_KIT_ROOT: kit.root, WEEKLY_PYTHON: kit.python }),
    packageRoot: emptyPackageRoot(),
  })
  assert.equal(runtime.engine.outputDir, path.join(project, ".weekly-advisor", "reports"))
  assert.equal(runtime.engine.config.project_root, project)
})

test("preflightOrThrow passes on a valid kit and throws the frozen message otherwise", () => {
  const kit = makeKit()
  const rt = makeRuntime(kit)
  assert.doesNotThrow(() => rt.preflightOrThrow())

  const missing = fs.mkdtempSync(path.join(os.tmpdir(), "wa-rt-missing-"))
  const broken = new WeeklyRuntime({
    location: { v1Worktree: missing },
    env: isolatedEnv({ WEEKLY_PYTHON: fakePython(missing) }),
    packageRoot: missing,
  })
  assert.throws(() => broken.preflightOrThrow(), /^Error: weekly_preflight rc=3 — /)
})

test("anchor is explicit when provided, persisted, stable intra-day and validated on read", () => {
  const kit = makeKit()
  const rt = makeRuntime(kit)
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
  assert.equal(await makeRuntime(ok).runCli(["doctor"], 10_000), "hello")

  const failing = makeKit("printf 'boom\\n' >&2\nexit 17\n")
  await assert.rejects(makeRuntime(failing).runCli(["doctor"], 10_000), /weekly_telemetry_aggregator doctor → exit 17/)
})

test("stageJsonPayload validates JSON, creates a temp file and cleans it up", () => {
  const kit = makeKit()
  const rt = makeRuntime(kit)
  assert.throws(() => rt.stageJsonPayload("{bad", "usage"), /weekly_skill_curate usage JSON invalide/)

  const staged = rt.stageJsonPayload('{"ok":true}', "usage")
  assert.equal(fs.existsSync(staged.file), true)
  assert.equal(fs.readFileSync(staged.file, "utf8"), '{"ok":true}')
  staged.cleanup()
  assert.equal(fs.existsSync(staged.file), false)
})

test("runCli passes the runtime JSON (project root + absolute output dir) and cleans it up", async () => {
  const kit = makeKit('cat "$4"\n')
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "wa-project-"))
  const runtime = new WeeklyRuntime({
    location: { v1Worktree: kit.root, projectDirectory: project },
    env: isolatedEnv({ WEEKLY_KIT_ROOT: kit.root, WEEKLY_PYTHON: kit.python }),
    packageRoot: emptyPackageRoot(),
  })
  const config = JSON.parse(await runtime.runCli(["doctor"], 10_000)) as Record<string, unknown>
  assert.equal(config.project_root, project)
  assert.equal(config.output_dir, kit.outputDir)
  assert.equal(fs.existsSync(config.output_dir as string), false, "jamais d'écriture avant le run")
})

test("runCli honours an already-aborted signal", async () => {
  const kit = makeKit()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    makeRuntime(kit).runCli(["doctor"], 10_000, controller.signal),
    /weekly_telemetry_aggregator doctor → annulé \(AbortSignal\)/,
  )
})
