import { isAutosyncOn } from '../autosync/autosync-state'
import { duplicateTarget } from '../config/config-errors'
import { addTarget } from '../config/edit-config'
import { type HubConfig, loadHubConfig, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { importAgents } from '../import/import-agents'
import type { ImportPlan } from '../import/import-plan'
import { pickInstructions, planImport } from '../import/plan-import'
import { hasGitRepository, installSyncHooks } from '../init/git-hooks'
import { chooseContent, listSkillChoices, type SkillChoice } from '../skills/keep-skill'
import { getSkills } from '../skills/manage-skills'
import type { BackedUpFolder } from '../skills/skill-backups'
import {
  type AgentCopyReason,
  canChooseContent,
  findSkillLibrary,
  type LibrarySkill,
} from '../skills/skill-library'
import { readManifest } from '../state/manifest'
import { syncHub, type TargetOutcome } from '../sync/sync-hub'

export interface SkillQuestion {
  name: string
  choices: SkillChoice[]
}

export interface ConnectionPlan {
  // Skills of the hub the agent gets.
  receivedCount: number
  // The agent's own skills that every agent gets.
  sharedNames: string[]
  // Skills with different content: the user chooses one before connecting.
  questions: SkillQuestion[]
  // The agent's own skills that stay as they are.
  leftSkills: { name: string; reason: AgentCopyReason }[]
  instructions: ImportPlan
}

export interface ConnectOptions {
  agentId: string
  workspace: string
  // Skill name -> "hub" or the target whose content every agent gets.
  keptSkills: ReadonlyMap<string, string>
  now: Date
}

export interface Connection {
  backups: BackedUpFolder[]
  outcomes: TargetOutcome[]
}

// Reads only: the agent is added to the config in memory.
export async function planConnection(
  context: HubContext,
  agentId: string,
  workspace: string,
): Promise<ConnectionPlan> {
  const saved = await getSkills(context, workspace)
  checkNotConnected(saved.config, agentId)

  const target = { id: agentId, agent: agentId, workspace, options: {}, layer: 'shared' as const }
  const config = { ...saved.config, targets: [...saved.config.targets, target] }
  const state = { ...saved, config }
  const library = await findSkillLibrary(context, state)
  const plan: ConnectionPlan = {
    receivedCount: 0,
    sharedNames: [],
    questions: [],
    leftSkills: [],
    instructions: pickInstructions(
      await planImport(
        context,
        config,
        state.skills,
        [target],
        await readManifest(context.hubDir),
        new Map(),
      ),
    ),
  }

  for (const skill of library) {
    const { name } = skill
    const reason = skill.copies.find((copy) => copy.targetId === agentId)?.reason
    if (reason === undefined) {
      plan.receivedCount += isSharedByHub(skill) ? 1 : 0
      continue
    }
    if (reason === 'new') {
      plan.sharedNames.push(name)
      continue
    }

    const isDifferent = reason === 'different-content' && canChooseContent(skill)
    const choices = isDifferent ? await listSkillChoices(context, state, name) : []
    if (choices.length > 1) {
      plan.questions.push({ name, choices })
    } else {
      plan.leftSkills.push({ name, reason })
    }
  }

  return plan
}

export async function connectAgent(
  context: HubContext,
  options: ConnectOptions,
): Promise<Connection> {
  const { agentId, workspace, keptSkills, now } = options
  const config = await loadHubConfig(context)
  checkNotConnected(config, agentId)

  await addTarget(context, { agent: agentId, workspace })
  // Disconnecting the last agent removes the hooks.
  const shouldHaveHooks = await isAutosyncOn(config, context)
  if (shouldHaveHooks && (await hasGitRepository(context.hubDir))) {
    await installSyncHooks(context.hubDir)
  }

  await importAgents(context, {
    dryRun: false,
    targetIds: [agentId],
    isInstructionsOnly: true,
    now,
  })

  const backups: BackedUpFolder[] = []
  for (const [name, from] of keptSkills) {
    backups.push(...(await chooseContent(context, workspace, name, from, now)))
  }

  const outcomes = await syncHub(context, { dryRun: false, targetIds: [], now })

  return { backups, outcomes }
}

function checkNotConnected(config: HubConfig, agentId: string): void {
  if (config.targets.some((target) => target.id === agentId)) {
    throw duplicateTarget(agentId, SHARED_CONFIG_FILE)
  }
}

function isSharedByHub({ hubSkill, group }: LibrarySkill): boolean {
  return hubSkill !== undefined && group !== 'disabled'
}
