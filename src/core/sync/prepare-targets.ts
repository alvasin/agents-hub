import type { AdapterNotice } from '../../adapters/agent-adapter'
import { getAdapter } from '../../adapters/registry'
import { type HubError, toExpectedError } from '../../platform/errors'
import type { HubConfig, Target } from '../config/load-config'
import type { HubContext } from '../context'
import { findAgentSkillFolders } from '../skills/agent-skills'
import type { Skill } from '../skills/skill'
import type { UnavailableSource } from '../sources/restore-sources'
import { hasHome, resolveTargetHome } from '../state/target-home'
import { type ResolvedWorkspace, resolveWorkspace } from '../workspaces/resolve-workspace'
import type { AdoptInput } from './adopt-folders'
import {
  type CollectedSkill,
  enableCollected,
  type NewSkills,
  type WaitingSkill,
} from './collect-skills'
import type { McpTarget } from './plan-mcp'
import { prepareMcp } from './prepare-mcp'

export interface TargetReport {
  notices: AdapterNotice[]
  // Skills this target gave to the hub; on a dry run, skills it would give.
  collected: CollectedSkill[]
  // New skills of this target that may still be copying; only an automatic run leaves them.
  waiting: WaitingSkill[]
}

export interface ReadyTarget extends AdoptInput, TargetReport {
  kind: 'ready'
  mcp?: McpTarget
  missingSourceDirs: string[]
}

// Nothing in the home of such a target was changed.
export type SkippedTarget =
  | { kind: 'home-missing'; targetId: string; home: string }
  | { kind: 'failed'; targetId: string; home: string; error: HubError }

export type PreparedTarget = ReadyTarget | SkippedTarget

// What is the same for every target of the run.
interface Preparation {
  config: HubConfig
  skills: Skill[]
  unavailableSources: UnavailableSource[]
  newSkills: NewSkills
  pendingDirs: Map<string, string>
  // Several targets often share a workspace, so it is resolved once.
  workspaces: Map<string, ResolvedWorkspace>
}

export const SKILL_BUILT_INTO_AGENT = 'SKILL_BUILT_INTO_AGENT'

export async function prepareTargets(
  loadedConfig: HubConfig,
  hubSkills: Skill[],
  unavailableSources: UnavailableSource[],
  newSkills: NewSkills,
  targets: Target[],
  context: HubContext,
): Promise<PreparedTarget[]> {
  const { collected } = newSkills
  const collectedSkills = collected.map(({ name, destination }) => ({
    name,
    dir: destination,
    origin: { kind: 'local' as const },
  }))
  const preparation: Preparation = {
    config: enableCollected(loadedConfig, collected),
    skills: [...hubSkills, ...collectedSkills],
    unavailableSources,
    newSkills,
    pendingDirs: new Map(collected.map((skill) => [skill.destination, skill.source])),
    workspaces: new Map(),
  }
  const prepared: PreparedTarget[] = []

  for (const target of targets) {
    const home = resolveTargetHome(target.home, getAdapter(target.agent), context)
    try {
      prepared.push(await prepareTarget(target, home, preparation, context))
    } catch (error) {
      prepared.push({ kind: 'failed', targetId: target.id, home, error: toExpectedError(error) })
    }
  }

  return prepared
}

async function prepareTarget(
  target: Target,
  home: string,
  preparation: Preparation,
  context: HubContext,
): Promise<PreparedTarget> {
  const { config, unavailableSources, newSkills, pendingDirs } = preparation
  const log = context.logger.child('sync')
  const adapter = getAdapter(target.agent)

  // Creating a missing home would fake an install, so the target is skipped.
  if (!(await hasHome(home))) {
    log.warn(`target "${target.id}" skipped: ${home} does not exist`)
    return { kind: 'home-missing', targetId: target.id, home }
  }

  const workspace = await getWorkspace(target.workspace, preparation, context)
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
    configuredAgents: config.targets.map((configured) => configured.agent),
    isAutoSync: config.sync.auto,
  }
  const desired = adapter.desiredState(targetContext)
  const mcp = prepareMcp(adapter, home, config.mcp, context)
  const notices = [
    ...(adapter.notices?.(targetContext) ?? []),
    ...shippedSkills.map((skill) => createShippedSkillNotice(skill.name, target.id)),
    ...mcp.notices,
  ]

  return {
    kind: 'ready',
    targetId: target.id,
    home,
    desired,
    mcp: mcp.target,
    missingSourceDirs: unavailableSources
      .filter((source) => !source.hasCopy)
      .map((source) => source.dir),
    notices,
    pendingDirs,
    collected: newSkills.collected.filter((skill) => skill.targetId === target.id),
    waiting: newSkills.waiting.filter((skill) => skill.targetId === target.id),
  }
}

function createShippedSkillNotice(name: string, targetId: string): AdapterNotice {
  return {
    code: SKILL_BUILT_INTO_AGENT,
    message: `skill "${name}" is not linked into ${targetId}: the agent ships its own`,
  }
}

async function getWorkspace(
  name: string,
  { config, skills, unavailableSources, workspaces }: Preparation,
  context: HubContext,
): Promise<ResolvedWorkspace> {
  const cached = workspaces.get(name)
  if (cached !== undefined) {
    return cached
  }

  // The config loader has already checked that every target's workspace exists.
  const workspace = config.workspaces[name]
  if (workspace === undefined) {
    throw new Error(`workspace "${name}" is missing from a validated config`)
  }

  const areSkillsIncomplete = unavailableSources.length > 0
  const resolved = await resolveWorkspace(name, workspace, skills, context, areSkillsIncomplete)
  workspaces.set(name, resolved)

  return resolved
}
