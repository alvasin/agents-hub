import { join } from 'node:path'
import type { AdapterNotice } from '../../adapters/agent-adapter'
import { getAdapter } from '../../adapters/registry'
import { HubError } from '../../platform/errors'
import type { CreateLink } from '../../platform/links/link-directory'
import { isAutosyncOn } from '../autosync/autosync-state'
import { type HubConfig, loadHubConfig, type Target } from '../config/load-config'
import type { HubContext } from '../context'
import type { RunProgram } from '../mcp/server-store'
import { findAgentSkillFolders } from '../skills/agent-skills'
import { restoreBuiltinSkills } from '../skills/builtin-skills'
import { findHubSkills } from '../skills/hub-skills'
import type { Skill } from '../skills/skill'
import { type RestoredSource, restoreSources } from '../sources/restore-sources'
import { BACKUPS_DIR, KEPT_BACKUP_RUNS, removeOldBackups } from '../state/backup'
import { type Manifest, readManifest } from '../state/manifest'
import { withSyncLock } from '../state/sync-lock'
import { hasHome, resolveTargetHome } from '../state/target-home'
import { type ResolvedWorkspace, resolveWorkspace } from '../workspaces/resolve-workspace'
import { type AdoptInput, adoptSameFolders } from './adopt-folders'
import { type ApplyResult, applyPlan } from './apply-plan'
import {
  type CollectedSkill,
  enableCollected,
  findNewSkills,
  type NewSkills,
  takeSkills,
  type WaitingSkill,
} from './collect-skills'
import type { McpTarget } from './plan-mcp'
import { planTarget, type TargetPlan } from './plan-target'
import { prepareMcp } from './prepare-mcp'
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

interface OutcomeBase {
  plan: TargetPlan
  notices: AdapterNotice[]
  // Skills this target gave to the hub; on a dry run, skills it would give.
  collected: CollectedSkill[]
  // New skills of this target that may still be copying; only an automatic run leaves them.
  waiting: WaitingSkill[]
}

export type TargetOutcome =
  | (OutcomeBase & { kind: 'planned' })
  | (OutcomeBase & { kind: 'applied'; result: ApplyResult })
  | { kind: 'home-missing'; targetId: string; home: string }

interface ReadyTarget extends AdoptInput {
  kind: 'ready'
  mcp?: McpTarget
  notices: AdapterNotice[]
  collected: CollectedSkill[]
  waiting: WaitingSkill[]
}

type PreparedTarget = ReadyTarget | { kind: 'home-missing'; targetId: string; home: string }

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

async function prepareTargets(
  loadedConfig: HubConfig,
  hubSkills: Skill[],
  { collected, waiting }: NewSkills,
  targets: Target[],
  context: HubContext,
): Promise<PreparedTarget[]> {
  const log = context.logger.child('sync')
  const config = enableCollected(loadedConfig, collected)
  const collectedSkills = collected.map(({ name, destination }) => ({
    name,
    dir: destination,
    origin: { kind: 'local' as const },
  }))
  const skills = [...hubSkills, ...collectedSkills]
  const pendingDirs = new Map(collected.map((skill) => [skill.destination, skill.source]))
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
    const mcp = prepareMcp(adapter, home, config.mcp, context)
    const notices = [
      ...(adapter.notices?.(targetContext) ?? []),
      ...shippedSkills.map((skill) => createShippedSkillNotice(skill.name, target.id)),
      ...mcp.notices,
    ]
    prepared.push({
      kind: 'ready',
      targetId: target.id,
      home,
      desired,
      mcp: mcp.target,
      notices,
      pendingDirs,
      collected: collected.filter((skill) => skill.targetId === target.id),
      waiting: waiting.filter((skill) => skill.targetId === target.id),
    })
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
  manifest: Manifest,
  context: HubContext,
): Promise<TargetOutcome[]> {
  const outcomes: TargetOutcome[] = []

  for (const target of prepared) {
    if (target.kind === 'home-missing') {
      outcomes.push(target)
      continue
    }

    const { targetId, home, desired, mcp, notices, collected, waiting } = target
    const adopted = await adoptSameFolders(target, manifest, context)
    const plan = await planTarget(targetId, home, desired, adopted, context, mcp)
    outcomes.push({ kind: 'planned', plan, notices, collected, waiting })
  }

  return outcomes
}

async function applyTargets(
  prepared: PreparedTarget[],
  initialManifest: Manifest,
  context: HubContext,
  options: SyncOptions,
): Promise<TargetOutcome[]> {
  let manifest = initialManifest
  const outcomes: TargetOutcome[] = []

  for (const target of prepared) {
    if (target.kind === 'home-missing') {
      outcomes.push(target)
      continue
    }

    const { targetId, home, desired, mcp, notices, collected, waiting } = target
    const adopted = await adoptSameFolders(target, manifest, context)
    const plan = await planTarget(targetId, home, desired, adopted, context, mcp)
    const applied = await applyPlan(plan, adopted, context, { ...options, mcp })
    manifest = applied.manifest
    outcomes.push({ kind: 'applied', plan, result: applied.result, notices, collected, waiting })
  }

  await removeOldBackups(join(context.hubDir, BACKUPS_DIR), KEPT_BACKUP_RUNS)

  return outcomes
}
