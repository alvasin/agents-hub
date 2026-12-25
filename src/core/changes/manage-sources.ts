import { readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { hashDirectory } from '../../platform/hash'
import type { Logger } from '../../platform/log/logger'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import type { RemoteSource } from '../config/config-schema'
import { addRemoteSource, removeRemoteSource } from '../config/edit-config'
import { loadHubConfig, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { findSourceSkills } from '../skills/hub-skills'
import { checkoutCommit, getCacheDir, resolveRef } from '../sources/git'
import { readSourceLock, writeSourceLock } from '../sources/lock-file'
import { describeSource, type RestoredSource, restoreSources } from '../sources/restore-sources'
import { sourceExists, sourceUnknown } from '../sources/source-errors'
import { withSyncLock } from '../state/sync-lock'
import { hasFailedSync, type SyncAfterChange, syncAfterChange } from '../sync/sync-after-change'
import { syncHub, type TargetOutcome } from '../sync/sync-hub'

export interface SourceArguments {
  ref?: string
  path?: string
  skills?: string[]
}

export interface SkillChanges {
  added: string[]
  changed: string[]
  removed: string[]
}

export interface SourceUpdate {
  id: string
  from: string
  to: string
  changes: SkillChanges
}

const GITHUB_SHORTHAND = /^[\w.-]+\/[\w.-]+$/

// "owner/repo" means GitHub; anything else is handed to git as a URL or a path.
export function toRemoteSource(address: string, args: SourceArguments): RemoteSource {
  const options: SourceArguments = {}
  if (args.ref !== undefined) {
    options.ref = args.ref
  }
  if (args.path !== undefined) {
    options.path = args.path
  }
  if (args.skills !== undefined) {
    options.skills = args.skills
  }

  if (GITHUB_SHORTHAND.test(address)) {
    return { github: address, ...options }
  }

  return { git: address, ...options }
}

// Adds the source to the config and syncs. If the download fails, the config file gets its
// exact old text back, so a typo in the address leaves no trace.
export async function addSource(
  context: HubContext,
  source: RemoteSource,
  now: Date,
): Promise<TargetOutcome[]> {
  const config = await loadHubConfig(context)
  const { id } = describeSource(source)
  const isKnown = config.sources.remote.some((known) => describeSource(known).id === id)
  if (isKnown) {
    throw sourceExists(id)
  }

  const configPath = join(context.hubDir, SHARED_CONFIG_FILE)
  const configText = await readFile(configPath, 'utf8')
  await addRemoteSource(context, source)

  try {
    return await syncHub(context, { dryRun: false, targetIds: [], now })
  } catch (error) {
    await writeFileAtomic(configPath, configText)
    throw error
  }
}

export async function removeSource(
  context: HubContext,
  query: string,
  now: Date,
): Promise<{ id: string; sync: SyncAfterChange }> {
  const config = await loadHubConfig(context)
  const { index, id } = findSource(config.sources.remote, query)

  await removeRemoteSource(context, index)
  // Sync drops the source from the lock file and removes the links to its skills.
  const sync = await syncAfterChange(context, now)
  // An agent that was not synced still links into the downloaded copy.
  if (!hasFailedSync(sync)) {
    await rm(getCacheDir(context.hubDir, id), { recursive: true, force: true })
  }

  return { id, sync }
}

// Moves sources to the newest commit of their ref. Only this command changes the lock:
// a remote skill is instructions an agent will follow, so new versions are never picked up silently.
export async function updateSources(
  context: HubContext,
  options: { query?: string; dryRun: boolean; now: Date },
): Promise<{ updates: SourceUpdate[]; sync: SyncAfterChange }> {
  const config = await loadHubConfig(context)
  let selected = config.sources.remote
  if (options.query !== undefined) {
    selected = [findSource(config.sources.remote, options.query).source]
  }

  const updates = await withSyncLock(context, async () => {
    // Brings the cache to the lock first, so old and new skills can be compared.
    const restored = await restoreSources(context, selected, { canDownload: true })
    const lock = await readSourceLock(context.hubDir)
    const found: SourceUpdate[] = []

    for (const source of restored) {
      const locked = lock.sources[source.id]
      const update = await updateSource(source, locked?.commit, options.dryRun, context)
      if (update === undefined) {
        continue
      }

      found.push(update)
      if (locked !== undefined) {
        lock.sources[source.id] = { ...locked, commit: update.to }
      }
    }

    if (!options.dryRun && found.length > 0) {
      await writeSourceLock(context.hubDir, lock)
    }

    return found
  })

  if (options.dryRun || updates.length === 0) {
    return { updates, sync: { kind: 'synced', targets: [] } }
  }

  return { updates, sync: await syncAfterChange(context, options.now) }
}

async function updateSource(
  restored: RestoredSource,
  lockedCommit: string | undefined,
  dryRun: boolean,
  context: HubContext,
): Promise<SourceUpdate | undefined> {
  const { url } = describeSource(restored.source)
  const latest = await resolveRef(url, restored.source.ref)
  if (lockedCommit === undefined || latest === lockedCommit) {
    return undefined
  }

  // Downloaded next to the cache and swapped in only after the comparison.
  const nextDir = `${restored.dir}.next`
  await checkoutCommit(nextDir, url, latest)
  const log = context.logger.child('sources')
  const changes = await compareSkills(restored, { ...restored, dir: nextDir }, log)

  if (dryRun) {
    await rm(nextDir, { recursive: true, force: true })
  } else {
    await rm(restored.dir, { recursive: true, force: true })
    await rename(nextDir, restored.dir)
  }

  return { id: restored.id, from: lockedCommit, to: latest, changes }
}

async function compareSkills(
  before: RestoredSource,
  after: RestoredSource,
  logger: Logger,
): Promise<SkillChanges> {
  const oldHashes = await hashSkills(before, logger)
  const newHashes = await hashSkills(after, logger)
  const changes: SkillChanges = { added: [], changed: [], removed: [] }

  for (const [name, hash] of newHashes) {
    const oldHash = oldHashes.get(name)
    if (oldHash === undefined) {
      changes.added.push(name)
    } else if (oldHash !== hash) {
      changes.changed.push(name)
    }
  }
  for (const name of oldHashes.keys()) {
    if (!newHashes.has(name)) {
      changes.removed.push(name)
    }
  }

  return changes
}

async function hashSkills(restored: RestoredSource, logger: Logger): Promise<Map<string, string>> {
  const skills = await findSourceSkills(restored, logger)
  const hashes = new Map<string, string>()
  for (const skill of skills) {
    hashes.set(skill.name, await hashDirectory(skill.dir))
  }

  return hashes
}

function findSource(
  sources: RemoteSource[],
  query: string,
): { index: number; id: string; source: RemoteSource } {
  const ids = sources.map((source) => describeSource(source).id)
  const index = sources.findIndex((source, position) => {
    const { url } = describeSource(source)
    return ids[position] === query || url === query
  })

  const source = sources[index]
  const id = ids[index]
  if (source === undefined || id === undefined) {
    throw sourceUnknown(query, ids)
  }

  return { index, id, source }
}
