import { join } from 'node:path'
import { hasBareVariable } from '../shared/bare-variable'
import type { McpSupport } from '../shared/mcp-support'

// Copilot CLI requires the list of tools it may use.
const ALL_TOOLS = ['*']

// "copilot mcp add" is not used: on Windows the copilot.cmd of an npm install cannot be started
// without a shell.
export const copilotCliMcp: McpSupport = {
  findStore: ({ home }) => ({
    kind: 'json-file',
    path: join(home, 'mcp-config.json'),
    serversKey: 'mcpServers',
  }),
  translate: (server) => {
    if (hasBareVariable(server)) {
      return {
        kind: 'unsupported',
        reason: 'Copilot CLI would replace the text after "$" with a variable',
      }
    }

    if (server.kind === 'stdio') {
      const { command, args, env } = server
      return {
        kind: 'supported',
        definition: { type: 'local', command, args, env, tools: ALL_TOOLS },
      }
    }

    const { transport, url, headers } = server
    if (url.includes('${')) {
      return {
        kind: 'unsupported',
        reason: 'Copilot CLI is not known to expand variables in a url',
      }
    }

    return {
      kind: 'supported',
      definition: { type: transport, url, headers, tools: ALL_TOOLS },
    }
  },
}
