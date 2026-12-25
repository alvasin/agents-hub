import { join } from 'node:path'
import type { McpDefinition, McpServer, McpSupport, McpTranslation } from '../shared/mcp-support'

type StdioServer = Extract<McpServer, { kind: 'stdio' }>
type RemoteServer = Extract<McpServer, { kind: 'remote' }>

const WHOLE_VARIABLE = /^\$\{(\w+)\}$/
const BEARER_VARIABLE = /^Bearer \$\{(\w+)\}$/

export const codexMcp: McpSupport = {
  findStore: ({ home }) => ({
    kind: 'toml-file',
    path: join(home, 'config.toml'),
    serversKey: 'mcp_servers',
  }),
  translate: (server) => {
    if (server.kind === 'stdio') {
      return translateStdio(server)
    }

    return translateRemote(server)
  },
}

// Codex passes texts as they are and never expands ${NAME}. It can only take a variable by name,
// in fields made for that. Whatever does not fit is refused: writing the value would leak it.
function translateStdio({ command, args, env }: StdioServer): McpTranslation {
  if ([command, ...args].some(hasVariable)) {
    return unsupported('Codex does not expand variables in a command and its arguments')
  }

  const literals: Record<string, string> = {}
  const passedVariables: string[] = []
  for (const [name, value] of Object.entries(env)) {
    if (!hasVariable(value)) {
      literals[name] = value
      continue
    }
    if (WHOLE_VARIABLE.exec(value)?.[1] !== name) {
      return unsupported(`Codex can pass a variable only under its own name: ${name}`)
    }

    passedVariables.push(name)
  }

  const definition: McpDefinition = { command, args }
  if (passedVariables.length > 0) {
    definition.env_vars = passedVariables
  }
  if (Object.keys(literals).length > 0) {
    definition.env = literals
  }

  return { kind: 'supported', definition }
}

function translateRemote({ transport, url, headers }: RemoteServer): McpTranslation {
  if (transport === 'sse') {
    return unsupported('Codex does not support sse servers')
  }
  if (hasVariable(url)) {
    return unsupported('Codex does not expand variables in a url')
  }

  const definition: McpDefinition = { url }
  const literals: Record<string, string> = {}
  const variables: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (!hasVariable(value)) {
      literals[name] = value
      continue
    }

    const bearerVariable = BEARER_VARIABLE.exec(value)?.[1]
    if (name.toLowerCase() === 'authorization' && bearerVariable !== undefined) {
      definition.bearer_token_env_var = bearerVariable
      continue
    }

    const variable = WHOLE_VARIABLE.exec(value)?.[1]
    if (variable === undefined) {
      return unsupported(`Codex cannot put a variable inside the text of a header: ${name}`)
    }

    variables[name] = variable
  }

  if (Object.keys(literals).length > 0) {
    definition.http_headers = literals
  }
  if (Object.keys(variables).length > 0) {
    definition.env_http_headers = variables
  }

  return { kind: 'supported', definition }
}

function hasVariable(text: string): boolean {
  return text.includes('${')
}

function unsupported(reason: string): McpTranslation {
  return { kind: 'unsupported', reason }
}
