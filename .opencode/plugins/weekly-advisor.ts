/**
 * Shim de développement du plugin weekly-advisor.
 *
 * La source unique est le paquet `packages/opencode-weekly-advisor`. Ce fichier
 * ne porte aucune logique : il charge l'entrée du paquet en source (`.ts`, type
 * stripping Node 24) pour que l'hôte OpenCode du dépôt voie exactement le code
 * du paquet, sans build intermédiaire.
 *
 * Le specifier est passé par une variable typée `string` : le paquet n'est pas
 * encore construit ici, et l'analyse statique ne doit pas exiger `dist/`.
 */
const SOURCE_ENTRY: string = "../../packages/opencode-weekly-advisor/src/index.ts"

const entry = (await import(SOURCE_ENTRY)) as { readonly default: unknown }

export default entry.default
