import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import {
  ENGINE_REL,
  engineDirectory,
  expandHome,
  hasEngineDirectory,
  resolveEngine,
  resolveKitRoot,
} from "../paths.ts"

function makeKit(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wa-paths-"))
  const engine = path.join(root, ...ENGINE_REL)
  fs.mkdirSync(path.join(engine, ".venv", "bin"), { recursive: true })
  const python =
    process.platform === "win32"
      ? path.join(engine, ".venv", "Scripts", "python.exe")
      : path.join(engine, ".venv", "bin", "python")
  fs.mkdirSync(path.dirname(python), { recursive: true })
  fs.writeFileSync(python, "")
  return root
}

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

test("resolveKitRoot honours WEEKLY_KIT_ROOT over every candidate", () => {
  const root = resolveKitRoot(
    [
      { label: "entrypoint", value: "/from/entrypoint" },
      { label: "v1-worktree", value: "/from/v1" },
    ],
    { WEEKLY_KIT_ROOT: "  /configured  " },
  )
  assert.equal(root, path.resolve("/configured"))
})

test("resolveKitRoot skips an entrypoint without engine, keeps other candidates verbatim", () => {
  const kit = makeKit()
  assert.equal(hasEngineDirectory(kit), true)
  assert.equal(
    resolveKitRoot(
      [
        { label: "entrypoint", value: "/no/engine/here" },
        { label: "entrypoint", value: kit },
      ],
      {},
    ),
    kit,
  )
  assert.equal(
    resolveKitRoot([{ label: "v1-worktree", value: "/some/worktree" }], {}),
    "/some/worktree",
  )
})

test("resolveEngine expands ~ in path config keys and defaults outputDir to reports", () => {
  const root = makeKit()
  const engine = engineDirectory(root)
  const configPath = path.join(engine, "weekly-telemetry-config.json")
  fs.writeFileSync(
    configPath,
    JSON.stringify({ output_dir: "~/wa-out", kit_root: "~/wa-kit", other: "~/kept" }),
  )
  const loc = resolveEngine(root, {})
  assert.equal(loc.engine, engine)
  assert.equal(loc.outputDir, path.join(os.homedir(), "wa-out"))
  assert.equal(loc.config.kit_root, path.join(os.homedir(), "wa-kit"))
  assert.equal(loc.config.other, "~/kept", "seules les clés de chemins connues sont étendues")

  fs.writeFileSync(configPath, "{}")
  assert.equal(resolveEngine(root, {}).outputDir, path.join(engine, "reports"))
})

test("resolveEngine fails closed with frozen messages when engine or python is missing", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "wa-empty-"))
  assert.throws(
    () => resolveEngine(empty, {}),
    new RegExp(`moteur introuvable: ${engineDirectory(empty).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  )
  const root = makeKit()
  const python =
    process.platform === "win32"
      ? path.join(engineDirectory(root), ".venv", "Scripts", "python.exe")
      : path.join(engineDirectory(root), ".venv", "bin", "python")
  fs.rmSync(python)
  assert.throws(
    () => resolveEngine(root, {}),
    /interpréteur Python introuvable/,
  )
})
