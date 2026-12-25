import { readFile, realpath, stat } from 'node:fs/promises'
import type { CommandMcpStore, McpDefinition, McpStore } from '../../adapters/mcp-support'
import { ignoreMissing } from '../../platform/ignore-missing'
import { ProcessError, runProcess } from '../../platform/run-process'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { hashDefinition } from './definition-hash'
import { parseToml, setTomlServer } from './edit-toml'

export type RunProgram = typeof runProcess

export type McpServersState =
  { kind: 'readable'; servers: Map<string, unknown> } | { kind: 'unreadable' }

export async function readServers(store: McpStore): Promise<McpServersState> {
  const text = await readFile(store.path, 'utf8').catch(ignoreMissing)
  if (text === undefined) {
    return { kind: 'readable', servers: new Map() }
  }

  try {
    const document: unknown = store.kind === 'toml-file' ? parseToml(text) : JSON.parse(text)
    if (!isObject(document)) {
      return { kind: 'unreadable' }
    }

    const servers = document[store.serversKey] ?? {}
    if (isObject(servers)) {
      return { kind: 'readable', servers: new Map(Object.entries(servers)) }
    }
  } catch {
    // Reported as unreadable below.
  }

  return { kind: 'unreadable' }
}

export async function writeServer(
  store: McpStore,
  name: string,
  definition: McpDefinition,
  isReplacement: boolean,
  runProgram: RunProgram = runProcess,
): Promise<void> {
  if (store.kind === 'toml-file') {
    await editTomlFile(store.path, store.serversKey, name, definition)
    return
  }

  // The agent's command refuses to add a name it already has.
  if (isReplacement) {
    await runStoreCommand(store, store.getRemoveArgs(name), runProgram)
  }

  const json = JSON.stringify(definition)
  await runStoreCommand(store, store.getAddArgs(name, json), runProgram, json)
  await checkSaved(store, name, definition)
}

export async function removeServer(
  store: McpStore,
  name: string,
  runProgram: RunProgram = runProcess,
): Promise<void> {
  if (store.kind === 'toml-file') {
    await editTomlFile(store.path, store.serversKey, name, undefined)
    return
  }

  await runStoreCommand(store, store.getRemoveArgs(name), runProgram)
}

async function editTomlFile(
  path: string,
  serversKey: string,
  name: string,
  definition: McpDefinition | undefined,
): Promise<void> {
  // The file may be a link into a dotfiles folder: the link stays, its target changes.
  const realPath = (await realpath(path).catch(ignoreMissing)) ?? path
  const text = (await readFile(realPath, 'utf8').catch(ignoreMissing)) ?? ''
  const stats = await stat(realPath).catch(ignoreMissing)

  const edited = setTomlServer(text, serversKey, name, definition)

  // The file may hold tokens, so a private one must not become readable to others.
  const mode = stats === undefined ? 0o600 : stats.mode & 0o777
  await writeFileAtomic(realPath, edited, mode)
}

async function runStoreCommand(
  store: CommandMcpStore,
  args: string[],
  runProgram: RunProgram,
  secret?: string,
): Promise<void> {
  try {
    await runProgram(store.program, args, undefined, store.env)
  } catch (error) {
    if (error instanceof ProcessError) {
      throw new Error(describeFailure(store.program, error, secret))
    }

    throw error
  }
}

function describeFailure(program: string, error: ProcessError, secret?: string): string {
  if (error.failure.isNotFound) {
    return `"${program}" is not found in PATH, it is needed to change MCP servers`
  }

  // Node puts the whole command into the message, and the definition may hold a token.
  const { message } = error.failure
  if (secret === undefined) {
    return message
  }

  return message.replaceAll(secret, '<server>')
}

// A server saved in another form would look changed by the user on the next sync.
async function checkSaved(
  store: CommandMcpStore,
  name: string,
  definition: McpDefinition,
): Promise<void> {
  const state = await readServers(store)
  const saved = state.kind === 'readable' ? state.servers.get(name) : undefined

  const isSame = saved !== undefined && hashDefinition(saved) === hashDefinition(definition)
  if (!isSame) {
    throw new Error(`"${store.program}" did not save the server as described, see ${store.path}`)
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
