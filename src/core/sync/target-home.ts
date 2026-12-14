import type { AgentAdapter } from '../../adapters/agent-adapter'
import { inspectPath } from '../../platform/links/inspect'
import { resolvePath } from '../../platform/paths'
import type { HubContext } from '../context'

// A home written in the config is a deliberate choice, so it beats a variable that may be
// left over in the environment.
export function resolveTargetHome(
  configHome: string | undefined,
  adapter: AgentAdapter,
  context: HubContext,
): string {
  const { environment } = context
  const envHome = adapter.homeEnv === undefined ? undefined : environment.env[adapter.homeEnv]
  const home = configHome ?? envHome ?? adapter.defaultHome

  return resolvePath(home, environment.homeDir, environment)
}

// A missing home means the agent is not installed. A linked home counts as present.
export async function hasHome(home: string): Promise<boolean> {
  const state = await inspectPath(home)

  return state.kind === 'directory' || state.kind === 'link'
}
