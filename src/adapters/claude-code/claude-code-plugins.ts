import { z } from 'zod'
import {
  type AgentMarketplace,
  type PluginSupport,
  parseAgentOutput,
} from '../shared/plugin-support'

const PROGRAM = 'claude'

const marketplacesSchema = z.array(
  z.object({
    name: z.string(),
    source: z.string(),
    repo: z.string().optional(),
    url: z.string().optional(),
  }),
)

const pluginsSchema = z.array(z.object({ id: z.string(), scope: z.string() }))

export const claudeCodePlugins: PluginSupport = {
  program: PROGRAM,
  listMarketplacesArgs: ['plugin', 'marketplace', 'list', '--json'],
  listPluginsArgs: ['plugin', 'list', '--json'],
  getAddMarketplaceArgs: (source) => ['plugin', 'marketplace', 'add', source, '--json'],
  // Without "--yes": a marketplace may ask to run its own command, and only the user may agree.
  getInstallArgs: (pluginId) => ['plugin', 'install', pluginId, '--scope', 'user', '--json'],
  readMarketplaces: (output) =>
    parseAgentOutput(marketplacesSchema, output, PROGRAM).map(toMarketplace),
  readPlugins: (output) =>
    parseAgentOutput(pluginsSchema, output, PROGRAM)
      .filter((plugin) => plugin.scope === 'user')
      .map((plugin) => plugin.id),
}

function toMarketplace(entry: z.infer<typeof marketplacesSchema>[number]): AgentMarketplace {
  switch (entry.source) {
    case 'github':
      return { name: entry.name, repository: entry.repo }
    case 'git':
      return { name: entry.name, repository: entry.url }
    default:
      return { name: entry.name }
  }
}
