import { realpath } from 'node:fs/promises'
import type { AgentAdapter } from '../../adapters/agent-adapter'
import { inspectPath } from '../../platform/links/inspect'
import { isInsideDir, resolvePath } from '../../platform/paths'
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

// An agent's skills folder may itself be a link into the hub. What it shows then is the hub's
// own content, which must be neither copied nor replaced.
export async function isStoredInHub(path: string, context: HubContext): Promise<boolean> {
  return isInsideDir(await realpath(context.hubDir), await realpath(path))
}

// A missing home means the agent is not installed. A linked home counts as present.
export async function hasHome(home: string): Promise<boolean> {
  const state = await inspectPath(home)

  return state.kind === 'directory' || state.kind === 'link'
}
