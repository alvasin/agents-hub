import { ProcessError } from '../../platform/run-process'
import type { RemoteSource } from '../config/config-schema'
import type { HubContext } from '../context'
import { checkoutCommit, getCacheDir, getCheckedOutCommit, resolveRef } from './git'
import { type LockedSource, readSourceLock, type SourceLock, writeSourceLock } from './lock-file'
import { sourceNotRestored, sourceUnavailable } from './source-errors'

export interface RestoredSource {
  id: string
  source: RemoteSource
  dir: string
}

export interface RestoreOptions {
  // Off for dry runs, status, doctor and hooks: they must work offline and change nothing.
  canDownload: boolean
}

export function describeSource(source: RemoteSource): { id: string; url: string } {
  if ('github' in source) {
    return { id: source.github, url: `https://github.com/${source.github}.git` }
  }

  // "https://gitlab.com/team/skills.git" and "git@gitlab.com:team/skills" -> "gitlab.com/team/skills"
  const id = source.git
    .replace(/^[a-z+]+:\/\//, '')
    .replace(/^[^@/]+@/, '')
    .replace(':', '/')
    .replace(/\.git$/, '')

  return { id, url: source.git }
}

// Brings every source to the commit in the lock. A source missing from the lock is locked at
// its ref first. All or nothing: one failed source stops the run before anything is applied,
// otherwise sync would remove the links to its skills from every agent.
export async function restoreSources(
  context: HubContext,
  sources: RemoteSource[],
  options: RestoreOptions,
): Promise<RestoredSource[]> {
  const lock = await readSourceLock(context.hubDir)
  const lockedSources: SourceLock['sources'] = {}
  const restored: RestoredSource[] = []

  for (const source of sources) {
    const { id, url } = describeSource(source)
    const locked = await lockSource(id, url, source, lock.sources[id], options)
    lockedSources[id] = locked

    const dir = getCacheDir(context.hubDir, id)
    await checkoutIfNeeded(id, dir, locked, options, context)
    restored.push({ id, source, dir })
  }

  const hasLockChanged = JSON.stringify(lockedSources) !== JSON.stringify(lock.sources)
  if (hasLockChanged && options.canDownload) {
    await writeSourceLock(context.hubDir, { version: 1, sources: lockedSources })
  }

  return restored
}

async function lockSource(
  id: string,
  url: string,
  source: RemoteSource,
  locked: LockedSource | undefined,
  options: RestoreOptions,
): Promise<LockedSource> {
  const isStillValid = locked !== undefined && locked.url === url && locked.ref === source.ref
  if (isStillValid) {
    return locked
  }

  if (!options.canDownload) {
    throw sourceNotRestored(id)
  }

  const commit = await resolveRef(url, source.ref).catch((error: unknown) => {
    throw toUnavailable(id, error)
  })

  return { url, ref: source.ref, commit }
}

async function checkoutIfNeeded(
  id: string,
  dir: string,
  locked: LockedSource,
  options: RestoreOptions,
  context: HubContext,
): Promise<void> {
  if ((await getCheckedOutCommit(dir)) === locked.commit) {
    return
  }

  if (!options.canDownload) {
    throw sourceNotRestored(id)
  }

  context.logger.child('sources').info(`download ${id} at ${locked.commit}`)
  await checkoutCommit(dir, locked.url, locked.commit).catch((error: unknown) => {
    throw toUnavailable(id, error)
  })
}

function toUnavailable(id: string, error: unknown): unknown {
  // A missing git is already a clear HubError of its own.
  if (error instanceof ProcessError) {
    return sourceUnavailable(id, error.message)
  }

  return error
}
