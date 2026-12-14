import { HubError } from '../platform/errors'
import type { AgentAdapter } from './agent-adapter'
import { claudeCodeAdapter } from './claude-code'
import { codexAdapter } from './codex'

const ADAPTERS: AgentAdapter[] = [claudeCodeAdapter, codexAdapter]

export function getAdapter(agent: string): AgentAdapter {
  const adapter = ADAPTERS.find((candidate) => candidate.id === agent)
  if (adapter === undefined) {
    throw unknownAgent(agent)
  }

  return adapter
}

export function listAdapters(): AgentAdapter[] {
  return [...ADAPTERS]
}

function unknownAgent(agent: string): HubError {
  const known = ADAPTERS.map((adapter) => adapter.id)

  return new HubError(
    'ADAPTER_UNKNOWN',
    `Unknown agent "${agent}". Supported agents: ${known.join(', ')}`,
    { agent, known },
  )
}
