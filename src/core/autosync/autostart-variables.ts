import { listAdapters } from '../../adapters/registry'
import type { HubContext } from '../context'

// The system starts the watcher without the variables of this terminal. Without PATH a sync does
// not find git and the agents, without the others it would look at different folders.
export function getAutostartVariables({ environment }: HubContext): Record<string, string> {
  const agentHomes = listAdapters().flatMap(({ homeEnv }) => homeEnv ?? [])
  const names = ['PATH', 'XDG_CONFIG_HOME', ...agentHomes]

  return Object.fromEntries(
    names.flatMap((name) => {
      const value = environment.env[name]
      return value === undefined ? [] : [[name, value]]
    }),
  )
}
