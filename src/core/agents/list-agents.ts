import { getAdapter } from '../../adapters/registry'
import { loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { findInstalledAgents, type InstalledAgent } from '../init/init-hub'
import { hasHome, resolveTargetHome } from '../state/target-home'

export interface ConnectedAgent {
  targetId: string
  home: string
  isInstalled: boolean
}

export interface AvailableAgent extends InstalledAgent {
  // Connected agents whose skills folder this one reads by itself.
  readsSkillsOf: string[]
}

export interface AgentList {
  connected: ConnectedAgent[]
  // Installed on this computer, but not in the config.
  available: AvailableAgent[]
}

export async function listAgents(context: HubContext): Promise<AgentList> {
  const { targets } = await loadHubConfig(context)
  const connected: ConnectedAgent[] = []
  for (const target of targets) {
    const home = resolveTargetHome(target.home, getAdapter(target.agent), context)
    connected.push({ targetId: target.id, home, isInstalled: await hasHome(home) })
  }

  const connectedAgents = new Set(targets.map((target) => target.agent))
  const installed = await findInstalledAgents(context)
  const available = installed
    .filter((agent) => !connectedAgents.has(agent.id))
    .map((agent) => {
      const sources = getAdapter(agent.id).readsSkillsOf ?? []
      return { ...agent, readsSkillsOf: sources.filter((id) => connectedAgents.has(id)) }
    })

  return { connected, available }
}
