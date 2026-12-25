import { join } from 'node:path'
import { HubError, toExpectedError } from '../../platform/errors'
import type { CreateLink } from '../../platform/links/link-directory'
import { isAutosyncOn } from '../autosync/autosync-state'
import { type HubConfig, loadHubConfig, type Target } from '../config/load-config'
import type { HubContext } from '../context'
import type { RunProgram } from '../mcp/server-store'
import { restoreBuiltinSkills } from '../skills/builtin-skills'
import { findHubSkills } from '../skills/hub-skills'
import type { Skill } from '../skills/skill'
import { type RestoredSource, restoreSources } from '../sources/restore-sources'
import { BACKUPS_DIR, KEPT_BACKUP_RUNS, removeOldBackups } from '../state/backup'
import { type Manifest, readManifest } from '../state/manifest'
import { withSyncLock } from '../state/sync-lock'
import { adoptSameFolders } from './adopt-folders'
import { type ApplyResult, applyPlan } from './apply-plan'
import { findNewSkills, takeSkills } from './collect-skills'
import { planTarget, type TargetPlan } from './plan-target'
import {
  type PreparedTarget,
  prepareTargets,
  type ReadyTarget,
  type SkippedTarget,
  type TargetReport,
} from './prepare-targets'
import { unknownTarget } from './sync-errors'

export interface SyncOptions {
  dryRun: boolean
  // Empty means every target in the config.
  targetIds: string[]
  // Set by hooks: the run does nothing when autosync is off.
  isAutomatic?: boolean
  now: Date
  createLink?: CreateLink
  runProgram?: RunProgram
}

interface OutcomeBase extends TargetReport {
  plan: TargetPlan
}

export type TargetOutcome =
  | (OutcomeBase & { kind: 'planned' })
  | (OutcomeBase & { kind: 'applied'; result: ApplyResult })
  | SkippedTarget

// An installer may still be writing a folder that changed this recently.
const SETTLE_TIME_MS = 5_000

// A dry run reads only what is on disk. A real run downloads missing sources inside the lock,
// because it may write the cache and the source lock file.
export function syncHub(context: HubContext, options: SyncOptions): Promise<TargetOutcome[]> {
  if (options.dryRun) {
    return previewSync(context, options)
  }

  return withSyncLock(context, () => syncLocked(context, options), options)
}

async function previewSync(context: HubContext, options: SyncOptions): Promise<TargetOutcome[]> {
  const config = await loadSyncConfig(context)
  if (isTurnedOff(config, options, context)) {
    return []
  }

  const targets = selectTargets(config.targets, options.targetIds)
  const sources = await restoreSources(context, config.sources.remote, { canDownload: false })
  const hubSkills = await findAllSkills(config, sources, context)
  const manifest = await readManifest(context.hubDir)
  const found = await findNewSkills({ config, targets, hubSkills, manifest }, context)
  const prepared = await prepareTargets(config, hubSkills, found, targets, context)

  return planTargets(prepared, manifest, context)
}

// With sync.auto as it works on this computer, so that the settings are read once per run.
async function loadSyncConfig(context: HubContext): Promise<HubConfig> {
  const config = await loadHubConfig(context)
  const isAuto = await isAutosyncOn(config, context)

  return { ...config, sync: { ...config.sync, auto: isAuto } }
}

// The config is read here, under the lock: one read earlier could still list agents that
// another command has just disconnected.
async function syncLocked(context: HubContext, options: SyncOptions): Promise<TargetOutcome[]> {
  const config = await loadSyncConfig(context)
  if (isTurnedOff(config, options, context)) {
    return []
  }

  const targets = selectTargets(config.targets, options.targetIds)
  const sources = await restoreForRun(config, options, context)
  if (sources === undefined) {
    return []
  }

  await restoreBuiltinSkills(config.sources.builtin, context)
  const hubSkills = await findAllSkills(config, sources, context)
  const manifest = await readManifest(context.hubDir)
  const settledBefore = getSettledBefore(options)
  const found = await findNewSkills(
    { config, targets, hubSkills, manifest, settledBefore },
    context,
  )
  const collected = await takeSkills(found.collected, context)
  const newSkills = { collected, waiting: found.waiting }
  const prepared = await prepareTargets(config, hubSkills, newSkills, targets, context)

  return applyTargets(prepared, manifest, context, options)
}

function isTurnedOff(config: HubConfig, options: SyncOptions, context: HubContext): boolean {
  if (options.isAutomatic !== true || config.sync.auto) {
    return false
  }

  context.logger.child('sync').debug('autosync is turned off')
  return true
}

// The user who runs sync by hand knows that the skill is ready; a hook does not.
function getSettledBefore(options: SyncOptions): Date | undefined {
  if (options.isAutomatic !== true) {
    return undefined
  }

  return new Date(options.now.getTime() - SETTLE_TIME_MS)
}

function findAllSkills(
  config: HubConfig,
  sources: RestoredSource[],
  context: HubContext,
): Promise<Skill[]> {
  return findHubSkills(config.sources.local, config.sources.builtin, sources, context)
}

// Hooks never go online: without a downloaded source they skip the run instead of failing.
async function restoreForRun(
  config: HubConfig,
  options: SyncOptions,
  context: HubContext,
): Promise<RestoredSource[] | undefined> {
  const isAutomatic = options.isAutomatic === true

  try {
    return await restoreSources(context, config.sources.remote, { canDownload: !isAutomatic })
  } catch (error) {
    const isWaitingForDownload = error instanceof HubError && error.code === 'SOURCE_NOT_RESTORED'
    if (isAutomatic && isWaitingForDownload) {
      context.logger.child('sync').warn(`automatic sync skipped: ${error.message}`)
      return undefined
    }

    throw error
  }
}

export function selectTargets(targets: Target[], targetIds: string[]): Target[] {
  if (targetIds.length === 0) {
    return targets
  }

  const known = targets.map((target) => target.id)

  return targetIds.map((targetId) => {
    const target = targets.find((candidate) => candidate.id === targetId)
    if (target === undefined) {
      throw unknownTarget(targetId, known)
    }

    return target
  })
}

async function planTargets(
  prepared: PreparedTarget[],
  manifest: Manifest,
  context: HubContext,
): Promise<TargetOutcome[]> {
  const outcomes: TargetOutcome[] = []

  for (const target of prepared) {
    const planned = await planPrepared(target, manifest, context)
    if (planned.kind !== 'planned') {
      outcomes.push(planned)
      continue
    }

    const { plan } = planned
    outcomes.push({ kind: 'planned', plan, ...getReport(planned.target) })
  }

  return outcomes
}

async function applyTargets(
  prepared: PreparedTarget[],
  initialManifest: Manifest,
  context: HubContext,
  options: SyncOptions,
): Promise<TargetOutcome[]> {
  const log = context.logger.child('sync')
  let manifest = initialManifest
  const outcomes: TargetOutcome[] = []

  for (const target of prepared) {
    const planned = await planPrepared(target, manifest, context)
    if (planned.kind === 'failed') {
      log.error(`target "${planned.targetId}" was not synced: ${planned.error.message}`)
    }
    if (planned.kind !== 'planned') {
      outcomes.push(planned)
      continue
    }

    // Not caught: a manifest that could not be written makes going on with the others unsafe.
    const { plan, adopted } = planned
    const { mcp } = planned.target
    const applied = await applyPlan(plan, adopted, context, { ...options, mcp })
    manifest = applied.manifest
    outcomes.push({
      kind: 'applied',
      plan,
      result: applied.result,
      ...getReport(planned.target),
    })
  }

  await removeOldBackups(join(context.hubDir, BACKUPS_DIR), KEPT_BACKUP_RUNS)

  return outcomes
}

type PlannedTarget =
  { kind: 'planned'; target: ReadyTarget; plan: TargetPlan; adopted: Manifest } | SkippedTarget

// Reads only, so one agent that cannot be planned is left as it was and the others go on.
async function planPrepared(
  target: PreparedTarget,
  manifest: Manifest,
  context: HubContext,
): Promise<PlannedTarget> {
  if (target.kind !== 'ready') {
    return target
  }

  const { targetId, home, desired, mcp } = target
  try {
    const adopted = await adoptSameFolders(target, manifest, context)
    const plan = await planTarget(targetId, home, desired, adopted, context, mcp)

    return { kind: 'planned', target, plan, adopted }
  } catch (error) {
    return { kind: 'failed', targetId, home, error: toExpectedError(error) }
  }
}

function getReport({ notices, collected, waiting }: ReadyTarget): TargetReport {
  return { notices, collected, waiting }
}
