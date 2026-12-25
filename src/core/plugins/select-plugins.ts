import type { Logger } from '../../platform/log/logger'
import type { Workspace } from '../config/config-schema'
import type { PluginSelector, PluginsConfig } from '../config/plugins-schema'
import { marketplaceNotDeclared, noPluginsSelected, pluginNotListed } from './plugin-errors'

// Plugins of the list that a workspace gives to its agents.
export function selectPlugins(
  workspaceName: string,
  selector: PluginSelector,
  listedIds: string[],
  log: Logger,
): string[] {
  const uniqueIds = [...new Set(listedIds)]
  if (selector === '*') {
    return uniqueIds
  }

  const isSelection = Array.isArray(selector)
  const namedIds = new Set(isSelection ? selector : selector.exclude)
  for (const id of namedIds) {
    if (uniqueIds.includes(id)) {
      continue
    }

    if (isSelection) {
      throw pluginNotListed(workspaceName, id)
    }

    log.warn(`workspace "${workspaceName}" excludes unknown plugin "${id}"`)
  }

  return uniqueIds.filter((id) => namedIds.has(id) === isSelection)
}

export function checkMarketplaces({ install, marketplaces }: PluginsConfig): void {
  for (const id of install) {
    const marketplace = getMarketplaceName(id)
    if (!Object.hasOwn(marketplaces, marketplace)) {
      throw marketplaceNotDeclared(id, marketplace)
    }
  }
}

// Otherwise a list that reaches no agent would look like a successful run.
export function checkSelections(
  { install }: PluginsConfig,
  workspaces: Record<string, Workspace>,
): void {
  const isAnySelected = Object.values(workspaces).some(
    ({ plugins }) => !Array.isArray(plugins) || plugins.length > 0,
  )
  if (install.length > 0 && !isAnySelected) {
    throw noPluginsSelected()
  }
}

export function getMarketplaceName(pluginId: string): string {
  return pluginId.slice(pluginId.indexOf('@') + 1)
}
