import type { McpDefinition, McpStore } from '../../adapters/shared/mcp-support'
import type { OsAdapter } from '../../platform/os/os-adapter'
import { hashDefinition } from '../mcp/definition-hash'
import { type McpServersState, readServers } from '../mcp/server-store'
import type { McpServerRecord } from '../state/manifest'
import type { Operation } from './operation'

// Kept apart from the plan: the plan is printed by --json, and a definition may hold a token.
export interface McpTarget {
  store: McpStore
  definitions: Map<string, McpDefinition>
}

// Servers live inside a file of the agent, so each is compared by its own hash, not by the file.
export async function planMcpServers(
  { store, definitions }: McpTarget,
  recorded: McpServerRecord[],
  isSamePath: OsAdapter['isSamePath'],
): Promise<Operation[]> {
  if (definitions.size === 0 && recorded.length === 0) {
    return []
  }

  const state = await readServers(store)
  const operations: Operation[] = []

  for (const [name, definition] of definitions) {
    const record = recorded.find(
      (entry) => entry.name === name && isSamePath(entry.path, store.path),
    )
    const wanted: McpServerRecord = {
      kind: 'mcp-server',
      path: store.path,
      name,
      hash: hashDefinition(definition),
    }
    operations.push(planWanted(wanted, record, state))
  }

  for (const record of recorded) {
    const isInStore = isSamePath(record.path, store.path)
    if (!isInStore) {
      // The agent now keeps servers in another file; the old one is left alone, like an old home.
      operations.push({ op: 'forget', entry: record })
      continue
    }
    if (!definitions.has(record.name)) {
      operations.push(planLeftover(record, state))
    }
  }

  return operations
}

function planWanted(
  wanted: McpServerRecord,
  record: McpServerRecord | undefined,
  state: McpServersState,
): Operation {
  const { path, name } = wanted
  if (state.kind === 'unreadable') {
    return { op: 'skip', path, server: name, reason: 'unreadable-config' }
  }

  const found = state.servers.get(name)
  if (found === undefined) {
    return { op: 'create', entry: wanted, backup: false }
  }

  const foundHash = hashDefinition(found)
  const entry = markAdopted(wanted, record)
  if (foundHash === wanted.hash) {
    return { op: 'keep', entry, backup: false }
  }
  if (record === undefined) {
    return { op: 'skip', path, server: name, reason: 'foreign-server' }
  }
  if (foundHash !== record.hash) {
    return { op: 'skip', path, server: name, reason: 'user-modified' }
  }

  return { op: 'update', entry, backup: false }
}

// The agent had the server before the hub did, so it outlives the hub's description of it.
function markAdopted(
  wanted: McpServerRecord,
  record: McpServerRecord | undefined,
): McpServerRecord {
  const isAdopted = record === undefined || record.isAdopted === true
  if (!isAdopted) {
    return wanted
  }

  return { ...wanted, isAdopted: true }
}

function planLeftover(record: McpServerRecord, state: McpServersState): Operation {
  const { path, name } = record
  if (record.isAdopted === true) {
    return { op: 'forget', entry: record }
  }
  if (state.kind === 'unreadable') {
    return { op: 'skip', path, server: name, reason: 'unreadable-config' }
  }

  const found = state.servers.get(name)
  if (found === undefined) {
    return { op: 'forget', entry: record }
  }
  if (hashDefinition(found) !== record.hash) {
    return { op: 'skip', path, server: name, reason: 'user-modified' }
  }

  return { op: 'remove', entry: record }
}
