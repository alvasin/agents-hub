import type { AdapterNotice, AgentAdapter } from '../../adapters/agent-adapter'
import type { McpDefinition, McpServer } from '../../adapters/shared/mcp-support'
import type { HubContext } from '../context'
import type { McpTarget } from './plan-mcp'

export const MCP_SERVER_UNSUPPORTED = 'MCP_SERVER_UNSUPPORTED'
export const MCP_AGENT_UNSUPPORTED = 'MCP_AGENT_UNSUPPORTED'

export interface PreparedMcp {
  target?: McpTarget
  notices: AdapterNotice[]
}

export function prepareMcp(
  adapter: AgentAdapter,
  home: string,
  servers: Record<string, McpServer>,
  context: HubContext,
): PreparedMcp {
  if (adapter.mcp === undefined) {
    // An opt-in adapter is a shared folder, not an agent that could start a server.
    const hasNothingToReport = Object.keys(servers).length === 0 || adapter.isOptIn === true
    if (hasNothingToReport) {
      return { notices: [] }
    }

    return {
      notices: [
        {
          code: MCP_AGENT_UNSUPPORTED,
          message: `MCP servers are not added to ${adapter.id}: agents-hub does not support this yet`,
        },
      ],
    }
  }

  const definitions = new Map<string, McpDefinition>()
  const notices: AdapterNotice[] = []
  for (const [name, server] of Object.entries(servers)) {
    const translation = adapter.mcp.translate(server)
    if (translation.kind === 'supported') {
      definitions.set(name, translation.definition)
      continue
    }

    notices.push({
      code: MCP_SERVER_UNSUPPORTED,
      message: `MCP server "${name}" is not added: ${translation.reason}`,
    })
  }

  const store = adapter.mcp.findStore({
    home,
    environment: context.environment,
    isSamePath: context.os.isSamePath,
  })

  return { target: { store, definitions }, notices }
}
