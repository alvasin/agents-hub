import type { DesiredEntry } from '../../adapters/agent-adapter'
import { hashDirectory, hashFile } from '../../platform/hash'
import { inspectPath, type PathState } from '../../platform/links/inspect'
import type { OsAdapter } from '../../platform/os/os-adapter'
import type { ManifestEntry } from './manifest'

// What is on disk now. Files and our copies also carry a hash of their content.
export type DiskEntry = PathState & { hash?: string }

// A path the hub wants to fill. It may already be ours (recorded) or not.
export interface WantedInput {
  path: string
  desired: DesiredEntry
  recorded?: ManifestEntry
  disk: DiskEntry
}

// A path the hub filled earlier and no longer wants.
export interface LeftoverInput {
  path: string
  desired?: undefined
  recorded: ManifestEntry
  disk: DiskEntry
}

export type EntryInput = WantedInput | LeftoverInput

// The only place where planning reads the disk.
export async function collectEntries(
  desired: DesiredEntry[],
  recorded: ManifestEntry[],
  isSamePath: OsAdapter['isSamePath'],
): Promise<EntryInput[]> {
  const inputs: EntryInput[] = []
  const unmatched = [...recorded]

  for (const entry of desired) {
    const match = takeMatchingEntry(unmatched, entry.path, isSamePath)

    const disk = await readDiskEntry(entry.path, match)
    inputs.push({ path: entry.path, desired: entry, recorded: match, disk })
  }

  for (const entry of unmatched) {
    const disk = await readDiskEntry(entry.path, entry)
    inputs.push({ path: entry.path, recorded: entry, disk })
  }

  return inputs
}

// Removes the found entry from the list, so what is left are entries no longer desired.
function takeMatchingEntry(
  entries: ManifestEntry[],
  path: string,
  isSamePath: OsAdapter['isSamePath'],
): ManifestEntry | undefined {
  const index = entries.findIndex((entry) => isSamePath(entry.path, path))
  if (index === -1) {
    return undefined
  }

  const [match] = entries.splice(index, 1)

  return match
}

async function readDiskEntry(
  path: string,
  recorded: ManifestEntry | undefined,
): Promise<DiskEntry> {
  const state = await inspectPath(path)

  if (state.kind === 'file') {
    return { ...state, hash: await hashFile(path) }
  }

  // Hashing a folder is expensive, so only our copies get a hash.
  const isOurCopy = state.kind === 'directory' && recorded?.kind === 'copy'
  if (isOurCopy) {
    return { ...state, hash: await hashDirectory(path) }
  }

  return state
}
