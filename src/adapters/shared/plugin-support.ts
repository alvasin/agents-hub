import type { z } from 'zod'
import { HubError } from '../../platform/errors'

// How to manage plugins with the agent's own commands. The adapter knows the arguments and the
// output, the core runs the program.
export interface PluginSupport {
  // Name of the agent's program on PATH.
  program: string
  listMarketplacesArgs: string[]
  listPluginsArgs: string[]
  // The source is "owner/repo" of GitHub or the URL of a git repository.
  getAddMarketplaceArgs(source: string): string[]
  getInstallArgs(pluginId: string): string[]
  readMarketplaces(output: string): AgentMarketplace[]
  // Ids of the plugins installed for the user, "name@marketplace".
  readPlugins(output: string): string[]
  // For an agent that lists nothing while files of a marketplace from its settings are missing.
  recovery?: MarketplaceRecovery
}

export interface AgentMarketplace {
  name: string
  // Git repository it comes from; undefined for a local folder or one the agent ships itself.
  repository?: string
}

export interface MarketplaceRecovery {
  // Names of the marketplaces without files, taken from the error of a list command.
  findIncomplete(errorText: string): string[]
  getRestoreArgs(marketplace: string): string[]
}

export function parseAgentOutput<Schema extends z.ZodType>(
  schema: Schema,
  output: string,
  program: string,
): z.output<Schema> {
  const parsed = schema.safeParse(parseJson(output))
  if (!parsed.success) {
    throw new HubError(
      'PLUGIN_OUTPUT_UNKNOWN',
      `"${program}" answered in a form agents-hub does not know. Update "${program}" and agents-hub.`,
      { program },
    )
  }

  return parsed.data
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
