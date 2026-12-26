import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { addToWorkspace } from '../config/edit-config'
import { type HubConfig, loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { restoreBuiltinSkills } from '../skills/builtin-skills'
import { copyFolder } from '../skills/copy-folder'
import { findHubSkills } from '../skills/hub-skills'
import type { Skill } from '../skills/skill'
import { addKnownFailures, type RestoredSource, restoreSources } from '../sources/restore-sources'
import { BACKUPS_DIR, backupEntry, getBackupRunName } from '../state/backup'
import { type Manifest, readManifest, writeManifest } from '../state/manifest'
import { withSyncLock } from '../state/sync-lock'
import { selectTargets } from '../sync/sync-hub'
import type { ImportItem, ImportResult, KeptVersion, SkillItem } from './import-plan'
import { pickInstructions, planImport } from './plan-import'

export interface ImportOptions {
  dryRun: boolean
  // Empty means every target in the config.
  targetIds: string[]
  // Skill name -> the version to keep where versions differ. Without a choice both stay.
  keptVersions?: ReadonlyMap<string, KeptVersion>
  // Skills stay where they are; sync collects them by its own rules.
  isInstructionsOnly?: boolean
  now: Date
}

// Copies what agents already have into the hub. Originals stay in place and are only marked
// as adopted: the next sync backs them up and replaces them with links.
export async function importAgents(
  context: HubContext,
  options: ImportOptions,
): Promise<ImportResult> {
  const keptVersions = options.keptVersions ?? new Map()

  return withSyncLock(context, async () => {
    const config = await loadHubConfig(context)
    const targets = selectTargets(config.targets, options.targetIds)
    const manifest = await readManifest(context.hubDir)
    const canDownload = !options.dryRun
    const sources = await restoreSources(context, config.sources.remote, { canDownload })
    const hubSkills = await loadHubSkills(config, sources.restored, canDownload, context)
    const fullPlan = await planImport(context, config, hubSkills, targets, manifest, keptVersions)
    const plan = options.isInstructionsOnly === true ? pickInstructions(fullPlan) : fullPlan
    const result = { ...plan, unavailableSources: await addKnownFailures(context, sources) }
    if (options.dryRun) {
      return result
    }

    for (const item of plan.items) {
      await copyItem(item, context, options.now)
    }
    await addItemsToConfig(plan.items, context)
    await writeManifest(context.hubDir, adoptOriginals(manifest, plan.items, context))

    return result
  })
}

// A hub that came with git has no downloaded repositories yet, and a dry run must not fetch
// them. The setup wizard calls this before its preview.
export async function downloadHubSkills(context: HubContext): Promise<void> {
  const config = await loadHubConfig(context)

  await withSyncLock(context, async () => {
    await restoreSources(context, config.sources.remote, { canDownload: true })
    await restoreBuiltinSkills(config.sources.builtin, context)
  })
}

async function loadHubSkills(
  config: HubConfig,
  restored: RestoredSource[],
  canDownload: boolean,
  context: HubContext,
): Promise<Skill[]> {
  const { local, builtin } = config.sources
  if (canDownload) {
    await restoreBuiltinSkills(builtin, context)
  }

  return findHubSkills(local, builtin, restored, context)
}

async function copyItem(item: ImportItem, context: HubContext, now: Date): Promise<void> {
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

  if (item.replacesHubVersion) {
    await backupHubVersion(item, context, now)
  }

  await copyFolder(item.original, item.destination)
  log.info(`import ${item.original} -> ${item.destination}`)
}

async function backupHubVersion(item: SkillItem, context: HubContext, now: Date): Promise<void> {
  const backupDir = join(context.hubDir, BACKUPS_DIR, getBackupRunName(now), 'hub')
  const backupPath = await backupEntry(item.destination, context.hubDir, backupDir)

  context.logger.child('import').info(`backup ${item.destination} -> ${backupPath}`)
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
