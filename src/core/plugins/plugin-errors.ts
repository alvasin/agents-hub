import { HubError } from '../../platform/errors'

export function pluginNotListed(workspace: string, pluginId: string): HubError {
  return new HubError(
    'PLUGIN_NOT_FOUND',
    `Workspace "${workspace}" selects plugin "${pluginId}", which is not in "plugins.install"`,
    { workspace, pluginId },
  )
}

export function noPluginsSelected(): HubError {
  return new HubError(
    'PLUGINS_NOT_SELECTED',
    'No workspace selects plugins, so nothing was installed. Add "plugins" to a workspace in agents-hub.yaml: "*" for the whole list, or the names of plugins.',
  )
}

export function marketplaceNotDeclared(pluginId: string, marketplace: string): HubError {
  return new HubError(
    'PLUGIN_MARKETPLACE_UNKNOWN',
    `Plugin "${pluginId}" needs marketplace "${marketplace}". Add its repository to "plugins.marketplaces".`,
    { pluginId, marketplace },
  )
}

export function marketplacesNotRestored(program: string, marketplaces: string[]): HubError {
  return new HubError(
    'PLUGIN_MARKETPLACES_NOT_RESTORED',
    `"${program}" cannot list plugins: it has no files of ${marketplaces.join(', ')}, and downloading them again did not help. Remove these marketplaces from the agent or fix their sources.`,
    { program, marketplaces },
  )
}

export function agentProgramNotFound(program: string): HubError {
  return new HubError(
    'AGENT_PROGRAM_NOT_FOUND',
    `"${program}" is not found on PATH, and plugins are installed with it. Install it or fix PATH, then run the command again.`,
    { program },
  )
}
