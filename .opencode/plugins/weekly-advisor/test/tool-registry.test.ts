import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import {
  CLI_COMMANDS,
  TOOL_BY_NAME,
  TOOL_NAMES,
  TOOL_REGISTRY,
  type AbortableRuntimeApi,
} from "../tool-registry.ts"

const EXPECTED_TOOL_NAMES = [
  "weekly_preflight",
  "weekly_run",
  "weekly_releases",
  "weekly_watch_context",
  "weekly_watch_distill",
  "weekly_watch_validate",
  "weekly_audit_candidates",
  "weekly_show_session",
  "weekly_harness",
  "weekly_harness_remediate",
  "weekly_insights",
  "weekly_draft_candidates",
  "weekly_report_prep",
  "weekly_report_blocks_draft",
  "weekly_report_blocks_check",
  "weekly_report_assemble",
  "weekly_report_contract",
  "weekly_commit_draft",
  "weekly_self_cost",
  "weekly_doctor",
  "weekly_skill_curate",
] as const

test("TOOL_REGISTRY exposes the 21 frozen tools in contract order", () => {
  assert.deepEqual(TOOL_NAMES, EXPECTED_TOOL_NAMES)
  assert.equal(TOOL_REGISTRY.length, 21)
  assert.equal(TOOL_BY_NAME.size, 21)
  assert.equal(CLI_COMMANDS.length, 19, "2 outils purement in-process")

  for (const tool of TOOL_REGISTRY) {
    assert.equal(TOOL_BY_NAME.get(tool.name), tool, `index cohérent pour ${tool.name}`)
    assert.equal(typeof tool.run, "function", `${tool.name} porte un handler`)
    assert.equal(Object.isFrozen(tool), true, `${tool.name} gelé`)
    assert.equal(Object.isFrozen(tool.fields), true, `${tool.name}.fields gelé`)
  }
  assert.equal(Object.isFrozen(TOOL_REGISTRY), true)
  assert.equal(Object.isFrozen(TOOL_NAMES), true)
  assert.equal(Object.isFrozen(CLI_COMMANDS), true)
})

test("every tool declares a description and unique field names", () => {
  const seen = new Set<string>()
  for (const tool of TOOL_REGISTRY) {
    assert.ok(tool.description.trim().length > 0, `${tool.name} a une description`)
    const names = tool.fields.map((field) => field.name)
    assert.equal(new Set(names).size, names.length, `${tool.name}: champs uniques`)
    for (const field of tool.fields) {
      // Le contrat gelé admet une description vide (ex. weekly_commit_draft.kind).
      assert.equal(typeof field.description, "string", `${tool.name}.${field.name}: description`)
      if (field.kind === "enum") {
        assert.ok((field.values?.length ?? 0) > 0, `${tool.name}.${field.name}: valeurs d'enum`)
      }
    }
    assert.equal(seen.has(tool.name), false)
    seen.add(tool.name)
  }
})

test("weekly_report_contract runs in-process and returns valid JSON", async () => {
  const tool = TOOL_BY_NAME.get("weekly_report_contract")
  assert.ok(tool)
  assert.equal(tool.timeoutMs, 0)
  assert.equal(tool.cliSubcommand, undefined)
  const run = tool.run
  assert.ok(run)
  const runtime = {} as AbortableRuntimeApi
  const output = await run({}, runtime, undefined)
  const parsed = JSON.parse(output) as Record<string, unknown>
  assert.equal(typeof parsed, "object")
  assert.ok(Object.keys(parsed).length > 0)
})

test("in-process preflight tool uses runtime.preflight without spawning", async () => {
  const tool = TOOL_BY_NAME.get("weekly_preflight")
  assert.ok(tool)
  let called = 0
  const result = {
    rc: 0 as const,
    worktree: "/kit",
    engine_ok: true,
    python_ok: true,
    config_ok: true,
    py_count: 3,
  }
  const runtime = {
    worktree: "/kit",
    preflight: () => {
      called += 1
      return result
    },
  } as unknown as AbortableRuntimeApi
  const run = tool.run
  assert.ok(run)
  const output = await run({}, runtime, undefined)
  assert.equal(called, 1)
  assert.deepEqual(JSON.parse(output), result)
})

test("entrypoint shape is a single default { id, server, setup } with dynamic adapters only", async () => {
  const entrypointPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "weekly-advisor.ts",
  )
  const source = fs.readFileSync(entrypointPath, "utf8")
  assert.doesNotMatch(source, /^import\s+(?!type\b)[^;]*["']@opencode-ai\//m)
  assert.match(source, /import\("\.\/weekly-advisor\/adapters\/v1\.ts"\)/)
  assert.match(source, /import\(V2_ADAPTER\)/)

  const module = await import("../../weekly-advisor.ts")
  assert.deepEqual(Object.keys(module), ["default"])
  const plugin = module.default
  assert.deepEqual(Object.keys(plugin), ["id", "server", "setup"])
  assert.equal(plugin.id, "weekly-advisor")
  assert.equal(typeof plugin.server, "function")
  assert.equal(typeof plugin.setup, "function")
})
