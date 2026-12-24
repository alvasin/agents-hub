import type { DesiredEntry } from '../../adapters/agent-adapter'
import { hashDirectory } from '../../platform/hash'
import { inspectPath } from '../../platform/links/inspect'
import type { HubContext } from '../context'
import type { Manifest } from './manifest'
import { isRecorded, putEntry, setTargetHome } from './manifest-updates'
import { isStoredInHub } from './target-home'

export interface AdoptInput {
  targetId: string
  home: string
  desired: DesiredEntry[]
  // Where to read hub folders a dry run has not copied yet: destination -> source.
  pendingDirs: Map<string, string>
}

// An agent's folder with the same content as the hub's can give way to a link. It is recorded
// as adopted, so that applying the plan backs it up first. Returns a new manifest.
export async function adoptSameFolders(
  input: AdoptInput,
  manifest: Manifest,
  context: HubContext,
): Promise<Manifest> {
  const { targetId, home, desired, pendingDirs } = input
  const { isSamePath } = context.os
  let updated = manifest

  for (const entry of desired) {
    if (entry.kind !== 'link' || isRecorded(manifest, targetId, home, entry.path, isSamePath)) {
      continue
    }

    const isFolder = (await inspectPath(entry.path)).kind === 'directory'
    if (!isFolder || (await isStoredInHub(entry.path, context))) {
      continue
    }

    const hubDir = pendingDirs.get(entry.target) ?? entry.target
    if (await hasSameContent(entry.path, hubDir, context)) {
      updated = setTargetHome(updated, targetId, home, isSamePath)
      updated = putEntry(updated, targetId, { kind: 'adopted', path: entry.path }, isSamePath)
    }
  }

  return updated
}

// A folder that cannot be read stays foreign: planning reports it and leaves it alone.
async function hasSameContent(
  first: string,
  second: string,
  context: HubContext,
): Promise<boolean> {
  try {
    return (await hashDirectory(first)) === (await hashDirectory(second))
  } catch (error) {
    context.logger.child('sync').debug(`cannot compare ${first} with ${second}: ${String(error)}`)
    return false
  }
}
