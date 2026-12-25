import { join } from 'node:path'
import { getAdapter } from '../../adapters/registry'
import { withLock } from '../../platform/lock'
import { type HubConfig, loadHubConfig, type Target } from '../config/load-config'
import type { PluginsConfig } from '../config/plugins-schema'
import type { HubContext } from '../context'
import { hasHome, resolveTargetHome } from '../state/target-home'
import {
  type AgentPluginsState,
  type AgentProgram,
  describeFailure,
  findAgentProgram,
  type PluginFailure,
  readAgentPlugins,
  runAgent,
} from './agent-program'
import {
  blockPlugin,
  checkSource,
  type MarketplaceStep,
  type PluginPlan,
  type PluginStep,
  planPlugins,
} from './plan-plugins'
import { marketplacesNotRestored } from './plugin-errors'
import {
  checkMarketplaces,
  checkSelections,
  getMarketplaceName,
  selectPlugins,
} from './select-plugins'

export type PluginTargetOutcome =
  | ({ kind: 'checked'; targetId: string; home: string } & PluginPlan)
  | { kind: 'unsupported'; targetId: string; agent: string }
  | { kind: 'home-missing'; targetId: string; home: string }
  // The agent did not even tell what it has.
  | { kind: 'failed'; targetId: string; home: string; error: PluginFailure }

export type PluginSyncResult =
  { kind: 'no-list' } | { kind: 'finished'; targets: PluginTargetOutcome[] }

type ReadableState = Extract<AgentPluginsState, { kind: 'readable' }>

// Not the sync lock: a download takes minutes, and links must keep syncing meanwhile.
const PLUGINS_LOCK_FILE = join('.hub', 'plugins.lock')

export function syncPlugins(
  context: HubContext,
  options: { dryRun: boolean },
): Promise<PluginSyncResult> {
  if (options.dryRun) {
    return checkTargets(context, true)
  }

  return withLock(join(context.hubDir, PLUGINS_LOCK_FILE), context.logger, () =>
    checkTargets(context, false),
  )
}

async function checkTargets(context: HubContext, isDryRun: boolean): Promise<PluginSyncResult> {
  const config = await loadHubConfig(context)
  const { plugins } = config
  if (plugins === undefined) {
    return { kind: 'no-list' }
  }

  // Before the first change, so that a mistake in the config stops the whole run.
  checkMarketplaces(plugins)
  checkSelections(plugins, config.workspaces)
  const selections = config.targets.map((target) => ({
    target,
    wantedIds: selectForTarget(target, config, plugins, context),
  }))

  // One by one: profiles of one agent share its program and its download cache.
  const targets: PluginTargetOutcome[] = []
  for (const { target, wantedIds } of selections) {
    targets.push(await syncTarget(target, wantedIds, plugins.marketplaces, isDryRun, context))
  }

  return { kind: 'finished', targets }
}

function selectForTarget(
  target: Target,
  config: HubConfig,
  plugins: PluginsConfig,
  context: HubContext,
): string[] {
  // The config loader has already checked that every target's workspace exists.
  const workspace = config.workspaces[target.workspace]
  if (workspace === undefined) {
    throw new Error(`workspace "${target.workspace}" is missing from a validated config`)
  }

  const log = context.logger.child('plugins')

  return selectPlugins(target.workspace, workspace.plugins, plugins.install, log)
}

async function syncTarget(
  target: Target,
  wantedIds: string[],
  sources: Record<string, string>,
  isDryRun: boolean,
  context: HubContext,
): Promise<PluginTargetOutcome> {
  const targetId = target.id
  const adapter = getAdapter(target.agent)
  if (adapter.plugins === undefined) {
    return { kind: 'unsupported', targetId, agent: target.agent }
  }

  const home = resolveTargetHome(target.home, adapter, context)
  if (!(await hasHome(home))) {
    return { kind: 'home-missing', targetId, home }
  }

  try {
    const agent = await findAgentProgram(adapter, adapter.plugins, home, context)
    const plan = isDryRun
      ? await previewAgent(agent, wantedIds, sources)
      : await updateAgent(agent, wantedIds, sources)

    return { kind: 'checked', targetId, home, ...plan }
  } catch (error) {
    const failure = describeFailure(error)
    context.logger.child('plugins').info(`target "${targetId}" failed: ${failure.message}`)

    return { kind: 'failed', targetId, home, error: failure }
  }
}

async function previewAgent(
  agent: AgentProgram,
  wantedIds: string[],
  sources: Record<string, string>,
): Promise<PluginPlan> {
  const state = await readAgentPlugins(agent)
  if (state.kind === 'readable') {
    return planFromState(state, wantedIds, sources)
  }

  return {
    marketplaces: state.marketplaces.map(({ name }) => ({
      name,
      action: 'restore',
      status: 'planned',
    })),
    plugins: wantedIds.map((id) => ({ id, status: 'unknown' })),
    notInList: [],
  }
}

async function updateAgent(
  agent: AgentProgram,
  wantedIds: string[],
  sources: Record<string, string>,
): Promise<PluginPlan> {
  const { state, restored } = await readRestored(agent)
  const plan = planFromState(state, wantedIds, sources)

  const added = await addMarketplaces(agent, plan.marketplaces, sources)
  const plugins = await installPlugins(agent, plan.plugins, added)

  return { ...plan, marketplaces: [...restored, ...added], plugins }
}

function planFromState(
  { marketplaces, pluginIds }: ReadableState,
  wantedIds: string[],
  sources: Record<string, string>,
): PluginPlan {
  return planPlugins({ wantedIds, sources, marketplaces, installedIds: pluginIds })
}

async function readRestored(
  agent: AgentProgram,
): Promise<{ state: ReadableState; restored: MarketplaceStep[] }> {
  const state = await readAgentPlugins(agent)
  if (state.kind === 'readable') {
    return { state, restored: [] }
  }

  const restored: MarketplaceStep[] = []
  for (const { name, restoreArgs } of state.marketplaces) {
    await runAgent(agent, restoreArgs)
    restored.push({ name, action: 'restore', status: 'done' })
  }

  return { state: await readReadable(agent), restored }
}

async function readReadable(agent: AgentProgram): Promise<ReadableState> {
  const state = await readAgentPlugins(agent)
  if (state.kind === 'incomplete') {
    const names = state.marketplaces.map(({ name }) => name)
    throw marketplacesNotRestored(agent.support.program, names)
  }

  return state
}

async function addMarketplaces(
  agent: AgentProgram,
  steps: MarketplaceStep[],
  sources: Record<string, string>,
): Promise<MarketplaceStep[]> {
  const results: MarketplaceStep[] = []

  for (const step of steps) {
    if (step.status !== 'planned') {
      results.push(step)
      continue
    }

    const error = await addMarketplace(agent, step.name, sources[step.name] ?? '')
    if (error === undefined) {
      results.push({ ...step, status: 'done' })
    } else {
      results.push({ ...step, status: 'failed', error })
    }
  }

  return results
}

// The name comes from the repository, so only the agent's list tells whether it is the expected one.
async function addMarketplace(
  agent: AgentProgram,
  name: string,
  source: string,
): Promise<PluginFailure | undefined> {
  try {
    await runAgent(agent, agent.support.getAddMarketplaceArgs(source))
    const { marketplaces } = await readReadable(agent)

    const error = checkSource(name, source, marketplaces)
    if (error !== undefined) {
      return error
    }

    const isAdded = marketplaces.some((marketplace) => marketplace.name === name)
    return isAdded ? undefined : notListedAfterwards()
  } catch (error) {
    return describeFailure(error)
  }
}

async function installPlugins(
  agent: AgentProgram,
  steps: PluginStep[],
  marketplaces: MarketplaceStep[],
): Promise<PluginStep[]> {
  const failedMarketplaces = marketplaces
    .filter(({ status }) => status === 'failed')
    .map(({ name }) => name)
  const results: PluginStep[] = []

  for (const step of steps) {
    if (step.status !== 'planned') {
      results.push(step)
    } else if (failedMarketplaces.includes(getMarketplaceName(step.id))) {
      results.push(blockPlugin(step.id))
    } else {
      results.push(await installPlugin(agent, step.id))
    }
  }

  return results
}

async function installPlugin(agent: AgentProgram, id: string): Promise<PluginStep> {
  try {
    await runAgent(agent, agent.support.getInstallArgs(id))
    const { pluginIds } = await readReadable(agent)
    if (!pluginIds.includes(id)) {
      return { id, status: 'failed', error: notListedAfterwards() }
    }

    return { id, status: 'done' }
  } catch (error) {
    return { id, status: 'failed', error: describeFailure(error) }
  }
}

function notListedAfterwards(): PluginFailure {
  return {
    code: 'PLUGIN_NOT_LISTED',
    message: 'the agent reported success but does not list it',
  }
}

export function hasPluginFailures(targets: PluginTargetOutcome[]): boolean {
  return targets.some((target) => {
    if (target.kind !== 'checked') {
      return target.kind === 'failed'
    }

    return [...target.marketplaces, ...target.plugins].some(({ status }) => status === 'failed')
  })
}
