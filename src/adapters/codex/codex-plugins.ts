import { z } from 'zod'
import {
  type AgentMarketplace,
  type PluginSupport,
  parseAgentOutput,
} from '../shared/plugin-support'

const PROGRAM = 'codex'

const marketplacesSchema = z.object({
  marketplaces: z.array(
    z.object({
      name: z.string(),
      marketplaceSource: z.object({ sourceType: z.string(), source: z.string() }).nullish(),
    }),
  ),
})

const pluginsSchema = z.object({ installed: z.array(z.object({ pluginId: z.string() })) })

// A line of the error: "- `name` at <folder>: marketplace root does not contain ...".
const INCOMPLETE_MARKETPLACE_PATTERN = /^- `([A-Za-z0-9][\w.-]*)` at /gm

export const codexPlugins: PluginSupport = {
  program: PROGRAM,
  listMarketplacesArgs: ['plugin', 'marketplace', 'list', '--json'],
  listPluginsArgs: ['plugin', 'list', '--json'],
  getAddMarketplaceArgs: (source) => ['plugin', 'marketplace', 'add', source, '--json'],
  getInstallArgs: (pluginId) => ['plugin', 'add', pluginId, '--json'],
  readMarketplaces: (output) =>
    parseAgentOutput(marketplacesSchema, output, PROGRAM).marketplaces.map(toMarketplace),
  readPlugins: (output) =>
    parseAgentOutput(pluginsSchema, output, PROGRAM).installed.map((plugin) => plugin.pluginId),
  // config.toml moved to a new computer names marketplaces whose files Codex keeps elsewhere.
  recovery: {
    findIncomplete: (errorText) =>
      [...errorText.matchAll(INCOMPLETE_MARKETPLACE_PATTERN)].map((match) => match[1] ?? ''),
    getRestoreArgs: (marketplace) => ['plugin', 'marketplace', 'upgrade', marketplace, '--json'],
  },
}

type MarketplaceEntry = z.infer<typeof marketplacesSchema>['marketplaces'][number]

function toMarketplace({ name, marketplaceSource }: MarketplaceEntry): AgentMarketplace {
  const isGit = marketplaceSource?.sourceType === 'git'

  return isGit ? { name, repository: marketplaceSource.source } : { name }
}
