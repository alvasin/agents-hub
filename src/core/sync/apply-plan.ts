import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { DesiredEntry } from '../../adapters/agent-adapter'
import { hashDirectory, hashText } from '../../platform/hash'
import { inspectPath } from '../../platform/links/inspect'
import {
  type CreateLink,
  linkDirectory,
  removeCopy,
  removeLink,
} from '../../platform/links/link-directory'
import type { Logger } from '../../platform/log/logger'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import type { HubContext } from '../context'
import { type RunProgram, removeServer, writeServer } from '../mcp/server-store'
import { BACKUPS_DIR, backupEntry, getBackupRunName } from '../state/backup'
import {
  type Manifest,
  type ManifestEntry,
  type McpServerRecord,
  writeManifest,
} from '../state/manifest'
import { dropEntry, putEntry, setTargetHome } from '../state/manifest-updates'
import type { ConflictKind } from './entry-state'
import { removeJsonItem, writeJsonItem } from './json-item'
import type { CleanupOperation, Operation, PlacementOperation } from './operation'
import type { McpTarget } from './plan-mcp'
import type { TargetPlan } from './plan-target'

export interface ApplyResult {
  done: Array<PlacementOperation | CleanupOperation>
  copies: Array<{ path: string; reason: string }>
  // The server is set when the entry is an MCP server inside the file.
  skipped: Array<{ path: string; server?: string; reason: ConflictKind }>
  failures: Array<{ path: string; server?: string; error: string }>
}

export interface ApplyOptions {
  now: Date
  // Replaces the system call in tests that need a link to fail.
  createLink?: CreateLink
  // Replaces the start of an agent's command in tests.
  runProgram?: RunProgram
  // Present when the plan may change MCP servers.
  mcp?: McpTarget
}

// Everything one target's apply step works with, so helpers do not take long parameter lists.
interface ApplySession {
  plan: TargetPlan
  context: HubContext
  options: ApplyOptions
  log: Logger
  manifest: Manifest
  result: ApplyResult
}

// Runs operations one by one and saves the manifest after each, so an interrupted sync
// resumes where it stopped. A failed operation does not stop the others.
export async function applyPlan(
  plan: TargetPlan,
  manifest: Manifest,
  context: HubContext,
  options: ApplyOptions,
): Promise<{ manifest: Manifest; result: ApplyResult }> {
  const session: ApplySession = {
    plan,
    context,
    options,
    log: context.logger.child('sync'),
    manifest: setTargetHome(manifest, plan.targetId, plan.home, context.os.isSamePath),
    result: { done: [], copies: [], skipped: [], failures: [] },
  }

  await writeManifest(context.hubDir, session.manifest)

  for (const operation of plan.operations) {
    await applyOperation(session, operation)
  }

  await writeManifest(context.hubDir, session.manifest)

  return { manifest: session.manifest, result: session.result }
}

async function applyOperation(session: ApplySession, operation: Operation): Promise<void> {
  if (operation.op === 'skip') {
    const { path, server, reason } = operation
    session.result.skipped.push({ path, server, reason })
    return
  }

  // Keeping changes nothing on disk: the entry is only recorded (this also adopts a foreign
  // link that was already correct) and saved with the final manifest write.
  if (operation.op === 'keep') {
    recordEntry(session, describeKeptEntry(operation.entry))
    return
  }

  const { path } = operation.entry
  const server = operation.entry.kind === 'mcp-server' ? operation.entry.name : undefined

  try {
    switch (operation.op) {
      case 'create':
      case 'update':
        await applyPlacement(session, operation)
        break
      case 'remove':
      case 'forget':
        await applyCleanup(session, operation)
        break
    }
  } catch (error) {
    const message = describeError(error)
    session.log.error(`${operation.op} ${path} failed: ${message}`)
    session.result.failures.push({ path, server, error: message })
    return
  }

  session.result.done.push(operation)
  await writeManifest(session.context.hubDir, session.manifest)
}

async function applyPlacement(session: ApplySession, operation: PlacementOperation): Promise<void> {
  const { entry } = operation

  if (entry.kind === 'mcp-server') {
    await placeServer(session, entry, operation.op === 'update')
    recordEntry(session, entry)
    session.log.info(`${operation.op} MCP server ${entry.name} in ${entry.path}`)
    return
  }

  // The JSON file is the user's: it is edited in place, never cleared.
  const isJsonItem = entry.kind === 'json-item'
  if (isJsonItem && operation.backup) {
    await backupBeforeReplace(session, entry.path)
  }

  if (operation.op === 'update' && !isJsonItem) {
    await clearPath(session, entry.path, operation.backup)
  }

  const placed = await placeEntry(session, entry)
  recordEntry(session, placed)
  session.log.info(`${operation.op} ${entry.path}`)
}

async function applyCleanup(session: ApplySession, operation: CleanupOperation): Promise<void> {
  const { entry } = operation

  if (operation.op === 'remove') {
    await removeEntry(session, entry)
    session.log.info(`remove ${entry.path}`)
  }

  const { targetId } = session.plan
  session.manifest = dropEntry(session.manifest, targetId, entry, session.context.os.isSamePath)
}

// Removes what stands at the path before an update. Foreign files and adopted originals get a backup.
async function clearPath(
  session: ApplySession,
  path: string,
  shouldBackup: boolean,
): Promise<void> {
  const state = await inspectPath(path)

  switch (state.kind) {
    case 'missing':
      return
    case 'file':
      if (shouldBackup) {
        await backupBeforeReplace(session, path)
      }
      await unlink(path)
      return
    case 'link':
      await removeLink(path, session.log)
      return
    case 'directory':
      if (shouldBackup) {
        await backupBeforeReplace(session, path)
      }
      await removeCopy(path, session.log)
      return
  }
}

async function backupBeforeReplace(session: ApplySession, path: string): Promise<void> {
  const backupPath = await backupEntry(path, session.plan.home, getTargetBackupDir(session))
  session.log.info(`backup ${path} -> ${backupPath}`)
}

async function placeEntry(session: ApplySession, entry: DesiredEntry): Promise<ManifestEntry> {
  if (entry.kind === 'file') {
    await writeFileAtomic(entry.path, entry.content)
    return { kind: 'file', path: entry.path, hash: hashText(entry.content) }
  }

  if (entry.kind === 'json-item') {
    await writeJsonItem(entry, entry.item)
    return describeKeptEntry(entry)
  }

  const linked = await linkDirectory(entry.target, entry.path, {
    linkType: session.context.os.linkType,
    logger: session.log,
    createLink: session.options.createLink,
  })

  if (linked.method === 'link') {
    return { kind: 'link', path: entry.path, target: entry.target }
  }

  session.result.copies.push({ path: entry.path, reason: linked.reason })
  const hash = await hashDirectory(entry.path)

  return { kind: 'copy', path: entry.path, target: entry.target, hash }
}

async function placeServer(
  session: ApplySession,
  { name }: McpServerRecord,
  isReplacement: boolean,
): Promise<void> {
  const { store, definitions } = getMcpTarget(session)
  const definition = definitions.get(name)
  if (definition === undefined) {
    throw new Error(`MCP server "${name}" is planned but not described`)
  }

  await writeServer(store, name, definition, isReplacement, session.options.runProgram)
}

function getMcpTarget({ options, plan }: ApplySession): McpTarget {
  if (options.mcp === undefined) {
    throw new Error(`The plan of "${plan.targetId}" has MCP servers but no place for them`)
  }

  return options.mcp
}

async function removeEntry(session: ApplySession, entry: ManifestEntry): Promise<void> {
  switch (entry.kind) {
    case 'file':
      await unlink(entry.path)
      return
    case 'link':
      await removeLink(entry.path, session.log)
      return
    case 'copy':
      await removeCopy(entry.path, session.log)
      return
    // The original belongs to the user: a released one stays on disk.
    case 'adopted':
      return
    case 'json-item':
      await removeJsonItem(entry)
      return
    case 'mcp-server':
      await removeServer(getMcpTarget(session).store, entry.name, session.options.runProgram)
      return
  }
}

function describeKeptEntry(entry: DesiredEntry | McpServerRecord): ManifestEntry {
  switch (entry.kind) {
    case 'mcp-server':
      return entry
    case 'file':
      return { kind: 'file', path: entry.path, hash: hashText(entry.content) }
    case 'link':
      return { kind: 'link', path: entry.path, target: entry.target }
    case 'json-item':
      return {
        kind: 'json-item',
        path: entry.path,
        listPath: entry.listPath,
        marker: entry.marker,
      }
  }
}

function recordEntry(session: ApplySession, entry: ManifestEntry): void {
  const { targetId } = session.plan
  session.manifest = putEntry(session.manifest, targetId, entry, session.context.os.isSamePath)
}

function getTargetBackupDir(session: ApplySession): string {
  const runName = getBackupRunName(session.options.now)

  return join(session.context.hubDir, BACKUPS_DIR, runName, session.plan.targetId)
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }

  return String(error)
}
