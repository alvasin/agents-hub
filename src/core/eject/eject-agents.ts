import { cp, mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { inspectPath } from '../../platform/links/inspect'
import { removeLink } from '../../platform/links/link-directory'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { type StepFailure, stopAutosync } from '../autosync/switch-autosync'
import { removeTargets } from '../config/edit-config'
import { loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { type HookResult, removeSyncHooks } from '../init/git-hooks'
import { loadMachineSettings } from '../machine-settings'
import { readManifest, writeManifest } from '../state/manifest'
import { withSyncLock } from '../state/sync-lock'
import { removeJsonItem } from '../sync/json-item'
import { selectTargets } from '../sync/sync-hub'
import { type EjectItem, type PlannedEntry, planHome } from './plan-eject'

export interface EjectOptions {
  dryRun: boolean
  targetIds: string[]
}

export interface EjectPlan {
  targetIds: string[]
  items: EjectItem[]
  hooks: HookResult[]
  autosync: AutosyncEject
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
  const selected = selectTargets(config.targets, [...new Set(options.targetIds)])
  const targetIds = selected.map((target) => target.id)
  const manifest = await readManifest(context.hubDir)
  const entries: PlannedEntry[] = []
  const targets = { ...manifest.targets }

  for (const id of targetIds) {
    const target = targets[id]
    if (target === undefined) {
      continue
    }

    for (const home of [target, ...(target.previous ?? [])]) {
      entries.push(...(await planHome(id, home, context)))
    }

    delete targets[id]
  }

  const isLastAgent = config.targets.length === targetIds.length
  const settings = await loadMachineSettings(context)
  const autosync: AutosyncEject = {
    isTurnedOff: isLastAgent && settings.isAutosyncOn === true,
    failures: [],
  }
  // Before any link is replaced, so that no background sync brings the links back.
  if (autosync.isTurnedOff && !options.dryRun) {
    autosync.failures = await stopAutosync(context)
  }

  if (!options.dryRun && targetIds.length > 0) {
    for (const entry of entries) {
      await applyEntry(entry, context)
    }
    if (Object.keys(targets).length !== Object.keys(manifest.targets).length) {
      await writeManifest(context.hubDir, { ...manifest, targets })
    }
    await removeTargets(context, targetIds)
  }

  let hooks: HookResult[] = []
  if (isLastAgent) {
    hooks = await removeSyncHooks(context.hubDir, options.dryRun)
  }

  return { targetIds, items: entries.map((entry) => entry.item), hooks, autosync }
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
