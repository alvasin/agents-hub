import type { AgentAdapter } from '../../adapters/agent-adapter'
import type { AgentMarketplace, PluginSupport } from '../../adapters/shared/plugin-support'
import { HubError } from '../../platform/errors'
import { withoutGitPrompts } from '../../platform/git'
import type { ProgramCommand } from '../../platform/os/program/program'
import { resolvePath } from '../../platform/paths'
import { ProcessError, runProcess } from '../../platform/run-process'
import type { HubContext } from '../context'
import { agentProgramNotFound } from './plugin-errors'

export interface AgentProgram {
  support: PluginSupport
  command: ProgramCommand
  home: string
  env: Record<string, string | undefined>
}

export type AgentPluginsState =
  | { kind: 'readable'; marketplaces: AgentMarketplace[]; pluginIds: string[] }
  // The agent lists nothing until the files of these marketplaces are downloaded again.
  | { kind: 'incomplete'; marketplaces: IncompleteMarketplace[] }

export interface IncompleteMarketplace {
  name: string
  restoreArgs: string[]
}

export async function findAgentProgram(
  adapter: AgentAdapter,
  support: PluginSupport,
  home: string,
  context: HubContext,
): Promise<AgentProgram> {
  const command = await context.os.findProgram(support.program, context.environment.env.PATH)
  if (command === undefined) {
    throw agentProgramNotFound(support.program)
  }

  return { support, command, home, env: createAgentEnvironment(adapter, home, context) }
}

// The variable tells the agent which of its homes to change. For the default home it is removed
// instead: Claude Code keeps .claude.json in another place as soon as the variable is set.
function createAgentEnvironment(
  adapter: AgentAdapter,
  home: string,
  { environment, os }: HubContext,
): Record<string, string | undefined> {
  // Nobody would see a question of git behind the agent, and the run would wait forever.
  const env = withoutGitPrompts(environment.env)
  if (adapter.homeEnv === undefined) {
    return env
  }

  const defaultHome = resolvePath(adapter.defaultHome, environment.homeDir, environment)
  env[adapter.homeEnv] = os.isSamePath(home, defaultHome) ? undefined : home

  return env
}

export async function readAgentPlugins(agent: AgentProgram): Promise<AgentPluginsState> {
  const { support } = agent

  try {
    return {
      kind: 'readable',
      marketplaces: support.readMarketplaces(await runAgent(agent, support.listMarketplacesArgs)),
      pluginIds: support.readPlugins(await runAgent(agent, support.listPluginsArgs)),
    }
  } catch (error) {
    const marketplaces = findIncompleteMarketplaces(support, error)
    if (marketplaces.length > 0) {
      return { kind: 'incomplete', marketplaces }
    }

    throw error
  }
}

function findIncompleteMarketplaces(
  { recovery }: PluginSupport,
  error: unknown,
): IncompleteMarketplace[] {
  if (recovery === undefined || !(error instanceof ProcessError)) {
    return []
  }

  return recovery
    .findIncomplete(error.failure.message)
    .map((name) => ({ name, restoreArgs: recovery.getRestoreArgs(name) }))
}

// Started in its own home, so that settings of a project in the current folder do not mix in.
export function runAgent({ command, home, env }: AgentProgram, args: string[]): Promise<string> {
  return runProcess(command.file, [...command.leadingArgs, ...args], home, env)
}

export interface PluginFailure {
  // Stable for --json.
  code: string
  message: string
}

// Failures the user can act on. A bug is thrown further.
export function describeFailure(error: unknown): PluginFailure {
  if (error instanceof HubError) {
    return { code: error.code, message: error.message }
  }

  if (error instanceof ProcessError) {
    return { code: 'AGENT_COMMAND_FAILED', message: error.message }
  }

  throw error
}
