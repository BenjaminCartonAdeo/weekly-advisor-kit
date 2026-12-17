import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import {
  ENGINE_DIRNAME,
  PACKAGE_ROOT,
  engineConfigPath,
  engineDirectory,
  expandHome,
  hasEngineDirectory,
  resolveConfigPath,
  resolveEngine,
  resolveKitRoot,
  userConfigPath,
  venvPython,
} from "../src/paths.ts"

/** Environnement isolé : la config utilisateur réelle ne fuit jamais dans un test. */
function isolatedEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    XDG_CONFIG_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "wa-config-")),
    ...extra,
  }
}

function makeKit(options: { python?: boolean; config?: Record<string, unknown> | string } = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wa-paths-"))
  const engine = engineDirectory(root, {})
  fs.mkdirSync(path.join(engine, "weekly_telemetry_aggregator"), { recursive: true })
  fs.writeFileSync(path.join(engine, "weekly_telemetry_aggregator", "main.py"), "")
  if (options.python !== false) {
    const python = venvPython(engine)
    fs.mkdirSync(path.dirname(python), { recursive: true })
    fs.writeFileSync(python, "")
  }
  if (options.config !== undefined) {
    fs.writeFileSync(
      engineConfigPath(engine),
      typeof options.config === "string" ? options.config : JSON.stringify(options.config),
    )
  }
  return root
}

test("PACKAGE_ROOT is the parent of src/ (and of dist/ once built)", () => {
  assert.equal(PACKAGE_ROOT, path.resolve(import.meta.dirname, ".."))
  assert.equal(ENGINE_DIRNAME, "engine")
})

test("expandHome expands ~, ~/ and ~\\ only", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["~", os.homedir()],
    ["~/kit", path.join(os.homedir(), "kit")],
    ["~\\kit", path.join(os.homedir(), "kit")],
    ["/absolute/kit", "/absolute/kit"],
    ["relative", "relative"],
  ]
  for (const [input, expected] of cases) {
    assert.equal(expandHome(input), expected, `expandHome(${JSON.stringify(input)})`)
  }
})

test("resolveKitRoot honours WEEKLY_KIT_ROOT over WEEKLY_ENGINE_DIR and candidates", () => {
  const root = resolveKitRoot(
    [
      { label: "v1-worktree", value: "/from/v1" },
      { label: "v2-directory", value: "/from/v2" },
    ],
    { WEEKLY_KIT_ROOT: "  /configured  ", WEEKLY_ENGINE_DIR: "/from/engine" },
  )
  assert.equal(root, path.resolve("/configured"))
})

test("resolveKitRoot derives the root from WEEKLY_ENGINE_DIR", () => {
  const engine = path.join(os.tmpdir(), "wa-engine-override", "engine")
  assert.equal(
    resolveKitRoot([{ label: "v1-worktree", value: "/from/v1" }], { WEEKLY_ENGINE_DIR: engine }),
    path.dirname(path.resolve(engine)),
  )
})

test("resolveKitRoot keeps the package root only when it carries an engine", () => {
  const kit = makeKit()
  assert.equal(hasEngineDirectory(kit), true)
  assert.equal(resolveKitRoot([{ label: "v1-worktree", value: "/some/worktree" }], {}, kit), kit)
  assert.equal(
    resolveKitRoot([{ label: "v1-worktree", value: "/some/worktree" }], {}, fs.mkdtempSync(path.join(os.tmpdir(), "wa-no-engine-"))),
    "/some/worktree",
  )
  assert.equal(resolveKitRoot([], {}), process.cwd())
})

test("hasEngineDirectory detects <root>/engine", () => {
  const kit = makeKit()
  assert.equal(hasEngineDirectory(kit), true)
  assert.equal(hasEngineDirectory(fs.mkdtempSync(path.join(os.tmpdir(), "wa-empty-"))), false)
})

test("resolveEngine expands ~ in path config keys and defaults outputDir inside the project", () => {
  const root = makeKit({ config: { output_dir: "~/wa-out", kit_root: "~/wa-kit", other: "~/kept" } })
  const engine = engineDirectory(root, {})
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "wa-project-"))
  const loc = resolveEngine(root, isolatedEnv(), project)
  assert.equal(loc.engine, engine)
  assert.equal(loc.outputDir, path.join(os.homedir(), "wa-out"))
  assert.equal(loc.config.kit_root, path.join(os.homedir(), "wa-kit"))
  assert.equal(loc.config.other, "~/kept", "seules les clés de chemins connues sont étendues")
  assert.equal(loc.config.project_root, project)
  assert.equal(loc.config.output_dir, path.join(os.homedir(), "wa-out"))

  fs.writeFileSync(engineConfigPath(engine), "{}")
  assert.equal(resolveEngine(root, isolatedEnv(), project).outputDir, path.join(project, ".weekly-advisor", "reports"))
})

test("resolveEngine resolves a relative output_dir against the project", () => {
  const root = makeKit({ config: { output_dir: "reports/custom" } })
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "wa-project-"))
  assert.equal(resolveEngine(root, isolatedEnv(), project).outputDir, path.join(project, "reports", "custom"))
})

test("resolveEngine never writes into node_modules", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "wa-project-"))
  const root = makeKit({ config: { output_dir: path.join(project, "node_modules", "pkg", "reports") } })
  assert.equal(
    resolveEngine(root, isolatedEnv(), project).outputDir,
    path.join(project, ".weekly-advisor", "reports"),
  )
})

test("user config wins over engine config", () => {
  const env = isolatedEnv()
  const root = makeKit({ config: { output_dir: "engine-out" } })
  const user = userConfigPath(env)
  fs.mkdirSync(path.dirname(user), { recursive: true })
  fs.writeFileSync(user, JSON.stringify({ output_dir: "user-out" }))
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "wa-project-"))
  assert.equal(resolveConfigPath(engineDirectory(root, {}), env), user)
  assert.equal(resolveEngine(root, env, project).outputDir, path.join(project, "user-out"))
})

test("resolveEngine fails closed with explicit messages when engine or python is missing", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "wa-empty-"))
  assert.throws(
    () => resolveEngine(empty, isolatedEnv()),
    new RegExp(`moteur introuvable: ${engineDirectory(empty, {}).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  )
  assert.throws(() => resolveEngine(empty, isolatedEnv()), /WEEKLY_ENGINE_DIR/)

  const root = makeKit({ python: false })
  const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), "wa-no-uv-"))
  assert.throws(
    () => resolveEngine(root, isolatedEnv({ PATH: emptyPath })),
    /interpréteur Python introuvable.*uv sync --project/,
  )
})

test("resolveEngine bootstraps the venv with uv when python is absent", { skip: process.platform === "win32" }, () => {
  const root = makeKit({ python: false })
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "wa-fake-uv-"))
  const uv = path.join(bin, "uv")
  fs.writeFileSync(
    uv,
    [
      "#!/bin/sh",
      "set -eu",
      "# argv: sync --project <engine>",
      'engine="$3"',
      'mkdir -p "$engine/.venv/bin"',
      'printf \'#!/bin/sh\\n\' > "$engine/.venv/bin/python"',
      'chmod +x "$engine/.venv/bin/python"',
      "",
    ].join("\n"),
  )
  fs.chmodSync(uv, 0o755)
  const loc = resolveEngine(root, isolatedEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` }))
  assert.equal(loc.python, venvPython(engineDirectory(root, {})))
  assert.equal(fs.existsSync(loc.python), true)
})
