import type { McpServer } from './mcp-support'

// Some agents also read $NAME as a variable, and the hub config means plain text by it.
export function hasBareVariable(server: McpServer): boolean {
  return getTexts(server).some((text) => /\$\w/.test(text))
}

function getTexts(server: McpServer): string[] {
  if (server.kind === 'stdio') {
    return [server.command, ...server.args, ...Object.values(server.env)]
  }

  return [server.url, ...Object.values(server.headers)]
}
