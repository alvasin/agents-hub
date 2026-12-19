import { cp, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { addToWorkspace } from '../config/edit-config'
import { loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { type Manifest, readManifest, writeManifest } from '../sync/manifest'
import { selectTargets } from '../sync/sync-hub'
import { withSyncLock } from '../sync/sync-lock'
import { type ImportItem, type ImportMode, type ImportPlan, planImport } from './plan-import'

export interface ImportOptions {
  dryRun: boolean
  // Empty means every target in the config.
  targetIds: string[]
  mode?: ImportMode
}

// Copies what agents already have into the hub. Originals stay in place and are only marked
// as adopted: the next sync backs them up and replaces them with links.
export async function importAgents(
  context: HubContext,
  options: ImportOptions,
): Promise<ImportPlan> {
  const config = await loadHubConfig(context)
  const targets = selectTargets(config.targets, options.targetIds)

  return withSyncLock(context, async () => {
    const manifest = await readManifest(context.hubDir)
    const plan = await planImport(context, config, targets, manifest, options.mode)
    if (options.dryRun) {
      return plan
    }

    for (const item of plan.items) {
      await copyItem(item, context)
    }
    await addItemsToConfig(plan.items, context)
    await writeManifest(context.hubDir, adoptOriginals(manifest, plan.items, context))

    return plan
  })
}

async function copyItem(item: ImportItem, context: HubContext): Promise<void> {
  const log = context.logger.child('import')
  if (!item.isNew) {
    return
  }

  if (item.kind === 'instructions') {
    const path = join(context.hubDir, item.destination)
    await mkdir(dirname(path), { recursive: true })
    await writeFileAtomic(path, `${item.text}\n`)
    log.info(`import ${item.original} -> ${path}`)
    return
  }

  await cp(item.source, item.destination, { recursive: true, dereference: true })
  log.info(`import ${item.source} -> ${item.destination}`)
}

async function addItemsToConfig(items: ImportItem[], context: HubContext): Promise<void> {
  const workspaces = new Set(items.map((item) => item.workspace))

  for (const workspace of workspaces) {
    const inWorkspace = items.filter((item) => item.workspace === workspace)
    const instructions: string[] = []
    const skills: string[] = []
    for (const item of inWorkspace) {
      if (item.kind === 'instructions') {
        instructions.push(item.destination)
      } else {
        skills.push(item.name)
      }
    }

    await addToWorkspace(context, { workspace, instructions, skills })
  }
}

// Returns a new manifest. A target recorded under another home keeps its entries: adopting
// there would mix two homes, so its originals stay foreign and sync reports them.
function adoptOriginals(manifest: Manifest, items: ImportItem[], context: HubContext): Manifest {
  const { isSamePath } = context.os
  const targets = { ...manifest.targets }

  for (const item of items) {
    const target = targets[item.targetId] ?? { home: item.home, entries: [] }
    if (!isSamePath(target.home, item.home)) {
      continue
    }

    const isRecorded = target.entries.some((entry) => isSamePath(entry.path, item.original))
    if (isRecorded) {
      continue
    }

    targets[item.targetId] = {
      ...target,
      entries: [...target.entries, { kind: 'adopted', path: item.original }],
    }
  }

  return { ...manifest, targets }
}
