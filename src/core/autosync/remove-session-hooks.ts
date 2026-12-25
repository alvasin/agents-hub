import { inspectPath } from '../../platform/links/inspect'
import type { HubContext } from '../context'
import { checkInsideHome } from '../state/home-guard'
import {
  type ManifestEntry,
  type ManifestHome,
  type ManifestTarget,
  readManifest,
  writeManifest,
} from '../state/manifest'
import { withSyncLock } from '../state/sync-lock'
import { readJsonItem, removeJsonItem } from '../sync/json-item'

type JsonItemEntry = Extract<ManifestEntry, { kind: 'json-item' }>

export interface HookRemoval {
  // Settings files our item was removed from.
  removed: string[]
  // What went wrong, one message per file. Such a hook stays in the manifest for the next try.
  errors: string[]
  isHubMissing: boolean
}

// Needs only the manifest, so it also works while the config is broken. Everything else the hub
// placed stays as it is.
export async function removeSessionHooks(context: HubContext): Promise<HookRemoval> {
  // The lock would create the folder again.
  if ((await inspectPath(context.hubDir)).kind === 'missing') {
    return { removed: [], errors: [], isHubMissing: true }
  }

  return withSyncLock(context, () => removeLocked(context))
}

async function removeLocked(context: HubContext): Promise<HookRemoval> {
  const manifest = await readManifest(context.hubDir)
  const removal: HookRemoval = { removed: [], errors: [], isHubMissing: false }
  const targets: Record<string, ManifestTarget> = {}

  for (const [targetId, target] of Object.entries(manifest.targets)) {
    const current = await removeFromHome(targetId, target, removal)
    targets[targetId] = { ...target, ...current }

    if (target.previous !== undefined) {
      const previous: ManifestHome[] = []
      for (const home of target.previous) {
        previous.push(await removeFromHome(targetId, home, removal))
      }
      targets[targetId].previous = previous
    }
  }

  const updated = { ...manifest, targets }
  const hasChanges = JSON.stringify(updated) !== JSON.stringify(manifest)
  if (hasChanges) {
    await writeManifest(context.hubDir, updated)
  }

  return removal
}

// Returns the home without the entries that are gone; adds what happened to the removal.
async function removeFromHome(
  targetId: string,
  { home, entries }: ManifestHome,
  removal: HookRemoval,
): Promise<ManifestHome> {
  const kept: ManifestEntry[] = []

  for (const entry of entries) {
    if (entry.kind !== 'json-item') {
      kept.push(entry)
      continue
    }

    try {
      checkInsideHome(targetId, home, [entry])
      if (await removeItem(entry)) {
        removal.removed.push(entry.path)
      }
    } catch (error) {
      removal.errors.push(error instanceof Error ? error.message : String(error))
      kept.push(entry)
    }
  }

  return { home, entries: kept }
}

// Returns false when the item is not there any more: the user's file is not rewritten then.
async function removeItem(entry: JsonItemEntry): Promise<boolean> {
  const state = await readJsonItem(entry)

  switch (state.kind) {
    case 'missing-file':
    case 'absent':
      return false
    case 'unreadable':
      throw new Error(`${entry.path} is not valid JSON, the hub hook is still there`)
    case 'present':
      await removeJsonItem(entry)
      return true
  }
}
