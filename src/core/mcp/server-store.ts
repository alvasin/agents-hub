import { readFile, realpath, stat } from 'node:fs/promises'
import type {
  CommandMcpStore,
  FileMcpStore,
  McpDefinition,
  McpStore,
} from '../../adapters/shared/mcp-support'
import { ignoreMissing } from '../../platform/ignore-missing'
import { ProcessError, runProcess } from '../../platform/run-process'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { hashDefinition } from './definition-hash'
import { isTable, parseConfig, setServer } from './set-server'

export type RunProgram = typeof runProcess

export type McpServersState =
  { kind: 'readable'; servers: Map<string, unknown> } | { kind: 'unreadable' }

export async function readServers(store: McpStore): Promise<McpServersState> {
  try {
    const own = await readTable(store.path, [store.serversKey], store.kind)
    const servers = new Map(Object.entries(own))

    const overriddenBy = store.kind === 'json-with-command' ? [] : (store.overriddenBy ?? [])
    for (const { path, keys } of overriddenBy) {
      const others = await readTable(path, keys, store.kind)
      for (const [name, definition] of Object.entries(others)) {
        // Wrapped, so it never equals a definition of the hub and counts as the user's.
        servers.set(name, { overriddenBy: definition })
      }
    }

    return { kind: 'readable', servers }
  } catch {
    return { kind: 'unreadable' }
  }
}

async function readTable(
  path: string,
  keys: string[],
  kind: McpStore['kind'],
): Promise<Record<string, unknown>> {
  const text = await readFile(path, 'utf8').catch(ignoreMissing)
  if (text === undefined) {
    return {}
  }

  let table: unknown = kind === 'json-with-command' ? JSON.parse(text) : parseConfig(kind, text)
  for (const key of keys) {
    if (!isTable(table)) {
      break
    }
    table = table[key] ?? {}
  }
  if (!isTable(table)) {
    throw new Error(`${path} has something else in place of servers`)
  }

  return table
}

export async function writeServer(
  store: McpStore,
  name: string,
  definition: McpDefinition,
  isReplacement: boolean,
  runProgram: RunProgram = runProcess,
): Promise<void> {
  if (store.kind !== 'json-with-command') {
    await editFile(store, name, definition)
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
  if (store.kind !== 'json-with-command') {
    await editFile(store, name, undefined)
    return
  }

  await runStoreCommand(store, store.getRemoveArgs(name), runProgram)
}

async function editFile(
  store: FileMcpStore,
  name: string,
  definition: McpDefinition | undefined,
): Promise<void> {
  // The file may be a link into a dotfiles folder: the link stays, its target changes.
  const realPath = (await realpath(store.path).catch(ignoreMissing)) ?? store.path
  const text = (await readFile(realPath, 'utf8').catch(ignoreMissing)) ?? ''
  const stats = await stat(realPath).catch(ignoreMissing)

  const edited = setServer(text, store, name, definition)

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
