import { join } from 'node:path'
import type { McpServer, McpSupport, McpTranslation } from '../shared/mcp-support'

// Versions 1 and 2 both read servers right under "mcp". Version 2 also has "mcp.servers", and
// opencode.jsonc is read after opencode.json: a server of the same name there wins over ours.
export const opencodeMcp: McpSupport = {
  findStore: ({ home }) => {
    const path = join(home, 'opencode.json')
    const commentedPath = join(home, 'opencode.jsonc')

    return {
      kind: 'json-file',
      path,
      serversKey: 'mcp',
      overriddenBy: [
        { path, keys: ['mcp', 'servers'] },
        { path: commentedPath, keys: ['mcp'] },
        { path: commentedPath, keys: ['mcp', 'servers'] },
      ],
    }
  },
  translate,
}

function translate(server: McpServer): McpTranslation {
  // OpenCode replaces these anywhere in the file, and the hub config means plain text by them.
  if (/\{(env|file):/.test(JSON.stringify(server))) {
    return { kind: 'unsupported', reason: 'OpenCode would replace {env:...} and {file:...}' }
  }

  if (server.kind === 'stdio') {
    const { command, args, env } = server
    return {
      kind: 'supported',
      definition: {
        type: 'local',
        command: [command, ...args].map(toOpencodeText),
        environment: mapTexts(env),
      },
    }
  }

  if (server.transport === 'sse') {
    return { kind: 'unsupported', reason: 'OpenCode does not support sse servers' }
  }

  return {
    kind: 'supported',
    definition: {
      type: 'remote',
      url: toOpencodeText(server.url),
      headers: mapTexts(server.headers),
    },
  }
}

function mapTexts(texts: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(texts).map(([name, text]) => [name, toOpencodeText(text)]),
  )
}

function toOpencodeText(text: string): string {
  return text.replace(/\$\{(\w+)\}/g, '{env:$1}')
}
