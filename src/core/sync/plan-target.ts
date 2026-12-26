import type { DesiredEntry } from '../../adapters/agent-adapter'
import type { OsAdapter } from '../../platform/os/os-adapter'
import { isInsideDir } from '../../platform/paths'
import type { HubContext } from '../context'
import { checkInsideHome } from '../state/home-guard'
import type {
  Manifest,
  ManifestEntry,
  ManifestTarget,
  McpServerRecord,
  PathEntry,
} from '../state/manifest'
import { collectEntries, type EntryInput } from './collect-entries'
import { classifyEntry } from './entry-state'
import { type Operation, toOperation } from './operation'
import { type McpTarget, planMcpServers } from './plan-mcp'

export interface TargetPlan {
  targetId: string
  home: string
  operations: Operation[]
  // Entries from a previous home. They are left alone: the user moved the agent on purpose.
  leftBehind?: ManifestTarget
}

export interface PlanOptions {
  mcp?: McpTarget
  // Folders of sources that have no downloaded copy now.
  missingSourceDirs?: string[]
}

export async function planTarget(
  targetId: string,
  home: string,
  desired: DesiredEntry[],
  manifest: Manifest,
  context: HubContext,
  { mcp, missingSourceDirs = [] }: PlanOptions = {},
): Promise<TargetPlan> {
  const log = context.logger.child('sync')
  const { isSamePath } = context.os

  checkInsideHome(targetId, home, desired)

  const previous = manifest.targets[targetId]
  const hasHomeChanged = previous !== undefined && !isSamePath(previous.home, home)
  if (hasHomeChanged) {
    log.warn(
      `target "${targetId}" moved from ${previous.home} to ${home}, old entries are left as is`,
    )
  }

  let recorded: ManifestEntry[] = []
  if (previous !== undefined && !hasHomeChanged) {
    recorded = previous.entries
  }

  const recordedServers = recorded.filter(isMcpServer)
  const recordedPaths = recorded.filter(isPathEntry)

  // A manifest edited by hand must not make the hub remove something outside the home.
  checkInsideHome(targetId, home, recordedPaths)

  const inputs = await collectEntries(desired, recordedPaths, isSamePath)
  const operations: Operation[] = []
  for (const input of inputs) {
    // Not planned at all: the entry stays on disk and in the manifest until the source is back.
    if (isFromMissingSource(input, missingSourceDirs, isSamePath)) {
      log.debug(`${input.path}: its source is not available, left as is`)
      continue
    }

    const state = classifyEntry(input, isSamePath)
    log.debug(`${input.path}: ${state.group} ${state.kind}`)
    operations.push(toOperation(state))
  }

  // The adapter names the file with servers, so the manifest cannot point the hub elsewhere.
  if (mcp !== undefined) {
    operations.push(...(await planMcpServers(mcp, recordedServers, isSamePath)))
  }

  const plan: TargetPlan = { targetId, home, operations }
  if (hasHomeChanged) {
    plan.leftBehind = previous
  }

  return plan
}

function isFromMissingSource(
  { desired, recorded }: EntryInput,
  missingSourceDirs: string[],
  isSamePath: OsAdapter['isSamePath'],
): boolean {
  const isWanted = desired !== undefined
  if (isWanted || (recorded.kind !== 'link' && recorded.kind !== 'copy')) {
    return false
  }

  const { target } = recorded

  return missingSourceDirs.some((dir) => isSamePath(dir, target) || isInsideDir(dir, target))
}

function isMcpServer(entry: ManifestEntry): entry is McpServerRecord {
  return entry.kind === 'mcp-server'
}

function isPathEntry(entry: ManifestEntry): entry is PathEntry {
  return entry.kind !== 'mcp-server'
}
