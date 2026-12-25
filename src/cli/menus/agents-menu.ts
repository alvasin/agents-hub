import { connectAgent, planConnection } from '../../core/agents/connect-agent'
import { type AvailableAgent, type ConnectedAgent, listAgents } from '../../core/agents/list-agents'
import { loadHubConfig } from '../../core/config/load-config'
import type { HubContext } from '../../core/context'
import { ejectAgents } from '../../core/eject/eject-agents'
import { loadMachineSettings } from '../../core/machine-settings'
import { hasFailedSync } from '../../core/sync/sync-after-change'
import { renderConnectionPlan, renderDisconnection } from '../output/agents-output'
import { renderEjectFailures } from '../output/eject-output'
import { renderBackups } from '../output/skill-library-output'
import type { CliIo } from '../runtime/cli-io'
import { withSpinner } from '../runtime/feedback'
import type { GlobalOptions } from '../runtime/global-options'
import type { SelectOption } from '../runtime/prompts'
import { showSync } from '../runtime/show-sync'
import { selectSkillChoice } from './select-skill-choice'

const BACK = 'back'
const CONNECTED_PREFIX = 'connected:'
const AVAILABLE_PREFIX = 'available:'

// Returns the command to run, or undefined when the user went back.
export async function browseAgents(
  io: CliIo,
  context: HubContext,
  options: GlobalOptions,
): Promise<string[] | undefined> {
  while (true) {
    const { connected, available } = await listAgents(context)
    const choice = await io.prompts.select('Agents', buildAgentOptions(connected, available))

    const connectedAgent = connected.find((agent) => choice === CONNECTED_PREFIX + agent.targetId)
    if (connectedAgent !== undefined) {
      if (await confirmDisconnection(io, context, connectedAgent.targetId)) {
        return ['eject', '--target', connectedAgent.targetId]
      }
      continue
    }

    const availableAgent = available.find((agent) => choice === AVAILABLE_PREFIX + agent.id)
    if (availableAgent === undefined) {
      return undefined
    }

    await connect(io, context, options, availableAgent)
  }
}

function buildAgentOptions(connected: ConnectedAgent[], available: AvailableAgent[]) {
  const options: SelectOption[] = []

  if (connected.length > 0) {
    options.push({ value: 'heading:connected', label: 'Connected', isDisabled: true })
    for (const { targetId, home, isInstalled } of connected) {
      const label = isInstalled ? targetId : `${targetId}  (not installed on this computer)`
      options.push({ value: CONNECTED_PREFIX + targetId, label: `${label}  ${home}` })
    }
  }

  if (available.length > 0) {
    options.push({ value: 'heading:available', label: 'Found, not connected', isDisabled: true })
    for (const agent of available) {
      options.push({ value: AVAILABLE_PREFIX + agent.id, label: describeAvailable(agent) })
    }
  }

  return [...options, { value: BACK, label: 'Back' }]
}

function describeAvailable({ id, home, isOptIn, readsSkillsOf }: AvailableAgent): string {
  let label = `${id}  ${home}`
  if (isOptIn) {
    label += '  (a folder several agents read, skills may show up twice)'
  }
  if (readsSkillsOf.length > 0) {
    label += `  (already reads ${readsSkillsOf.join(', ')} skills)`
  }

  return label
}

async function confirmDisconnection(
  io: CliIo,
  context: HubContext,
  targetId: string,
): Promise<boolean> {
  const plan = await ejectAgents(context, { dryRun: true, targetIds: [targetId] })
  if (plan.failures.length > 0) {
    for (const line of renderEjectFailures(plan.failures, io.theme)) {
      io.stderr(line)
    }
    return false
  }

  io.prompts.note(renderDisconnection(plan), `Disconnect ${targetId}`)

  return (await io.prompts.confirm(`Disconnect ${targetId}?`)) === true
}

async function connect(
  io: CliIo,
  context: HubContext,
  options: GlobalOptions,
  agent: AvailableAgent,
): Promise<void> {
  const workspace = await selectWorkspace(io, context)
  if (workspace === undefined) {
    return
  }

  const plan = await planConnection(context, agent.id, workspace)
  const keptSkills = new Map<string, string>()
  for (const { name, choices } of plan.questions) {
    const from = await selectSkillChoice(io, name, choices)
    if (from === undefined) {
      return
    }

    keptSkills.set(name, from)
  }

  io.prompts.note(renderConnectionPlan(plan, keptSkills, agent, io.theme), `Connect ${agent.id}`)
  const isConfirmed = await io.prompts.confirm(
    `Connect ${agent.id}? Files the hub replaces go to backups.`,
  )
  if (isConfirmed !== true) {
    return
  }

  const { backups, sync } = await withSpinner(
    io,
    options,
    {
      start: `Connecting ${agent.id}`,
      success: `${agent.id} connected`,
      failure: `${agent.id} is in the config, but sync failed`,
    },
    () => connectAgent(context, { agentId: agent.id, workspace, keptSkills, now: io.now() }),
    (connection) => hasFailedSync(connection.sync),
  )
  showSync(io, options, sync, 'Sync', renderBackups(backups, io.theme))

  const { isAutosyncOn } = await loadMachineSettings(context)
  if (isAutosyncOn === false) {
    io.stdout(
      'Autosync is off: changes will not sync by themselves. Turn it on: agents-hub settings autosync on',
    )
  }
}

async function selectWorkspace(io: CliIo, context: HubContext): Promise<string | undefined> {
  const names = Object.keys((await loadHubConfig(context)).workspaces)
  if (names.length === 1) {
    return names[0]
  }
  if (names.length === 0) {
    io.stdout('The config has no workspaces. Add one to agents-hub.yaml first.')
    return undefined
  }

  return io.prompts.select(
    'Which workspace should it use?',
    names.map((name) => ({ value: name, label: name })),
  )
}
