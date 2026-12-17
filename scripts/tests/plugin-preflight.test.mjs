// Contrat du pré-flight et du transport des payloads volumineux.
//
// Le point d'entrée V1 `{ id, server, setup }` a été remplacé par le plugin V2
// (`Plugin.define({ id, setup })`) : les tests de forme et de hooks V1 sont
// couverts par `plugin-v2.test.mjs`. Ce fichier garde les comportements
// observables du registre neutre : staging JSON par fichier temporaire absolu,
// refus des JSON invalides avec contexte de champ, nettoyage après échec du CLI,
// et propagation de l'AbortSignal.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import { TOOL_REGISTRY } from "../../packages/opencode-weekly-advisor/src/tool-registry.ts"
import { WeeklyRuntime } from "../../packages/opencode-weekly-advisor/src/runtime.ts"

/** Config utilisateur isolée : aucun test ne lit le `~/.config` réel. */
const CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "wa-preflight-confighome-"))

function makeKit() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wa-preflight-"))
  const engine = path.join(root, "engine")
  fs.mkdirSync(path.join(engine, ".venv", "bin"), { recursive: true })
  fs.mkdirSync(path.join(engine, "weekly_telemetry_aggregator"), { recursive: true })
  fs.writeFileSync(path.join(engine, "weekly_telemetry_aggregator", "main.py"), "")
  fs.writeFileSync(path.join(engine, "weekly-telemetry-config.json"), "{}")
  fs.writeFileSync(path.join(engine, ".venv", "bin", "python"), "")
  return root
}

function makeCapturingKit() {
  const root = makeKit()
  const python = path.join(root, "fake-python.sh")
  fs.writeFileSync(
    python,
    '#!/bin/sh\nset -eu\n: > "$CAPTURE"\nwhile [ "$#" -gt 0 ]; do\n  case "$1" in\n    --coherence|--catalog|--usage)\n      printf "%s=%s\\n" "$1" "$2" >> "$CAPTURE"\n      cat "$2" >> "$CAPTURE"\n      printf "\\n" >> "$CAPTURE"\n      shift 2\n      ;;\n    --anchor|--runs-seen|--stale-days)\n      printf "%s=%s\\n" "$1" "$2" >> "$CAPTURE"\n      shift 2\n      ;;\n    --apply)\n      printf "%s\\n" "$1" >> "$CAPTURE"\n      shift\n      ;;\n    *)\n      case "$1" in\n        \\{*|\\[* ) printf "RAW=%s\\n" "$1" >> "$CAPTURE" ;;\n      esac\n      shift\n      ;;\n  esac\ndone\nif [ "${FAIL:-0}" = "1" ]; then\n  printf "forced failure\\n" >&2\n  exit 17\nfi\nprintf "ok\\n"\n',
  )
  fs.chmodSync(python, 0o755)
  return { root, python }
}

/** Runtime du kit factice, sans config utilisateur réelle. */
function runtimeFor(root, python) {
  return new WeeklyRuntime({
    location: { v1Worktree: root },
    env: { WEEKLY_KIT_ROOT: root, WEEKLY_PYTHON: python, XDG_CONFIG_HOME: CONFIG_HOME },
  })
}

/** Exécute un outil du registre neutre (même signature que l'hôte V2). */
function runTool(name, input, runtime, signal) {
  const definition = TOOL_REGISTRY.find((entry) => entry.name === name)
  assert.ok(definition?.run, `${name} : handler absent`)
  return definition.run(input, runtime, signal)
}

test("skill-curate transports oversized JSON inputs through absolute temporary files", async () => {
  const { root, python } = makeCapturingKit()
  const capture = path.join(root, "capture.json")
  const previousRoot = process.env.WEEKLY_KIT_ROOT
  const previousPython = process.env.WEEKLY_PYTHON
  const previousCapture = process.env.CAPTURE
  process.env.WEEKLY_KIT_ROOT = root
  process.env.WEEKLY_PYTHON = python
  process.env.CAPTURE = capture
  try {
    const runtime = runtimeFor(root, python)
    const coherence = JSON.stringify({ findings: [{ tag_action: "archive", description: "x".repeat(200_000) }] })
    const catalog = JSON.stringify([{ skill_id: "weekly-old", metadata: { origin: "weekly", ttl_policy: "archive" }, blob: "y".repeat(120_000) }])
    const usage = JSON.stringify([{ skill_id: "weekly-old", usage: { last_loaded: "2026-01-01", load_count: 0 }, blob: "z".repeat(120_000) }])
    await runTool("weekly_skill_curate", {
      anchor: "2026-09-01",
      coherence,
      catalog,
      usage,
      runs_seen: "7",
      stale_days: "45",
      apply: "true",
    }, runtime)
    const transported = fs.readFileSync(capture, "utf8")
    assert.match(transported, /"findings"/)
    assert.match(transported, /x{200000}/)
    assert.match(transported, /"skill_id":"weekly-old"/)
    assert.match(transported, /z{120000}/)
    assert.doesNotMatch(transported, /^RAW=/m, "JSON never travels as an argv value")

    for (const flag of ["--coherence", "--catalog", "--usage"]) {
      const stagedPath = transported.match(new RegExp(`^${flag}=([^\\n]+)$`, "m"))?.[1]
      assert.ok(stagedPath, `${flag} staged path captured`)
      assert.equal(path.isAbsolute(stagedPath), true, `${flag} path is absolute`)
      assert.equal(stagedPath.startsWith(path.resolve(os.tmpdir())), true, `${flag} path uses temp dir`)
      assert.equal(fs.existsSync(stagedPath), false, `${flag} staged JSON is cleaned after consumer exits`)
    }
    assert.match(transported, /^--anchor=2026-09-01$/m)
    assert.match(transported, /^--runs-seen=7$/m)
    assert.match(transported, /^--stale-days=45$/m)
    assert.match(transported, /^--apply$/m)
  } finally {
    if (previousRoot === undefined) delete process.env.WEEKLY_KIT_ROOT
    else process.env.WEEKLY_KIT_ROOT = previousRoot
    if (previousPython === undefined) delete process.env.WEEKLY_PYTHON
    else process.env.WEEKLY_PYTHON = previousPython
    if (previousCapture === undefined) delete process.env.CAPTURE
    else process.env.CAPTURE = previousCapture
  }
})

for (const field of ["coherence", "catalog", "usage"]) {
  test(`skill-curate rejects malformed ${field} JSON with field context`, async () => {
    const { root, python } = makeCapturingKit()
    const capture = path.join(root, "capture.json")
    const previousRoot = process.env.WEEKLY_KIT_ROOT
    const previousPython = process.env.WEEKLY_PYTHON
    const previousCapture = process.env.CAPTURE
    // Isolation structurelle : `os.tmpdir()` est global au processus et partagé
    // avec tous les autres tests (et avec les runs frères du même job). Un
    // `weekly-${field}-*` créé par un run étranger entre les deux snapshots
    // faisait échouer ce test sans qu'aucune ligne de production ne soit en
    // cause. On redirige donc `TMPDIR` (lu par `os.tmpdir()` à chaque appel,
    // cf. `stageJsonPayload`) vers un répertoire privé, lui-même créé DANS le
    // `root` déjà isolé : le verdict ne dépend plus que de son propre kit.
    const privateTmp = fs.mkdtempSync(path.join(root, "tmp-"))
    const previousTmpdir = process.env.TMPDIR
    const prefix = `weekly-${field}-`
    process.env.TMPDIR = privateTmp
    assert.equal(os.tmpdir(), privateTmp, "TMPDIR isolation is effective before snapshotting")
    const before = new Set(fs.readdirSync(privateTmp).filter((entry) => entry.startsWith(prefix)))
    process.env.WEEKLY_KIT_ROOT = root
    process.env.WEEKLY_PYTHON = python
    process.env.CAPTURE = capture
    try {
      const runtime = runtimeFor(root, python)
      await assert.rejects(
        runTool("weekly_skill_curate", { anchor: "2026-09-01", [field]: '{"unterminated":' }, runtime),
        new RegExp(`weekly_skill_curate ${field} JSON invalide`),
      )
      assert.equal(fs.existsSync(capture), false, "malformed JSON fails before CLI execution")
      const after = new Set(fs.readdirSync(privateTmp).filter((entry) => entry.startsWith(prefix)))
      assert.deepEqual(after, before, "malformed JSON does not leave a temporary directory")
    } finally {
      if (previousTmpdir === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = previousTmpdir
      if (previousRoot === undefined) delete process.env.WEEKLY_KIT_ROOT
      else process.env.WEEKLY_KIT_ROOT = previousRoot
      if (previousPython === undefined) delete process.env.WEEKLY_PYTHON
      else process.env.WEEKLY_PYTHON = previousPython
      if (previousCapture === undefined) delete process.env.CAPTURE
      else process.env.CAPTURE = previousCapture
    }
  })
}

test("server forwards the tool context AbortSignal to the engine", async () => {
  const { root, python } = makeCapturingKit()
  const capture = path.join(root, "capture.json")
  const previousRoot = process.env.WEEKLY_KIT_ROOT
  const previousPython = process.env.WEEKLY_PYTHON
  const previousCapture = process.env.CAPTURE
  process.env.WEEKLY_KIT_ROOT = root
  process.env.WEEKLY_PYTHON = python
  process.env.CAPTURE = capture
  try {
    const runtime = runtimeFor(root, python)
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(
      // Contexte d'exécution réel d'opencode : c'est `context.abort` qui doit
      // atteindre `runCli`, sinon l'annulation est silencieusement perdue.
      runTool("weekly_harness", { anchor: "2026-09-01" }, runtime, controller.signal),
      /annulé \(AbortSignal\)/,
    )
    assert.equal(fs.existsSync(capture), false, "aucun CLI lancé sur un signal déjà déclenché")
  } finally {
    if (previousRoot === undefined) delete process.env.WEEKLY_KIT_ROOT
    else process.env.WEEKLY_KIT_ROOT = previousRoot
    if (previousPython === undefined) delete process.env.WEEKLY_PYTHON
    else process.env.WEEKLY_PYTHON = previousPython
    if (previousCapture === undefined) delete process.env.CAPTURE
    else process.env.CAPTURE = previousCapture
  }
})

test("skill-curate cleans every staged JSON file when the CLI fails", async () => {
  const { root, python } = makeCapturingKit()
  const capture = path.join(root, "capture.json")
  const previousRoot = process.env.WEEKLY_KIT_ROOT
  const previousPython = process.env.WEEKLY_PYTHON
  const previousCapture = process.env.CAPTURE
  const previousFailure = process.env.FAIL
  process.env.WEEKLY_KIT_ROOT = root
  process.env.WEEKLY_PYTHON = python
  process.env.CAPTURE = capture
  process.env.FAIL = "1"
  try {
    const runtime = runtimeFor(root, python)
    await assert.rejects(
      runTool("weekly_skill_curate", {
        anchor: "2026-09-01",
        coherence: JSON.stringify({ findings: [{ tag_action: "archive" }] }),
        catalog: JSON.stringify([{ skill_id: "weekly-old" }]),
        usage: JSON.stringify([{ skill_id: "weekly-old", usage: {} }]),
      }, runtime),
      /weekly_telemetry_aggregator .*exit 17/,
    )
    const transported = fs.readFileSync(capture, "utf8")
    for (const flag of ["--coherence", "--catalog", "--usage"]) {
      const stagedPath = transported.match(new RegExp(`^${flag}=([^\\n]+)$`, "m"))?.[1]
      assert.ok(stagedPath, `${flag} staged path captured before failure`)
      assert.equal(fs.existsSync(stagedPath), false, `${flag} staged JSON is cleaned after CLI failure`)
    }
  } finally {
    if (previousRoot === undefined) delete process.env.WEEKLY_KIT_ROOT
    else process.env.WEEKLY_KIT_ROOT = previousRoot
    if (previousPython === undefined) delete process.env.WEEKLY_PYTHON
    else process.env.WEEKLY_PYTHON = previousPython
    if (previousCapture === undefined) delete process.env.CAPTURE
    else process.env.CAPTURE = previousCapture
    if (previousFailure === undefined) delete process.env.FAIL
    else process.env.FAIL = previousFailure
  }
})
