import { realpath } from 'node:fs/promises'
import { inspectPath } from '../../platform/links/inspect'
import { isInsideDir } from '../../platform/paths'
import { forgetSkill, setBuiltinSkills, setSourceSkills } from '../config/edit-config'
import type { HubContext } from '../context'
import { describeSource } from '../sources/restore-sources'
import { readManifest } from '../sync/manifest'
import { moveToBackup } from '../sync/move-to-backup'
import { syncHub, type TargetOutcome } from '../sync/sync-hub'
import { withSyncLock } from '../sync/sync-lock'
import { type AgentSkillFolder, scanAgents } from './agent-folders'
import { findSourceSkills } from './hub-skills'
import { getSkills, type HubSkills } from './manage-skills'
import type { Skill } from './skill'
import {
  removalNotConfirmed,
  skillOutsideHub,
  skillUnknown,
  sourceWouldBeEmpty,
} from './skill-errors'

// How the skill leaves the hub, checked before anything changes.
type HubRemoval =
  | { kind: 'local'; hubDir: string; dir: string }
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

export interface RemovedFolder {
  // Missing for the hub's own folder.
  targetId?: string
  path: string
  backupPath: string
}

export interface SkillRemoval {
  backups: RemovedFolder[]
  leftFolders: AgentSkillFolder[]
  outcomes: TargetOutcome[]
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
    const moved = await moveOwnFolders(plan.ownFolders, context, now)
    moved.push(...(await removeFromHub(plan.hubRemoval, context, now)))
    await forgetSkill(context, name)

    return { backups: moved, leftFolders: plan.leftFolders }
  })
  const outcomes = await syncHub(context, { dryRun: false, targetIds: [], now })

  return { backups, leftFolders, outcomes }
}

async function planHubRemoval(
  context: HubContext,
  state: HubSkills,
  skill: Skill,
): Promise<HubRemoval> {
  switch (skill.origin.kind) {
    case 'local': {
      const hubDir = await realpath(context.hubDir)
      const dir = await realpath(skill.dir)
      if (!isInsideDir(hubDir, dir)) {
        throw skillOutsideHub(skill.name)
      }

      return { kind: 'local', hubDir, dir }
    }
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

async function moveOwnFolders(
  folders: AgentSkillFolder[],
  context: HubContext,
  now: Date,
): Promise<RemovedFolder[]> {
  const moved: RemovedFolder[] = []

  for (const { path, targetId, home } of folders) {
    // Two agents may share one skills folder through a link.
    const isAlreadyMoved = (await inspectPath(path)).kind === 'missing'
    if (isAlreadyMoved) {
      continue
    }

    const backupPath = await moveToBackup(path, { id: targetId, home }, context, now)
    moved.push({ targetId, path, backupPath })
  }

  return moved
}

async function removeFromHub(
  removal: HubRemoval,
  context: HubContext,
  now: Date,
): Promise<RemovedFolder[]> {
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
