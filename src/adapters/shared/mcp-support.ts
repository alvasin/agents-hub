import type { OsAdapter } from '../../platform/os/os-adapter'
import type { PathEnvironment } from '../../platform/paths'

// A server as the hub config describes it. Any text may hold ${NAME}: the agent reads the
// variable itself, the hub never replaces it with a value.
export type McpServer =
  | { kind: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { kind: 'remote'; transport: 'http' | 'sse'; url: string; headers: Record<string, string> }

// The same server in the agent's own format.
export type McpDefinition = Record<string, unknown>

export type McpTranslation =
  | { kind: 'supported'; definition: McpDefinition }
  // The reason completes the phrase "the server is not added: ...".
  | { kind: 'unsupported'; reason: string }

export interface McpHome {
  home: string
  environment: PathEnvironment
  isSamePath: OsAdapter['isSamePath']
}

export interface McpSupport {
  findStore(home: McpHome): McpStore
  translate(server: McpServer): McpTranslation
}

interface McpStoreFile {
  path: string
  // Top-level key that holds the servers by name.
  serversKey: string
}

// The hub edits the text of one server in the file.
export interface FileMcpStore extends McpStoreFile {
  kind: 'toml-file' | 'json-file'
  // Other places the agent reads servers from. A server there hides ours with the same name.
  overriddenBy?: { path: string; keys: string[] }[]
}

// The hub reads the file but lets the agent's own command change it.
export interface CommandMcpStore extends McpStoreFile {
  kind: 'json-with-command'
  program: string
  env: Record<string, string | undefined>
  getAddArgs(name: string, json: string): string[]
  getRemoveArgs(name: string): string[]
}

export type McpStore = FileMcpStore | CommandMcpStore
