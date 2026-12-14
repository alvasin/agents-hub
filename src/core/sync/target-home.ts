import type { AgentAdapter } from '../../adapters/agent-adapter'
import { resolvePath } from '../../platform/paths'
import type { Target } from '../config/load-config'
import type { HubContext } from '../context'

// A home written in the config is a deliberate choice, so it beats a variable that may be
// left over in the environment.
export function resolveTargetHome(
  target: Target,
  adapter: AgentAdapter,
  context: HubContext,
): string {
  const { environment } = context
  const envHome = adapter.homeEnv === undefined ? undefined : environment.env[adapter.homeEnv]
  const home = target.home ?? envHome ?? adapter.defaultHome

  return resolvePath(home, environment.homeDir, environment)
}
