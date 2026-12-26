import { HubError, toExpectedError } from '../../platform/errors'
import { ProcessError } from '../../platform/run-process'
import type { RemoteSource } from '../config/config-schema'
import type { HubContext } from '../context'
import { downloadCommit, getCacheDir, getCheckedOutCommit, replaceCopy, resolveRef } from './git'
import { type LockedSource, readSourceLock, type SourceLock, writeSourceLock } from './lock-file'
import { sourceNotRestored, sourceUnavailable } from './source-errors'

export interface RestoredSource {
  id: string
  source: RemoteSource
  dir: string
}

// A source that could not be brought to its commit in the lock.
export interface UnavailableSource {
  id: string
  dir: string
  // The version downloaded earlier is there, and its skills stay in use.
  hasCopy: boolean
  error: HubError
}

export interface RestoredSources {
  // Ready to use, also sources that only have the version downloaded earlier.
  restored: RestoredSource[]
  unavailable: UnavailableSource[]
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
// its ref first. A source that fails keeps its record in the lock and does not stop the others.
export async function restoreSources(
  context: HubContext,
  sources: RemoteSource[],
  options: RestoreOptions,
): Promise<RestoredSources> {
  const lock = await readSourceLock(context.hubDir)
  const lockedSources: SourceLock['sources'] = {}
  const result: RestoredSources = { restored: [], unavailable: [] }

  for (const source of sources) {
    const { id } = describeSource(source)
    const dir = getCacheDir(context.hubDir, id)
    const previous = lock.sources[id]

    try {
      lockedSources[id] = await restoreSource(source, previous, options, context)
      result.restored.push({ id, source, dir })
    } catch (error) {
      const failure = toSourceError(id, error)
      // Without a record in the lock the folder is a leftover of a source removed earlier.
      const hasCopy = previous !== undefined && (await hasDownloadedCopy(dir))
      result.unavailable.push({ id, dir, hasCopy, error: failure })

      if (hasCopy) {
        result.restored.push({ id, source, dir })
      }
      if (previous !== undefined) {
        lockedSources[id] = previous
      }
    }
  }

  const hasLockChanged = JSON.stringify(lockedSources) !== JSON.stringify(lock.sources)
  if (hasLockChanged && options.canDownload) {
    await writeSourceLock(context.hubDir, { version: 1, sources: lockedSources })
  }

  return result
}

// What git and the disk can cause at any time; a bug is thrown again.
export function toSourceError(id: string, error: unknown): HubError {
  // A missing git is already a clear HubError of its own.
  if (error instanceof ProcessError) {
    return sourceUnavailable(id, error.message)
  }

  return toExpectedError(error)
}

async function restoreSource(
  source: RemoteSource,
  previous: LockedSource | undefined,
  options: RestoreOptions,
  context: HubContext,
): Promise<LockedSource> {
  const { id, url } = describeSource(source)
  const dir = getCacheDir(context.hubDir, id)
  const locked = await lockSource(id, url, source, previous, options)
  if ((await getCheckedOutCommit(dir)) === locked.commit) {
    return locked
  }

  if (!options.canDownload) {
    throw sourceNotRestored(id)
  }

  context.logger.child('sources').info(`download ${id} at ${locked.commit}`)
  await replaceCopy(dir, await downloadCommit(dir, locked.url, locked.commit))

  return locked
}

async function lockSource(
  id: string,
  url: string,
  source: RemoteSource,
  previous: LockedSource | undefined,
  options: RestoreOptions,
): Promise<LockedSource> {
  const isStillValid = previous !== undefined && previous.url === url && previous.ref === source.ref
  if (isStillValid) {
    return previous
  }

  if (!options.canDownload) {
    throw sourceNotRestored(id)
  }

  return { url, ref: source.ref, commit: await resolveRef(url, source.ref) }
}

// Without git nobody can tell whether the copy is whole, so it does not count as one.
async function hasDownloadedCopy(dir: string): Promise<boolean> {
  try {
    return (await getCheckedOutCommit(dir)) !== undefined
  } catch (error) {
    if (error instanceof HubError) {
      return false
    }

    throw error
  }
}
