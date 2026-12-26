import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import type { Logger } from '../../platform/log/logger'
import { resolvePath } from '../../platform/paths'
import { addToWorkspace } from '../config/edit-config'
import type { HubConfig, Target } from '../config/load-config'
import type { HubContext } from '../context'
import {
  type AgentSkillFolder,
  groupNewFolders,
  haveSameContent,
  scanAgents,
} from '../skills/agent-folders'
import { copyFolder } from '../skills/copy-folder'
import type { Skill } from '../skills/skill'
import type { UnavailableSource } from '../sources/restore-sources'
import type { Manifest } from '../state/manifest'

// A skill the user installed into one agent, on its way to the hub.
export interface CollectedSkill {
  name: string
  targetId: string
  workspace: string
  // The folder in the agent home.
  source: string
  // The folder in the hub.
  destination: string
}

// A new skill an installer may still be writing, left for a later run.
export interface WaitingSkill {
  name: string
  targetId: string
}

export interface NewSkills {
  collected: CollectedSkill[]
  waiting: WaitingSkill[]
}

export interface CollectInput {
  config: HubConfig
  targets: Target[]
  hubSkills: Skill[]
  unavailableSources: UnavailableSource[]
  manifest: Manifest
  // Set for automatic runs: folders changed after this moment may still be copied by an installer.
  settledBefore?: Date
}

// Reads only. A name the hub already has is never collected: the hub's version stays, and
// planning reports the agent's folder when the two differ. All agents are compared, also those
// outside this run: when their folders differ, the user chooses and nothing is collected.
export async function findNewSkills(input: CollectInput, context: HubContext): Promise<NewSkills> {
  const { config, targets, hubSkills, unavailableSources, manifest, settledBefore } = input
  const [localDir] = config.sources.local
  if (!config.sync.collect || localDir === undefined) {
    return { collected: [], waiting: [] }
  }

  const log = context.logger.child('collect')
  // A folder with the name of a skill from that source would pass for a new skill, and the
  // hub's copy of it would replace the skill of the source for good.
  if (unavailableSources.length > 0) {
    log.info('new skills are not collected while a source is unavailable')
    return { collected: [], waiting: [] }
  }

  const hubSkillsDir = resolvePath(localDir, context.hubDir, context.environment)
  const hubNames = new Set(hubSkills.map((skill) => skill.name))
  const targetIds = new Set(targets.map((target) => target.id))
  const newFolders = groupNewFolders(await scanAgents(config, manifest, context), config)
  const collected: CollectedSkill[] = []
  const waiting: WaitingSkill[] = []

  for (const [name, folders] of newFolders) {
    const destination = join(hubSkillsDir, name)
    const isTaken = hubNames.has(name) || (await inspectPath(destination)).kind !== 'missing'
    const source = folders.find((folder) => targetIds.has(folder.targetId))
    if (isTaken || source === undefined) {
      continue
    }

    if (await isAnyStillChanging(folders, settledBefore, log)) {
      log.debug(`skill "${name}" changed a moment ago, left for the next sync`)
      waiting.push({ name, targetId: source.targetId })
      continue
    }

    if (!(await haveSameContent(folders, log))) {
      const owners = folders.map((folder) => folder.targetId).join(', ')
      log.warn(`skill "${name}" differs between ${owners}: not collected, each keeps its own`)
      continue
    }

    collected.push({
      name,
      targetId: source.targetId,
      workspace: source.workspace,
      source: source.path,
      destination,
    })
  }

  return { collected, waiting }
}

// Copies the skills into the hub and returns those that made it. One unreadable folder must
// not stop the whole sync.
export async function takeSkills(
  skills: CollectedSkill[],
  context: HubContext,
): Promise<CollectedSkill[]> {
  const log = context.logger.child('collect')
  const taken: CollectedSkill[] = []

  for (const skill of skills) {
    try {
      await copyFolder(skill.source, skill.destination)
    } catch (error) {
      log.warn(`skill ${skill.source} was not collected: ${String(error)}`)
      continue
    }

    log.info(`collect ${skill.source} -> ${skill.destination}`)
    await addToWorkspace(context, {
      workspace: skill.workspace,
      instructions: [],
      skills: [skill.name],
    })
    taken.push(skill)
  }

  return taken
}

// The same edit addToWorkspace makes in the file, so that a dry run sees it too.
export function enableCollected(config: HubConfig, collected: CollectedSkill[]): HubConfig {
  const workspaces = { ...config.workspaces }

  for (const { name, workspace: workspaceName } of collected) {
    const workspace = workspaces[workspaceName]
    if (workspace !== undefined && Array.isArray(workspace.skills)) {
      workspaces[workspaceName] = { ...workspace, skills: [...workspace.skills, name] }
    }
  }

  return { ...config, workspaces }
}

async function isAnyStillChanging(
  folders: AgentSkillFolder[],
  settledBefore: Date | undefined,
  log: Logger,
): Promise<boolean> {
  if (settledBefore === undefined) {
    return false
  }

  try {
    for (const folder of folders) {
      if ((await getLastChange(folder.path)) > settledBefore.getTime()) {
        return true
      }
    }
  } catch (error) {
    // Collecting is an extra: a folder that cannot be read must not stop the sync.
    log.warn(`cannot tell whether a skill is still changing: ${String(error)}`)
    return true
  }

  return false
}

// Copying a file keeps its modification time, but always sets the change time.
async function getLastChange(dir: string): Promise<number> {
  const names = await readdir(dir, { recursive: true })
  let lastChange = (await stat(dir)).ctimeMs

  for (const name of names) {
    const entry = await stat(join(dir, name)).catch(ignoreMissing)
    lastChange = Math.max(lastChange, entry?.ctimeMs ?? 0)
  }

  return lastChange
}
