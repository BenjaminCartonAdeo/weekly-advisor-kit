/**
 * weekly-advisor — entrée V2 du plugin OpenCode.
 *
 * Le plugin est déclaré avec `Plugin.define({ id, setup })` : `setup` reçoit le
 * contexte hôte V2 et enregistre, par transforms, tout ce que le kit apporte :
 *
 * - les 21 outils `weekly_*` (`ctx.tool.transform`), traduits depuis le registre
 *   neutre `tool-registry.ts` ;
 * - les skills de branche (`ctx.skill.transform`) ;
 * - l'agent orchestrateur et l'agent worker (`ctx.agent.transform`) ;
 * - la commande `/weekly-review` (`ctx.command.transform`), dont l'exécution
 *   repasse par `ctx.session.prompt` en sélectionnant l'agent orchestrateur.
 *
 * Les assets Markdown sont livrés dans le paquet (`assets/` à sa racine, copiés
 * depuis `src/assets` au build) : les chemins sont résolus depuis
 * `import.meta.url`, jamais depuis le cwd. En source (type stripping Node), le
 * module est `src/index.ts` et les assets sont `src/assets` ; dans `dist`, le
 * module est `dist/index.js` et les assets sont `../assets`.
 *
 * Aucun pré-flight n'est exécuté à l'enregistrement : il est gardé par un hook
 * de prompt qui ne se déclenche que si l'agent `weekly-advisor` est explicitement
 * sélectionné (`prompt.agents[].name`), jamais sur le texte du prompt.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { Plugin, Skill } from "@opencode/plugin"

import { projectDirectory } from "./adapters/v2.ts"
import { WeeklyRuntime } from "./runtime.ts"
import { TOOL_REGISTRY } from "./tool-registry.ts"
import type { FieldSpec, ToolDefinition } from "./types.ts"

/** Agent orchestrateur unique déclenchant le pré-flight. */
const AGENT = "weekly-advisor"

/** Répertoire de ce module : `src` en source, `dist` dans le paquet construit. */
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))

/** Racine des assets Markdown, selon le layout source ou construit. */
const ASSET_ROOT = import.meta.url.endsWith(".ts")
  ? path.join(MODULE_DIR, "assets")
  : path.join(MODULE_DIR, "..", "assets")

/** Asset Markdown chargé : frontmatter réduit + corps. */
interface MarkdownAsset {
  readonly name: string
  readonly description: string
  readonly content: string
  readonly path: string
}

/** Frontmatter minimal : paires clé/valeur de premier niveau + corps. */
interface Frontmatter {
  readonly data: Readonly<Record<string, string>>
  readonly body: string
}

/**
 * Détache une valeur de frontmatter : guillemets appariés retirés, espaces
 * extérieurs supprimés. Les scalaires bloc (`|`, `>-`) sont dépliés en gardant
 * leurs lignes indentées telles quelles.
 */
function frontmatterValue(raw: string, block: readonly string[]): string {
  const value = raw.trim()
  if (value === "|" || value === ">" || value === "|-" || value === ">-") {
    return block.join("\n").trim()
  }
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1)
    }
  }
  return value
}

/**
 * Lit un frontmatter YAML `--- ... ---` en se limitant aux clés de premier
 * niveau : les blocs imbriqués (permissions) sont ignorés, ce qui suffit aux
 * champs consommés ici (`name`, `description`, `mode`).
 */
function parseFrontmatter(source: string): Frontmatter {
  if (!source.startsWith("---")) return { data: {}, body: source }
  const end = source.indexOf("\n---", 3)
  if (end === -1) return { data: {}, body: source }
  const head = source.slice(3, end).split(/\r?\n/)
  const body = source.slice(end + 4).replace(/^\r?\n/, "")
  const data: Record<string, string> = {}
  for (let i = 0; i < head.length; i += 1) {
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(head[i] ?? "")
    if (!match) continue
    const key = match[1] ?? ""
    const raw = match[2] ?? ""
    const block: string[] = []
    while (i + 1 < head.length && /^\s+/.test(head[i + 1] ?? "")) {
      i += 1
      block.push((head[i] ?? "").trim())
    }
    data[key] = frontmatterValue(raw, block)
  }
  return { data, body }
}

/** Charge un Markdown et vérifie qu'il porte un `name` exploitable. */
function readMarkdown(file: string): MarkdownAsset {
  const { data, body } = parseFrontmatter(fs.readFileSync(file, "utf8"))
  const name = data.name?.trim() ?? path.basename(file, ".md")
  if (!name) throw new Error(`weekly-advisor: asset sans nom: ${file}`)
  return {
    name,
    description: data.description?.trim() ?? "",
    content: body.trim(),
    path: file,
  }
}

/** Skills : un dossier par skill, chacun portant un `SKILL.md`. */
function skillAssets(root: string): readonly MarkdownAsset[] {
  const dir = path.join(root, "skills")
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => readMarkdown(path.join(dir, entry.name, "SKILL.md")))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Agents et commandes : un fichier `.md` par entrée. */
function fileAssets(root: string, kind: "agents" | "commands"): readonly MarkdownAsset[] {
  const dir = path.join(root, kind)
  return fs
    .readdirSync(dir)
    .filter((entry) => entry.endsWith(".md"))
    .sort()
    .map((entry) => readMarkdown(path.join(dir, entry)))
}

/** Types JSON des primitives du contrat neutre. */
const JSON_TYPES: Readonly<Record<FieldSpec["kind"], "string" | "boolean" | "number">> = {
  string: "string",
  boolean: "boolean",
  number: "number",
  enum: "string",
}

/** Propriété JSON Schema d'un champ d'outil. */
interface PropertySchema {
  readonly type: "string" | "boolean" | "number"
  readonly description: string
  readonly enum?: readonly string[]
}

/**
 * Schéma d'entrée JSON d'un outil : objet fermé, `required` toujours présent.
 * L'index signature est celle qu'exige `JsonSchema` côté hôte.
 */
interface InputSchema {
  readonly [key: string]: unknown
  readonly type: "object"
  readonly properties: Readonly<Record<string, PropertySchema>>
  readonly required: readonly string[]
  readonly additionalProperties: false
}

/**
 * Traduit les champs d'un outil neutre en schéma JSON d'entrée.
 *
 * @param definition outil gelé du registre
 * @returns schéma `{type:"object", properties, required, additionalProperties:false}`
 * @throws si un champ `enum` ne déclare aucune valeur
 */
function toInputSchema(definition: ToolDefinition): InputSchema {
  const properties: Record<string, PropertySchema> = {}
  const required: string[] = []
  for (const field of definition.fields) {
    if (field.kind === "enum") {
      if (!field.values?.length) {
        throw new Error(`weekly-advisor: enum sans valeurs: ${definition.name}.${field.name}`)
      }
      properties[field.name] = {
        type: "string",
        description: field.description,
        enum: [...field.values],
      }
    } else {
      properties[field.name] = {
        type: JSON_TYPES[field.kind],
        description: field.description,
      }
    }
    if (field.required) required.push(field.name)
  }
  return { type: "object", properties, required, additionalProperties: false }
}

/**
 * Point d'entrée : enregistre outils, skills, agents et commande.
 *
 * @param ctx contexte fourni par l'hôte V2
 * @throws si une capability requise manque, ou si un asset est illisible
 */
export const setup = async (ctx: Plugin.Context): Promise<void> => {
  // Racine résolue avant les transforms : les callbacks restent purs et
  // rejouables (aucun accès disque à l'intérieur).
  const project = projectDirectory(ctx.location.project)
  const runtime = new WeeklyRuntime({
    location: {
      v2Directory: ctx.location.directory,
      v2ProjectDirectory: project,
      projectDirectory: project,
    },
  })

  const skills = skillAssets(ASSET_ROOT)
  const agents = fileAssets(ASSET_ROOT, "agents")
  const commands = fileAssets(ASSET_ROOT, "commands")

  // Admission : uniquement l'agent weekly-advisor explicitement sélectionné.
  await ctx.session.hook("prompt", (event) => {
    const selected = event.prompt.agents?.some((agent) => agent.name === AGENT) ?? false
    if (!selected) return
    runtime.preflightOrThrow()
  })

  // 21 outils, ordre du registre neutre.
  await ctx.tool.transform((editor) => {
    for (const definition of TOOL_REGISTRY) {
      const run = definition.run
      if (run === undefined) {
        throw new Error(`weekly-advisor: outil sans handler: ${definition.name}`)
      }
      editor.add({
        name: definition.name,
        description: definition.description,
        input: toInputSchema(definition),
        async execute(input, context) {
          return { content: await run(input as Readonly<Record<string, unknown>>, runtime, context.signal) }
        },
      })
    }
  })

  // Skills de branche : mêmes contenus que les SKILL.md d'origine.
  await ctx.skill.transform((editor) => {
    for (const asset of skills) {
      editor.add({
        id: asset.name as Skill.ID,
        name: asset.name as Skill.Name,
        description: asset.description,
        path: asset.path as Skill.Info["path"],
        content: asset.content,
      })
    }
  })

  // Agents : l'éditeur V2 n'expose pas d'ajout, `update` est la porte
  // d'enregistrement (upsert côté hôte).
  await ctx.agent.transform((editor) => {
    for (const asset of agents) {
      editor.update(asset.name, (agent) => {
        agent.description = asset.description
        agent.mode = asset.name === AGENT ? "primary" : "subagent"
        agent.instructions = asset.content
      })
    }
  })

  // Commande : le prompt de l'invocation est renvoyé à la session en
  // sélectionnant l'agent orchestrateur, comme le `agent:` du frontmatter V1.
  await ctx.command.transform((editor) => {
    for (const asset of commands) {
      editor.add({
        name: asset.name,
        description: asset.description,
        async execute({ sessionID, prompt, delivery }) {
          // Même contenu que l'invocation, agent orchestrateur sélectionné
          // (équivalent V2 du `agent:` du frontmatter de commande V1).
          await ctx.session.prompt({
            sessionID,
            text: prompt.text,
            files: prompt.files,
            agents: [...(prompt.agents ?? []), { name: AGENT }],
            skills: prompt.skills,
            delivery: delivery === "steer" || delivery === "queue" ? delivery : undefined,
          })
        },
      })
    }
  })
}

export default Plugin.define({ id: "weekly-advisor", setup })
