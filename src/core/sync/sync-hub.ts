import { join } from 'node:path'
import type { DesiredEntry } from '../../adapters/agent-adapter'
import { getAdapter } from '../../adapters/registry'
import { inspectPath } from '../../platform/links/inspect'
import type { CreateLink } from '../../platform/links/link-directory'
import { type HubConfig, loadHubConfig, type Target } from '../config/load-config'
import type { HubContext } from '../context'
import { findLocalSkills } from '../skills/hub-skills'
import type { Skill } from '../skills/skill'
import { type ResolvedWorkspace, resolveWorkspace } from '../workspaces/resolve-workspace'
import { type ApplyResult, applyPlan } from './apply-plan'
import { BACKUPS_DIR, KEPT_BACKUP_RUNS, removeOldBackups } from './backup'
import { readManifest } from './manifest'
import { planTarget, type TargetPlan } from './plan-target'
import { unknownTarget } from './sync-errors'
import { withSyncLock } from './sync-lock'
import { resolveTargetHome } from './target-home'

export interface SyncOptions {
  dryRun: boolean
  // Empty means every target in the config.
  targetIds: string[]
  // Set by hooks: the run does nothing when the config turns auto sync off.
  isAutomatic?: boolean
  now: Date
  createLink?: CreateLink
}

export type TargetOutcome =
  | { kind: 'planned'; plan: TargetPlan }
  | { kind: 'applied'; plan: TargetPlan; result: ApplyResult }
  | { kind: 'home-missing'; targetId: string; home: string }

type PreparedTarget =
  | { kind: 'ready'; targetId: string; home: string; desired: DesiredEntry[] }
  | { kind: 'home-missing'; targetId: string; home: string }

// Everything that does not depend on the manifest is prepared before taking the lock,
// so a parallel sync waits only for the part that really needs it.
export async function syncHub(context: HubContext, options: SyncOptions): Promise<TargetOutcome[]> {
  const config = await loadHubConfig(context)
  const isTurnedOff = options.isAutomatic === true && !config.sync.auto
  if (isTurnedOff) {
    context.logger.child('sync').debug('automatic sync is turned off in the config')
    return []
  }

  const targets = selectTargets(config.targets, options.targetIds)
  const prepared = await prepareTargets(config, targets, context)

  if (options.dryRun) {
    return planTargets(prepared, context)
  }

  return withSyncLock(context, () => applyTargets(prepared, context, options))
}

function selectTargets(targets: Target[], targetIds: string[]): Target[] {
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

async function prepareTargets(
  config: HubConfig,
  targets: Target[],
  context: HubContext,
): Promise<PreparedTarget[]> {
  const log = context.logger.child('sync')
  const skills = await findLocalSkills(config.sources.local, context)
  const workspaces = new Map<string, ResolvedWorkspace>()
  const prepared: PreparedTarget[] = []

  for (const target of targets) {
    const adapter = getAdapter(target.agent)
    const home = resolveTargetHome(target.home, adapter, context)

    // A missing home means the agent is not installed; creating it would fake an install.
    const homeState = await inspectPath(home)
    const hasHome = homeState.kind === 'directory' || homeState.kind === 'link'
    if (!hasHome) {
      log.warn(`target "${target.id}" skipped: ${home} does not exist`)
      prepared.push({ kind: 'home-missing', targetId: target.id, home })
      continue
    }

    const workspace = await getWorkspace(target.workspace, config, skills, workspaces, context)
    const desired = adapter.desiredState({
      targetId: target.id,
      home,
      instructions: workspace.instructions,
      skills: workspace.skills.map((skill) => ({ name: skill.name, dir: skill.dir })),
      options: target.options,
    })
    prepared.push({ kind: 'ready', targetId: target.id, home, desired })
  }

  return prepared
}

// Several targets often share a workspace, so it is resolved once.
async function getWorkspace(
  name: string,
  config: HubConfig,
  skills: Skill[],
  cache: Map<string, ResolvedWorkspace>,
  context: HubContext,
): Promise<ResolvedWorkspace> {
  const cached = cache.get(name)
  if (cached !== undefined) {
    return cached
  }

  // The config loader has already checked that every target's workspace exists.
  const workspace = config.workspaces[name]
  if (workspace === undefined) {
    throw new Error(`workspace "${name}" is missing from a validated config`)
  }

  const resolved = await resolveWorkspace(name, workspace, skills, context)
  cache.set(name, resolved)

  return resolved
}

async function planTargets(
  prepared: PreparedTarget[],
  context: HubContext,
): Promise<TargetOutcome[]> {
  const manifest = await readManifest(context.hubDir)
  const outcomes: TargetOutcome[] = []

  for (const target of prepared) {
    if (target.kind === 'home-missing') {
      outcomes.push(target)
      continue
    }

    const plan = await planTarget(target.targetId, target.home, target.desired, manifest, context)
    outcomes.push({ kind: 'planned', plan })
  }

  return outcomes
}

async function applyTargets(
  prepared: PreparedTarget[],
  context: HubContext,
  options: SyncOptions,
): Promise<TargetOutcome[]> {
  let manifest = await readManifest(context.hubDir)
  const outcomes: TargetOutcome[] = []

  for (const target of prepared) {
    if (target.kind === 'home-missing') {
      outcomes.push(target)
      continue
    }

    const plan = await planTarget(target.targetId, target.home, target.desired, manifest, context)
    const applied = await applyPlan(plan, manifest, context, options)
    manifest = applied.manifest
    outcomes.push({ kind: 'applied', plan, result: applied.result })
  }

  await removeOldBackups(join(context.hubDir, BACKUPS_DIR), KEPT_BACKUP_RUNS)

  return outcomes
}
