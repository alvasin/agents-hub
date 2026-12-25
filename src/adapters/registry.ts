import { HubError } from '../platform/errors'
import type { AgentAdapter } from './agent-adapter'
import { agentsSharedAdapter } from './agents-shared'
import { claudeCodeAdapter } from './claude-code/claude-code'
import { codexAdapter } from './codex/codex'
import { copilotCliAdapter } from './copilot-cli/copilot-cli'
import { geminiCliAdapter } from './gemini-cli/gemini-cli'
import { opencodeAdapter } from './opencode/opencode'

const ADAPTERS: AgentAdapter[] = [
  claudeCodeAdapter,
  codexAdapter,
  agentsSharedAdapter,
  geminiCliAdapter,
  copilotCliAdapter,
  opencodeAdapter,
]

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
