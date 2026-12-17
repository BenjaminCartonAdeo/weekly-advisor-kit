/**
 * Contrat d'enregistrement des assets du plugin V2 : `setup()` doit exposer les
 * outils, skills, agents et commande du kit via les transforms du contexte,
 * sans effet de bord à l'enregistrement (le pré-flight reste gardé par le hook
 * de prompt).
 *
 * Le contexte est un faux hôte structurel : chaque transform est réduit à ce
 * que `setup()` utilise réellement (`add`, `update`, `hook`, `prompt`). Aucun
 * accès réseau, aucun moteur Python n'est requis.
 */
import assert from "node:assert/strict"
import test from "node:test"

import { setup } from "../src/index.ts"
import { TOOL_REGISTRY } from "../src/tool-registry.ts"

/** Agent minimal manipulé par le transform V2. */
interface FakeAgent {
  id: string
  name: string
  description?: string
  mode: "subagent" | "primary" | "all"
  hidden: boolean
  permissions: unknown[]
  instructions?: string
  request: {
    settings: Record<string, unknown>
    headers: Record<string, string>
    body: Record<string, unknown>
  }
}

/** Invocation de commande reçue par `execute`. */
interface CommandInput {
  sessionID: string
  prompt: {
    text?: string
    files?: unknown
    skills?: unknown
    agents?: Array<{ name: string }>
  }
  delivery: unknown
}

/** Prompt effectivement renvoyé à la session. */
interface PromptSent {
  sessionID: string
  text?: string
  files?: unknown
  skills?: unknown
  agents?: Array<{ name: string }>
  delivery?: unknown
}

/** Commande enregistrée. */
interface FakeCommand {
  name: string
  description?: string
  execute: (input: CommandInput) => Promise<void>
}

/** Événement de prompt réduit à ce que lit le hook. */
interface PromptEvent {
  prompt: { agents?: Array<{ name: string }> }
}

/** Tout ce que `setup()` enregistre, collecté par les faux transforms. */
interface Collected {
  tools: Array<Record<string, unknown>>
  skills: Array<Record<string, unknown>>
  agents: Array<{ id: string; agent: FakeAgent }>
  commands: FakeCommand[]
  hooks: Map<string, (event: PromptEvent) => void>
  prompts: PromptSent[]
}

/**
 * Exécute `setup()` sur un faux contexte V2 et rend ce qu'il a enregistré.
 *
 * @returns outils, skills, agents, commandes, hooks et prompts capturés
 */
async function collect(): Promise<Collected> {
  const collected: Collected = {
    tools: [],
    skills: [],
    agents: [],
    commands: [],
    hooks: new Map(),
    prompts: [],
  }
  const baseAgent: FakeAgent = {
    id: "weekly-advisor",
    name: "weekly-advisor",
    mode: "primary",
    hidden: false,
    permissions: [],
    request: { settings: {}, headers: {}, body: {} },
  }
  const ctx = {
    location: {
      directory: process.cwd(),
      project: { id: "project", directory: process.cwd(), canonical: process.cwd() },
    },
    session: {
      hook: async (name: string, callback: (event: PromptEvent) => void): Promise<void> => {
        collected.hooks.set(name, callback)
      },
      prompt: async (input: PromptSent): Promise<void> => {
        collected.prompts.push(input)
      },
    },
    tool: {
      transform: async (
        callback: (editor: { add: (tool: Record<string, unknown>) => void }) => void,
      ): Promise<void> => {
        callback({ add: (tool) => collected.tools.push(tool) })
      },
    },
    skill: {
      transform: async (
        callback: (editor: { add: (skill: Record<string, unknown>) => void }) => void,
      ): Promise<void> => {
        callback({ add: (skill) => collected.skills.push(skill) })
      },
    },
    agent: {
      transform: async (
        callback: (
          editor: { update: (id: string, update: (agent: FakeAgent) => void) => void },
        ) => void,
      ): Promise<void> => {
        callback({
          update: (id, update) => {
            const agent = structuredClone(baseAgent)
            update(agent)
            collected.agents.push({ id, agent })
          },
        })
      },
    },
    command: {
      transform: async (
        callback: (editor: { add: (command: FakeCommand) => void }) => void,
      ): Promise<void> => {
        callback({ add: (command) => collected.commands.push(command) })
      },
    },
  }
  await setup(ctx as unknown as Parameters<typeof setup>[0])
  return collected
}

test("setup enregistre les 21 outils du registre, dans l'ordre", async () => {
  const collected = await collect()
  assert.deepEqual(
    collected.tools.map((tool) => tool.name),
    TOOL_REGISTRY.map((tool) => tool.name),
  )
})

test("setup enregistre les 7 skills du kit", async () => {
  const collected = await collect()
  assert.deepEqual(
    collected.skills.map((skill) => skill.name).sort(),
    [
      "harness-remediation",
      "weekly-coherence-review",
      "weekly-drafting",
      "weekly-quality-audit",
      "weekly-report-prose",
      "weekly-safety-guardrails",
      "weekly-watch-review",
    ],
  )
})

test("setup enregistre l'orchestrateur (primary) et le worker (subagent)", async () => {
  const collected = await collect()
  assert.equal(collected.agents.length, 2)
  const orchestrator = collected.agents.find((entry) => entry.id === "weekly-advisor")
  assert.ok(orchestrator)
  assert.equal(orchestrator.agent.mode, "primary")
  assert.match(orchestrator.agent.instructions ?? "", /# Weekly Advisor/)
  const worker = collected.agents.find((entry) => entry.id === "weekly-advisor-worker")
  assert.ok(worker)
  assert.equal(worker.agent.mode, "subagent")
  assert.match(worker.agent.instructions ?? "", /# Weekly Advisor Worker/)
})

test("la commande weekly-review renvoie le prompt en sélectionnant l'agent", async () => {
  const collected = await collect()
  assert.equal(collected.commands.length, 1)
  const command = collected.commands[0]
  assert.ok(command)
  assert.equal(command.name, "weekly-review")
  await command.execute({
    sessionID: "ses_test",
    prompt: { agents: [{ name: "build" }] },
    delivery: "queue",
  })
  assert.equal(collected.prompts.length, 1)
  assert.equal(collected.prompts[0]?.sessionID, "ses_test")
  assert.equal(collected.prompts[0]?.delivery, "queue")
  assert.deepEqual(collected.prompts[0]?.agents, [
    { name: "build" },
    { name: "weekly-advisor" },
  ])
})

test("le hook de prompt ne pré-flight que l'agent weekly-advisor", async () => {
  const collected = await collect()
  const hook = collected.hooks.get("prompt")
  assert.ok(hook)
  // Agent non sélectionné : aucun pré-flight, donc aucune levée même sans moteur.
  hook({ prompt: { agents: [{ name: "build" }] } })
})
