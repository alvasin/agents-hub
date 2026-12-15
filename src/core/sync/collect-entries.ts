import type { DesiredEntry } from '../../adapters/agent-adapter'
import { hashDirectory, hashFile } from '../../platform/hash'
import { inspectPath, type PathState } from '../../platform/links/inspect'
import type { OsAdapter } from '../../platform/os/os-adapter'
import { type JsonItemState, readJsonItem } from './json-item'
import type { ManifestEntry } from './manifest'

// What is on disk now. Files and our copies also carry a hash of their content; a JSON file
// with an item of ours carries the state of that item.
export type DiskEntry = PathState & { hash?: string; json?: JsonItemState }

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
    const match = takeMatchingEntry(unmatched, entry, isSamePath)

    const disk = await readDiskEntry(entry, match)
    inputs.push({ path: entry.path, desired: entry, recorded: match, disk })
  }

  for (const entry of unmatched) {
    const disk = await readDiskEntry(entry, entry)
    inputs.push({ path: entry.path, recorded: entry, disk })
  }

  return inputs
}

// Removes the found entry from the list, so what is left are entries no longer desired.
function takeMatchingEntry(
  entries: ManifestEntry[],
  wanted: DesiredEntry,
  isSamePath: OsAdapter['isSamePath'],
): ManifestEntry | undefined {
  const index = entries.findIndex((entry) => isSameAddress(entry, wanted, isSamePath))
  if (index === -1) {
    return undefined
  }

  const [match] = entries.splice(index, 1)

  return match
}

// One JSON file can hold several items of ours, so an item is found by its marker too: an item
// recorded under an old marker is then left over and removed, not left behind in the file.
function isSameAddress(
  recorded: ManifestEntry,
  wanted: DesiredEntry,
  isSamePath: OsAdapter['isSamePath'],
): boolean {
  if (!isSamePath(recorded.path, wanted.path)) {
    return false
  }
  if (recorded.kind === 'json-item' && wanted.kind === 'json-item') {
    return recorded.marker === wanted.marker
  }

  return true
}

async function readDiskEntry(
  wanted: DesiredEntry | ManifestEntry,
  recorded: ManifestEntry | undefined,
): Promise<DiskEntry> {
  const { path } = wanted
  const state = await inspectPath(path)

  // The file is the user's, so only our item inside it matters, not the file hash.
  if (wanted.kind === 'json-item') {
    return { ...state, json: await readJsonItem(wanted) }
  }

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
