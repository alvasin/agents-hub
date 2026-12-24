import type { OsAdapter } from '../../platform/os/os-adapter'
import type { Manifest, ManifestEntry, ManifestTarget } from './manifest'

type IsSamePath = OsAdapter['isSamePath']

// Pure updates: each returns a new manifest and leaves the given one untouched.

// When the home changed, the old entries move to "previous" instead of being lost.
export function setTargetHome(
  manifest: Manifest,
  targetId: string,
  home: string,
  isSamePath: IsSamePath,
): Manifest {
  const current = manifest.targets[targetId]
  if (current === undefined) {
    return withTarget(manifest, targetId, { home, entries: [] })
  }

  if (isSamePath(current.home, home)) {
    return manifest
  }

  const previous = [...(current.previous ?? [])]
  if (current.entries.length > 0) {
    previous.push({ home: current.home, entries: current.entries })
  }

  return withTarget(manifest, targetId, { home, entries: [], previous })
}

export function putEntry(
  manifest: Manifest,
  targetId: string,
  entry: ManifestEntry,
  isSamePath: IsSamePath,
): Manifest {
  const target = getTarget(manifest, targetId)
  const otherEntries = target.entries.filter((existing) => !isSamePath(existing.path, entry.path))

  return withTarget(manifest, targetId, { ...target, entries: [...otherEntries, entry] })
}

export function dropEntry(
  manifest: Manifest,
  targetId: string,
  path: string,
  isSamePath: IsSamePath,
): Manifest {
  const target = getTarget(manifest, targetId)
  const entries = target.entries.filter((existing) => !isSamePath(existing.path, path))

  return withTarget(manifest, targetId, { ...target, entries })
}

export function leaveToAgent(
  manifest: Manifest,
  targetId: string,
  path: string,
  isSamePath: IsSamePath,
): Manifest {
  const target = getTarget(manifest, targetId)
  const others = (target.leftToAgent ?? []).filter((existing) => !isSamePath(existing, path))

  return withTarget(manifest, targetId, { ...target, leftToAgent: [...others, path] })
}

export function isLeftToAgent(
  manifest: Manifest,
  targetId: string,
  path: string,
  isSamePath: IsSamePath,
): boolean {
  const paths = manifest.targets[targetId]?.leftToAgent ?? []

  return paths.some((existing) => isSamePath(existing, path))
}

// Tells whether the hub already manages a path of this target in its current home.
export function isRecorded(
  manifest: Manifest,
  targetId: string,
  home: string,
  path: string,
  isSamePath: IsSamePath,
): boolean {
  const target = manifest.targets[targetId]
  const isCurrentHome = target !== undefined && isSamePath(target.home, home)
  if (!isCurrentHome) {
    return false
  }

  return target.entries.some((entry) => isSamePath(entry.path, path))
}

function getTarget(manifest: Manifest, targetId: string): ManifestTarget {
  const target = manifest.targets[targetId]
  if (target === undefined) {
    throw new Error(`Target "${targetId}" is not in the manifest; call setTargetHome first`)
  }

  return target
}

function withTarget(manifest: Manifest, targetId: string, target: ManifestTarget): Manifest {
  return { ...manifest, targets: { ...manifest.targets, [targetId]: target } }
}
