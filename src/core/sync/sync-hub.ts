import { join } from 'node:path'
import type { AdapterNotice, DesiredEntry } from '../../adapters/agent-adapter'
import { getAdapter } from '../../adapters/registry'
import { HubError } from '../../platform/errors'
import type { CreateLink } from '../../platform/links/link-directory'
import { type HubConfig, loadHubConfig, type Target } from '../config/load-config'
import type { HubContext } from '../context'
import { findAgentSkillFolders } from '../skills/agent-skills'
import { restoreBuiltinSkills } from '../skills/builtin-skills'
import { findHubSkills } from '../skills/hub-skills'
import type { Skill } from '../skills/skill'
import { type RestoredSource, restoreSources } from '../sources/restore-sources'
import { type ResolvedWorkspace, resolveWorkspace } from '../workspaces/resolve-workspace'
import { type ApplyResult, applyPlan } from './apply-plan'
import { BACKUPS_DIR, KEPT_BACKUP_RUNS, removeOldBackups } from './backup'
import { readManifest } from './manifest'
import { planTarget, type TargetPlan } from './plan-target'
import { unknownTarget } from './sync-errors'
import { withSyncLock } from './sync-lock'
import { hasHome, resolveTargetHome } from './target-home'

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
  | { kind: 'planned'; plan: TargetPlan; notices: AdapterNotice[] }
  | { kind: 'applied'; plan: TargetPlan; result: ApplyResult; notices: AdapterNotice[] }
  | { kind: 'home-missing'; targetId: string; home: string }

type PreparedTarget =
  | {
      kind: 'ready'
      targetId: string
      home: string
      desired: DesiredEntry[]
      notices: AdapterNotice[]
    }
  | { kind: 'home-missing'; targetId: string; home: string }

// A dry run reads only what is on disk. A real run downloads missing sources inside the lock,
// because it may write the cache and the source lock file.
export async function syncHub(context: HubContext, options: SyncOptions): Promise<TargetOutcome[]> {
  const config = await loadHubConfig(context)
  const isTurnedOff = options.isAutomatic === true && !config.sync.auto
  if (isTurnedOff) {
    context.logger.child('sync').debug('automatic sync is turned off in the config')
    return []
  }

  const targets = selectTargets(config.targets, options.targetIds)

  if (options.dryRun) {
    const sources = await restoreSources(context, config.sources.remote, { canDownload: false })
    const prepared = await prepareTargets(config, sources, targets, context)
    return planTargets(prepared, context)
  }

  return withSyncLock(context, async () => {
    const sources = await restoreForRun(config, options, context)
    if (sources === undefined) {
      return []
    }

    await restoreBuiltinSkills(config.sources.builtin, context)
    const prepared = await prepareTargets(config, sources, targets, context)
    return applyTargets(prepared, context, options)
  })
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

async function prepareTargets(
  config: HubConfig,
  sources: RestoredSource[],
  targets: Target[],
  context: HubContext,
): Promise<PreparedTarget[]> {
  const log = context.logger.child('sync')
  const skills = await findHubSkills(config.sources.local, config.sources.builtin, sources, context)
  const workspaces = new Map<string, ResolvedWorkspace>()
  const configuredAgents = config.targets.map((target) => target.agent)
  const prepared: PreparedTarget[] = []

  for (const target of targets) {
    const adapter = getAdapter(target.agent)
    const home = resolveTargetHome(target.home, adapter, context)

    // Creating a missing home would fake an install, so the target is skipped.
    if (!(await hasHome(home))) {
      log.warn(`target "${target.id}" skipped: ${home} does not exist`)
      prepared.push({ kind: 'home-missing', targetId: target.id, home })
      continue
    }

    const workspace = await getWorkspace(target.workspace, config, skills, workspaces, context)
    // A skill the agent already ships would show up twice, so that agent keeps its own.
    const agentSkillNames = new Set(
      (await findAgentSkillFolders(home, adapter, log)).map((folder) => folder.name),
    )
    const shippedSkills = workspace.skills.filter((skill) => agentSkillNames.has(skill.name))
    const placedSkills = workspace.skills.filter((skill) => !agentSkillNames.has(skill.name))
    const targetContext = {
      targetId: target.id,
      home,
      instructions: workspace.instructions,
      skills: placedSkills.map((skill) => ({ name: skill.name, dir: skill.dir })),
      options: target.options,
      configuredAgents,
      isAutoSync: config.sync.auto,
    }
    const desired = adapter.desiredState(targetContext)
    const notices = [
      ...(adapter.notices?.(targetContext) ?? []),
      ...shippedSkills.map((skill) => createShippedSkillNotice(skill.name, target.id)),
    ]
    prepared.push({ kind: 'ready', targetId: target.id, home, desired, notices })
  }

  return prepared
}

export const SKILL_BUILT_INTO_AGENT = 'SKILL_BUILT_INTO_AGENT'

function createShippedSkillNotice(name: string, targetId: string): AdapterNotice {
  return {
    code: SKILL_BUILT_INTO_AGENT,
    message: `skill "${name}" is not linked into ${targetId}: the agent ships its own`,
  }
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
    outcomes.push({ kind: 'planned', plan, notices: target.notices })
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
    outcomes.push({ kind: 'applied', plan, result: applied.result, notices: target.notices })
  }

  await removeOldBackups(join(context.hubDir, BACKUPS_DIR), KEPT_BACKUP_RUNS)

  return outcomes
}
