import { realpath } from 'node:fs/promises'
import { inspectPath } from '../../platform/links/inspect'
import { isInsideDir } from '../../platform/paths'
import type { HubContext } from '../context'
import { moveToBackup } from '../state/move-to-backup'
import type { AgentSkillFolder } from './agent-folders'
import type { Skill } from './skill'
import { skillOutsideHub } from './skill-errors'

export interface BackedUpFolder {
  // Missing for the hub's own folder.
  targetId?: string
  path: string
  backupPath: string
}

// Real paths: the hub and the skill may be reached through links.
export interface HubFolder {
  hubDir: string
  dir: string
}

// A configured local source may live outside the hub; the CLI does not touch files there.
export async function findOwnHubFolder(skill: Skill, context: HubContext): Promise<HubFolder> {
  const hubDir = await realpath(context.hubDir)
  const dir = await realpath(skill.dir)
  if (!isInsideDir(hubDir, dir)) {
    throw skillOutsideHub(skill.name)
  }

  return { hubDir, dir }
}

export async function moveAgentFolders(
  folders: AgentSkillFolder[],
  context: HubContext,
  now: Date,
): Promise<BackedUpFolder[]> {
  const moved: BackedUpFolder[] = []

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
