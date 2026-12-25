import { cp, mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { type HubError, toExpectedError } from '../../platform/errors'
import { inspectPath } from '../../platform/links/inspect'
import { removeLink } from '../../platform/links/link-directory'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { type StepFailure, stopAutosync } from '../autosync/switch-autosync'
import { removeTargets } from '../config/edit-config'
import { loadHubConfig, type Target } from '../config/load-config'
import type { HubContext } from '../context'
import { type HookResult, removeSyncHooks } from '../init/git-hooks'
import { loadMachineSettings } from '../machine-settings'
import { type Manifest, readManifest, writeManifest } from '../state/manifest'
import { withSyncLock } from '../state/sync-lock'
import { removeJsonItem } from '../sync/json-item'
import { selectTargets } from '../sync/sync-hub'
import { type EjectItem, type PlannedEntry, planHome } from './plan-eject'

export interface EjectOptions {
  dryRun: boolean
  targetIds: string[]
}

export interface EjectPlan {
  // Agents that leave the hub; those in failures stay connected.
  targetIds: string[]
  items: EjectItem[]
  failures: EjectFailure[]
  hooks: HookResult[]
  autosync: AutosyncEject
}

export interface EjectFailure {
  targetId: string
  error: HubError
}

export interface AutosyncEject {
  // Only with the last agent, and only when the user turned autosync on on this computer.
  isTurnedOff: boolean
  failures: StepFailure[]
}

export function ejectAgents(context: HubContext, options: EjectOptions): Promise<EjectPlan> {
  // Like sync, a preview changes nothing, so it does not take the lock.
  if (options.dryRun) {
    return ejectLocked(context, options)
  }

  return withSyncLock(context, () => ejectLocked(context, options))
}

async function ejectLocked(context: HubContext, options: EjectOptions): Promise<EjectPlan> {
  const config = await loadHubConfig(context)
  const targets = selectTargets(config.targets, [...new Set(options.targetIds)])
  const manifest = await readManifest(context.hubDir)
  const { planned, failures } = await planEject(targets, manifest, context)

  const isEveryAgentPlanned = config.targets.length === planned.length
  const settings = await loadMachineSettings(context)
  const autosync: AutosyncEject = {
    isTurnedOff: isEveryAgentPlanned && settings.isAutosyncOn === true,
    failures: [],
  }

  let ejected = planned
  if (!options.dryRun) {
    // Before any link is replaced, so that no background sync brings the links back.
    if (autosync.isTurnedOff) {
      autosync.failures = await stopAutosync(context)
    }

    const applied = await applyEject(planned, context)
    ejected = applied.ejected
    failures.push(...applied.failures)
    await forgetTargets(ejected, manifest, context)
  }

  let hooks: HookResult[] = []
  const isNoAgentLeft = config.targets.length === ejected.length
  if (isNoAgentLeft) {
    hooks = await removeSyncHooks(context.hubDir, options.dryRun)
  }

  return {
    targetIds: ejected.map((target) => target.targetId),
    items: ejected.flatMap((target) => target.entries.map((entry) => entry.item)),
    failures,
    hooks,
    autosync,
  }
}

interface PlannedTarget {
  targetId: string
  entries: PlannedEntry[]
}

// Reads only. A target that cannot be planned stays connected, and the others go on.
async function planEject(
  targets: Target[],
  manifest: Manifest,
  context: HubContext,
): Promise<{ planned: PlannedTarget[]; failures: EjectFailure[] }> {
  const planned: PlannedTarget[] = []
  const failures: EjectFailure[] = []

  for (const { id: targetId } of targets) {
    const recorded = manifest.targets[targetId]
    const homes = recorded === undefined ? [] : [recorded, ...(recorded.previous ?? [])]
    try {
      const entries: PlannedEntry[] = []
      for (const home of homes) {
        entries.push(...(await planHome(targetId, home, context)))
      }
      planned.push({ targetId, entries })
    } catch (error) {
      failures.push({ targetId, error: toExpectedError(error) })
    }
  }

  return { planned, failures }
}

// A target that fails halfway stays connected too: what is already a copy counts as the user's
// own the next time, so eject can be repeated.
async function applyEject(
  planned: PlannedTarget[],
  context: HubContext,
): Promise<{ ejected: PlannedTarget[]; failures: EjectFailure[] }> {
  const ejected: PlannedTarget[] = []
  const failures: EjectFailure[] = []

  for (const target of planned) {
    try {
      for (const entry of target.entries) {
        await applyEntry(entry, context)
      }
      ejected.push(target)
    } catch (error) {
      failures.push({ targetId: target.targetId, error: toExpectedError(error) })
    }
  }

  return { ejected, failures }
}

async function forgetTargets(
  ejected: PlannedTarget[],
  manifest: Manifest,
  context: HubContext,
): Promise<void> {
  if (ejected.length === 0) {
    return
  }

  const targetIds = ejected.map((target) => target.targetId)
  const isRecorded = targetIds.some((id) => manifest.targets[id] !== undefined)
  if (isRecorded) {
    const kept = Object.entries(manifest.targets).filter(([id]) => !targetIds.includes(id))
    await writeManifest(context.hubDir, { ...manifest, targets: Object.fromEntries(kept) })
  }

  await removeTargets(context, targetIds)
}

async function applyEntry({ item, action }: PlannedEntry, context: HubContext): Promise<void> {
  if (action === undefined) {
    return
  }

  switch (action.kind) {
    case 'copy-link':
      await replaceLink(item.path, action.source, context)
      return
    case 'rewrite-file':
      await writeFileAtomic(item.path, action.content)
      return
    case 'remove-json-item':
      await removeJsonItem(action.entry)
      return
  }
}

async function replaceLink(path: string, source: string, context: HubContext): Promise<void> {
  const stage = await mkdtemp(join(dirname(path), '.agents-hub-eject-'))
  const copy = join(stage, 'copy')
  const original = join(stage, 'original')

  try {
    await cp(source, copy, { recursive: true, dereference: true })
    await rename(path, original)
    try {
      await rename(copy, path)
    } catch (error) {
      await rename(original, path)
      throw error
    }
    await removeLink(original, context.logger.child('eject'))
  } finally {
    await rm(copy, { recursive: true, force: true })
    if ((await inspectPath(original)).kind === 'missing') {
      await rmdir(stage)
    }
  }
}
