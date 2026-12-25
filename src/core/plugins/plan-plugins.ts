import type { AgentMarketplace } from '../../adapters/shared/plugin-support'
import type { PluginFailure } from './agent-program'
import { hidePassword, isSameRepository } from './repository'
import { getMarketplaceName } from './select-plugins'

// "planned" stays only after a dry run.
type StepStatus = 'planned' | 'done' | 'failed'

// Marketplaces that need nothing are left out.
export interface MarketplaceStep {
  name: string
  action: 'add' | 'restore'
  status: StepStatus
  error?: PluginFailure
}

export interface PluginStep {
  id: string
  // "present" was there before the run. "unknown" is for a dry run when the agent cannot list its
  // plugins until its marketplaces are restored.
  status: StepStatus | 'present' | 'unknown'
  error?: PluginFailure
}

export interface PluginPlan {
  marketplaces: MarketplaceStep[]
  plugins: PluginStep[]
  // Installed plugins from git marketplaces that the hub does not give to this agent.
  notInList: string[]
}

export interface PlanInput {
  wantedIds: string[]
  // Name to address, from the hub config.
  sources: Record<string, string>
  marketplaces: AgentMarketplace[]
  installedIds: string[]
}

export function planPlugins(input: PlanInput): PluginPlan {
  const { wantedIds, sources, marketplaces, installedIds } = input
  const marketplaceSteps: MarketplaceStep[] = []

  for (const name of new Set(wantedIds.map(getMarketplaceName))) {
    const error = checkSource(name, sources[name] ?? '', marketplaces)
    if (error !== undefined) {
      marketplaceSteps.push({ name, action: 'add', status: 'failed', error })
      continue
    }

    const isAdded = marketplaces.some((marketplace) => marketplace.name === name)
    if (!isAdded) {
      marketplaceSteps.push({ name, action: 'add', status: 'planned' })
    }
  }

  const plugins = wantedIds.map((id): PluginStep => {
    // Checked first: an installed plugin with this id may come from the wrong repository.
    const marketplace = marketplaceSteps.find((step) => step.name === getMarketplaceName(id))
    if (marketplace?.status === 'failed') {
      return blockPlugin(id)
    }

    return { id, status: installedIds.includes(id) ? 'present' : 'planned' }
  })

  return { marketplaces: marketplaceSteps, plugins, notInList: findNotInList(input) }
}

export function blockPlugin(id: string): PluginStep {
  const message = `marketplace "${getMarketplaceName(id)}" is not available`

  return { id, status: 'failed', error: { code: 'PLUGIN_MARKETPLACE_FAILED', message } }
}

// A marketplace is found by its name, so the name must lead to the repository of the hub config.
export function checkSource(
  name: string,
  source: string,
  marketplaces: AgentMarketplace[],
): PluginFailure | undefined {
  const sameName = marketplaces.find((marketplace) => marketplace.name === name)
  if (sameName !== undefined) {
    const { repository } = sameName
    const isExpected = repository !== undefined && isSameRepository(repository, source)
    if (isExpected) {
      return undefined
    }

    const actual =
      repository === undefined ? 'a place that is not a git repository' : hidePassword(repository)
    return {
      code: 'PLUGIN_MARKETPLACE_CONFLICT',
      message: `the agent already has a marketplace with this name from ${actual}, not from ${source}. Remove it from the agent or change the hub config.`,
    }
  }

  const sameSource = marketplaces.find(
    ({ repository }) => repository !== undefined && isSameRepository(repository, source),
  )
  if (sameSource !== undefined) {
    return {
      code: 'PLUGIN_MARKETPLACE_RENAMED',
      message: `${source} calls itself "${sameSource.name}". Use this name in the hub config.`,
    }
  }

  return undefined
}

// Plugins the agent ships itself and those from local folders cannot be in the hub's list.
function findNotInList({ wantedIds, marketplaces, installedIds }: PlanInput): string[] {
  const gitMarketplaces = marketplaces
    .filter(({ repository }) => repository !== undefined)
    .map(({ name }) => name)

  return installedIds.filter(
    (id) => !wantedIds.includes(id) && gitMarketplaces.includes(getMarketplaceName(id)),
  )
}
