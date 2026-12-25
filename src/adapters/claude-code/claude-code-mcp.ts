import { join } from 'node:path'
import type { McpDefinition, McpHome, McpServer, McpSupport } from '../shared/mcp-support'

// Claude Code rewrites this file all the time while it runs, so only its own command changes it.
export const claudeCodeMcp: McpSupport = {
  findStore: (home) => ({
    kind: 'json-with-command',
    ...findUserConfig(home),
    serversKey: 'mcpServers',
    program: 'claude',
    getAddArgs: (name, json) => ['mcp', 'add-json', '--scope', 'user', name, json],
    getRemoveArgs: (name) => ['mcp', 'remove', '--scope', 'user', name],
  }),
  translate: (server) => ({ kind: 'supported', definition: toDefinition(server) }),
}

// ~/.claude.json lies next to the default home, but inside a home set by CLAUDE_CONFIG_DIR.
function findUserConfig({ home, environment, isSamePath }: McpHome) {
  const isDefaultHome = isSamePath(home, join(environment.homeDir, '.claude'))
  const envHome = environment.env.CLAUDE_CONFIG_DIR
  const isSetByVariable = envHome !== undefined && envHome !== '' && isSamePath(home, envHome)

  if (isDefaultHome && !isSetByVariable) {
    return {
      path: join(environment.homeDir, '.claude.json'),
      env: { ...environment.env, CLAUDE_CONFIG_DIR: undefined },
    }
  }

  return {
    path: join(home, '.claude.json'),
    env: { ...environment.env, CLAUDE_CONFIG_DIR: home },
  }
}

function toDefinition(server: McpServer): McpDefinition {
  if (server.kind === 'stdio') {
    return { type: 'stdio', command: server.command, args: server.args, env: server.env }
  }

  return { type: server.transport, url: server.url, headers: server.headers }
}
