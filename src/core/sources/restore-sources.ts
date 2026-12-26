import { HubError, toExpectedError } from '../../platform/errors'
import { ProcessError } from '../../platform/run-process'
import type { RemoteSource } from '../config/config-schema'
import type { HubContext } from '../context'
import { downloadCommit, getCacheDir, getCheckedOutCommit, replaceCopy, resolveRef } from './git'
import { type LockedSource, readSourceLock, type SourceLock, writeSourceLock } from './lock-file'
import { sourceNotRestored, sourceUnavailable } from './source-errors'
import { readSourceFailures, type SourceChecks, saveSourceChecks } from './source-failures'

export interface RestoredSource {
  id: string
  source: RemoteSource
  dir: string
}

// A source that could not be brought to its commit in the lock, or did not answer the last time.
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
  const checks: SourceChecks = new Map()

  for (const source of sources) {
    const { id } = describeSource(source)
    const dir = getCacheDir(context.hubDir, id)
    const previous = lock.sources[id]

    try {
      const { locked, hasAnswered } = await restoreSource(source, previous, options, context)
      lockedSources[id] = locked
      if (hasAnswered) {
        checks.set(id, undefined)
      }
      result.restored.push({ id, source, dir })
    } catch (error) {
      const failure = toSourceError(id, error)
      checks.set(id, failure)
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
  if (options.canDownload) {
    await saveSourceChecks(context.hubDir, checks)
  }

  return result
}

// For commands that only show the state: adds the sources that did not answer the last time,
// and names that reason for those not downloaded.
export async function addKnownFailures(
  context: HubContext,
  { restored, unavailable }: RestoredSources,
): Promise<UnavailableSource[]> {
  const failures = await readSourceFailures(context.hubDir)
  const unavailableIds = new Set(unavailable.map((source) => source.id))
  const known = unavailable.map((source) => ({
    ...source,
    error: failures.get(source.id) ?? source.error,
  }))

  for (const { id, dir } of restored) {
    const error = failures.get(id)
    if (error !== undefined && !unavailableIds.has(id)) {
      known.push({ id, dir, hasCopy: true, error })
    }
  }

  return known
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
): Promise<{ locked: LockedSource; hasAnswered: boolean }> {
  const { id, url } = describeSource(source)
  const dir = getCacheDir(context.hubDir, id)
  const locked = await lockSource(id, url, source, previous, options)
  if ((await getCheckedOutCommit(dir)) === locked.commit) {
    // A new record for the lock takes a request to the source.
    return { locked, hasAnswered: locked !== previous }
  }

  if (!options.canDownload) {
    throw sourceNotRestored(id)
  }

  context.logger.child('sources').info(`download ${id} at ${locked.commit}`)
  await replaceCopy(dir, await downloadCommit(dir, locked.url, locked.commit))

  return { locked, hasAnswered: true }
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
