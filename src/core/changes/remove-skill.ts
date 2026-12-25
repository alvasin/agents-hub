import { forgetSkill, setBuiltinSkills, setSourceSkills } from '../config/edit-config'
import type { HubContext } from '../context'
import { type AgentSkillFolder, scanAgents } from '../skills/agent-folders'
import { getSkills, type HubSkills } from '../skills/get-skills'
import { findSourceSkills } from '../skills/hub-skills'
import type { Skill } from '../skills/skill'
import {
  type BackedUpFolder,
  findOwnHubFolder,
  type HubFolder,
  moveAgentFolders,
} from '../skills/skill-backups'
import { removalNotConfirmed, skillUnknown, sourceWouldBeEmpty } from '../skills/skill-errors'
import { describeSource } from '../sources/restore-sources'
import { readManifest } from '../state/manifest'
import { moveToBackup } from '../state/move-to-backup'
import { withSyncLock } from '../state/sync-lock'
import { type SyncAfterChange, syncAfterChange } from '../sync/sync-after-change'

// How the skill leaves the hub, checked before anything changes.
type HubRemoval =
  | ({ kind: 'local' } & HubFolder)
  | { kind: 'builtin'; remaining: string[] }
  | { kind: 'remote'; sourceIndex: number; remaining: string[] }

export interface SkillRemovalPlan {
  skill: Skill
  hubRemoval: HubRemoval
  // Agents' own folders with this name. The next sync would bring them back as a new skill,
  // so they go to backups too.
  ownFolders: AgentSkillFolder[]
  // Links, clones and the like: sync does not collect them, so they stay with the agent.
  leftFolders: AgentSkillFolder[]
  needsConfirmation: boolean
}

export interface SkillRemoval {
  backups: BackedUpFolder[]
  leftFolders: AgentSkillFolder[]
  sync: SyncAfterChange
}

// Reads only.
export async function planSkillRemoval(
  context: HubContext,
  workspace: string | undefined,
  name: string,
): Promise<SkillRemovalPlan> {
  const state = await getSkills(context, workspace)
  const skill = state.skills.find((item) => item.name === name)
  if (skill === undefined) {
    throw skillUnknown(name)
  }

  const hubRemoval = await planHubRemoval(context, state, skill)
  const scans = await scanAgents(state.config, await readManifest(context.hubDir), context)
  const folders = scans.flatMap((scan) => scan.folders).filter((folder) => folder.name === name)
  const ownFolders = folders.filter((folder) => folder.handsOff === undefined)
  const leftFolders = folders.filter((folder) => folder.handsOff !== undefined)
  const needsConfirmation = hubRemoval.kind === 'local' || ownFolders.length > 0

  return { skill, hubRemoval, ownFolders, leftFolders, needsConfirmation }
}

export async function removeSkill(
  context: HubContext,
  workspace: string | undefined,
  name: string,
  now: Date,
  options: { isConfirmed: boolean },
): Promise<SkillRemoval> {
  const { backups, leftFolders } = await withSyncLock(context, async () => {
    const plan = await planSkillRemoval(context, workspace, name)
    if (plan.needsConfirmation && !options.isConfirmed) {
      throw removalNotConfirmed(
        name,
        plan.ownFolders.map((folder) => folder.targetId),
      )
    }

    // The hub goes last: if a folder is locked, the skill is still there for every agent.
    const moved = await moveAgentFolders(plan.ownFolders, context, now)
    moved.push(...(await removeFromHub(plan.hubRemoval, context, now)))
    await forgetSkill(context, name)

    return { backups: moved, leftFolders: plan.leftFolders }
  })

  return { backups, leftFolders, sync: await syncAfterChange(context, now) }
}

async function planHubRemoval(
  context: HubContext,
  state: HubSkills,
  skill: Skill,
): Promise<HubRemoval> {
  switch (skill.origin.kind) {
    case 'local':
      return { kind: 'local', ...(await findOwnHubFolder(skill, context)) }
    case 'builtin': {
      const { builtin } = state.config.sources
      return { kind: 'builtin', remaining: builtin.filter((name) => name !== skill.name) }
    }
    case 'remote':
      return planSourceRemoval(context, state, skill.origin.source, skill.name)
  }
}

async function planSourceRemoval(
  context: HubContext,
  state: HubSkills,
  sourceId: string,
  name: string,
): Promise<HubRemoval> {
  const sourceIndex = state.config.sources.remote.findIndex(
    (source) => describeSource(source).id === sourceId,
  )
  const source = state.sources.find((item) => item.id === sourceId)
  if (source === undefined || sourceIndex < 0) {
    throw skillUnknown(name)
  }

  const available =
    source.source.skills ??
    (await findSourceSkills(source, context.logger.child('skills'))).map((item) => item.name)
  const remaining = available.filter((item) => item !== name)
  if (remaining.length === 0) {
    throw sourceWouldBeEmpty(sourceId)
  }

  return { kind: 'remote', sourceIndex, remaining }
}

async function removeFromHub(
  removal: HubRemoval,
  context: HubContext,
  now: Date,
): Promise<BackedUpFolder[]> {
  switch (removal.kind) {
    case 'local': {
      const { dir, hubDir } = removal
      const backupPath = await moveToBackup(dir, { id: 'hub', home: hubDir }, context, now)
      return [{ path: dir, backupPath }]
    }
    case 'builtin':
      await setBuiltinSkills(context, removal.remaining)
      return []
    case 'remote':
      await setSourceSkills(context, removal.sourceIndex, removal.remaining)
      return []
  }
}
