import type { DesiredEntry } from '../../adapters/agent-adapter'
import { hashText } from '../../platform/hash'
import type { OsAdapter } from '../../platform/os/os-adapter'
import type { PathEntry } from '../state/manifest'
import type { DiskEntry, EntryInput } from './collect-entries'
import { isSameItem } from './json-item'

// The desired entry can be put in place, or already is. "ours" means the manifest lists it.
export type PlacementKind =
  | 'missing'
  | 'ours-actual'
  | 'ours-outdated'
  | 'ours-broken'
  | 'ours-copy'
  | 'foreign-file'
  | 'adopted'

// Something the hub must not touch is in the way. The kind doubles as the skip reason.
export type ConflictKind =
  | 'user-modified'
  | 'foreign-dir'
  | 'foreign-link'
  | 'foreign-broken-link'
  | 'foreign-server'
  | 'unreadable-json'
  | 'unreadable-config'

// The hub created it, but it is no longer desired.
// An adopted original that is no longer desired is released: it stays on disk, only the record goes.
export type LeftoverKind = 'obsolete' | 'gone' | 'released'

export interface Placement {
  group: 'placement'
  kind: PlacementKind
  desired: DesiredEntry
}

export interface Conflict {
  group: 'conflict'
  kind: ConflictKind
  path: string
}

export interface Leftover {
  group: 'leftover'
  kind: LeftoverKind
  recorded: PathEntry
}

export type EntryState = Placement | Conflict | Leftover

type IsSamePath = OsAdapter['isSamePath']

export function classifyEntry(input: EntryInput, isSamePath: IsSamePath): EntryState {
  const { desired, recorded, disk } = input

  const isJsonItem = (desired ?? recorded).kind === 'json-item'
  if (isJsonItem) {
    return classifyJsonItem(input)
  }

  if (desired === undefined) {
    return classifyLeftover(recorded, disk, isSamePath)
  }

  if (disk.kind === 'missing') {
    return placement('missing', desired)
  }

  if (recorded?.kind === 'adopted') {
    return placement('adopted', desired)
  }

  if (recorded === undefined) {
    return classifyForeign(desired, disk, isSamePath)
  }

  return classifyOurs(desired, recorded, disk, isSamePath)
}

// The file belongs to the user, so ownership comes from the marker inside the item, and an
// item of ours that differs is simply rewritten.
function classifyJsonItem(input: EntryInput): EntryState {
  const state = input.disk.json
  if (state === undefined) {
    throw new Error(`JSON item state was not read for ${input.path}`)
  }

  if (state.kind === 'unreadable') {
    return conflict('unreadable-json', input.path)
  }

  if (input.desired === undefined) {
    if (state.kind === 'present') {
      return leftover('obsolete', input.recorded)
    }
    return leftover('gone', input.recorded)
  }

  const { desired, recorded } = input

  if (state.kind === 'missing-file') {
    return placement('missing', desired)
  }

  const isActual =
    state.kind === 'present' && desired.kind === 'json-item' && isSameItem(state.item, desired.item)
  if (isActual) {
    return placement('ours-actual', desired)
  }

  // The first write into an existing file gets a backup, like any foreign file.
  if (recorded === undefined) {
    return placement('foreign-file', desired)
  }

  return placement('ours-outdated', desired)
}

function classifyForeign(
  desired: DesiredEntry,
  disk: DiskEntry,
  isSamePath: IsSamePath,
): EntryState {
  if (disk.kind === 'file') {
    return placement('foreign-file', desired)
  }

  if (disk.kind !== 'link') {
    return conflict('foreign-dir', desired.path)
  }

  if (disk.isBroken) {
    return conflict('foreign-broken-link', desired.path)
  }

  // Someone already linked it where we want it, so the hub can simply take it over.
  const isAlreadyCorrect = desired.kind === 'link' && isSamePath(disk.target, desired.target)
  if (isAlreadyCorrect) {
    return placement('ours-actual', desired)
  }

  return conflict('foreign-link', desired.path)
}

function classifyOurs(
  desired: DesiredEntry,
  recorded: PathEntry,
  disk: DiskEntry,
  isSamePath: IsSamePath,
): EntryState {
  if (!isUntouched(recorded, disk, isSamePath)) {
    return conflict('user-modified', desired.path)
  }

  if (recorded.kind === 'copy') {
    return placement('ours-copy', desired)
  }

  const isBrokenLink = disk.kind === 'link' && disk.isBroken
  if (isBrokenLink) {
    return placement('ours-broken', desired)
  }

  if (matchesDesired(desired, disk, isSamePath)) {
    return placement('ours-actual', desired)
  }

  return placement('ours-outdated', desired)
}

function classifyLeftover(
  recorded: PathEntry,
  disk: DiskEntry,
  isSamePath: IsSamePath,
): EntryState {
  if (recorded.kind === 'adopted') {
    return leftover('released', recorded)
  }

  if (disk.kind === 'missing') {
    return leftover('gone', recorded)
  }

  if (!isUntouched(recorded, disk, isSamePath)) {
    return conflict('user-modified', recorded.path)
  }

  return leftover('obsolete', recorded)
}

// True when the disk still holds exactly what the hub wrote.
function isUntouched(recorded: PathEntry, disk: DiskEntry, isSamePath: IsSamePath): boolean {
  switch (recorded.kind) {
    case 'file':
      return disk.kind === 'file' && disk.hash === recorded.hash
    case 'link':
      return disk.kind === 'link' && isSamePath(disk.target, recorded.target)
    case 'copy':
      return disk.kind === 'directory' && disk.hash === recorded.hash
    // The hub did not write an adopted original, so there is nothing to compare it with.
    case 'adopted':
      return false
    // Classified separately by the marker, never by the file.
    case 'json-item':
      return false
  }
}

function matchesDesired(desired: DesiredEntry, disk: DiskEntry, isSamePath: IsSamePath): boolean {
  switch (desired.kind) {
    case 'file':
      return disk.kind === 'file' && disk.hash === hashText(desired.content)
    case 'link':
      return disk.kind === 'link' && isSamePath(disk.target, desired.target)
    case 'json-item':
      return false
  }
}

function placement(kind: PlacementKind, desired: DesiredEntry): Placement {
  return { group: 'placement', kind, desired }
}

function conflict(kind: ConflictKind, path: string): Conflict {
  return { group: 'conflict', kind, path }
}

function leftover(kind: LeftoverKind, recorded: PathEntry): Leftover {
  return { group: 'leftover', kind, recorded }
}
