import { join } from 'node:path'
import { hasBareVariable } from '../shared/bare-variable'
import type { McpSupport } from '../shared/mcp-support'

// "gemini mcp add" is not used: it may write the values of variables into the file.
export const geminiCliMcp: McpSupport = {
  findStore: ({ home }) => ({
    kind: 'json-file',
    path: join(home, 'settings.json'),
    serversKey: 'mcpServers',
  }),
  translate: (server) => {
    if (hasBareVariable(server)) {
      return {
        kind: 'unsupported',
        reason: 'Gemini CLI would replace the text after "$" with a variable',
      }
    }

    if (server.kind === 'stdio') {
      const { command, args, env } = server
      return { kind: 'supported', definition: { command, args, env } }
    }

    const { transport, url, headers } = server
    return { kind: 'supported', definition: { type: transport, url, headers } }
  },
}
