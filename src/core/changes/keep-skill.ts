import { join } from 'node:path'
import { hashDirectory } from '../../platform/hash'
import { inspectPath } from '../../platform/links/inspect'
import { resolvePath } from '../../platform/paths'
import { addToWorkspace } from '../config/edit-config'
import type { HubContext } from '../context'
import { type AgentSkillFolder, scanAgents } from '../skills/agent-folders'
import { copyFolder } from '../skills/copy-folder'
import { getSkills, type HubSkills } from '../skills/get-skills'
import type { Skill } from '../skills/skill'
import { type BackedUpFolder, findOwnHubFolder, moveAgentFolders } from '../skills/skill-backups'
import {
  noLocalFolder,
  nothingToChoose,
  skillChoiceUnknown,
  skillUnknown,
} from '../skills/skill-errors'
import { canChooseContent, findSkillLibrary } from '../skills/skill-library'
import { readManifest } from '../state/manifest'
import { copyToBackup } from '../state/move-to-backup'
import { withSyncLock } from '../state/sync-lock'
import { type SyncAfterChange, syncAfterChange } from '../sync/sync-after-change'

const HUB_CHOICE = 'hub'

// One content of the skill the user can keep.
export interface SkillChoice {
  // "hub" or the id of a target that has it.
  from: string
  // Everyone with the same content, "hub" first.
  owners: string[]
  path: string
}

export interface KeptSkill {
  backups: BackedUpFolder[]
  sync: SyncAfterChange
}

interface SkillConflict {
  hubSkill?: Skill
  // Agents' own folders in this workspace. Links and the like stay out: the hub never takes them.
  folders: AgentSkillFolder[]
}

// Reads only.
export async function findSkillChoices(
  context: HubContext,
  workspace: string | undefined,
  name: string,
): Promise<SkillChoice[]> {
  return listSkillChoices(context, await getSkills(context, workspace), name)
}

export async function listSkillChoices(
  context: HubContext,
  state: HubSkills,
  name: string,
): Promise<SkillChoice[]> {
  const { hubSkill, folders } = await findConflict(context, state, name)
  const candidates = folders.map(({ targetId, path }) => ({ from: targetId, path }))
  if (hubSkill !== undefined) {
    candidates.unshift({ from: HUB_CHOICE, path: hubSkill.dir })
  }

  const choices = new Map<string, SkillChoice>()
  for (const { from, path } of candidates) {
    const hash = await hashDirectory(path)
    const known = choices.get(hash)
    if (known === undefined) {
      choices.set(hash, { from, owners: [from], path })
    } else {
      known.owners.push(from)
    }
  }

  return [...choices.values()]
}

// Every agent of the workspace gets the chosen content; the rest goes to backups.
export async function keepSkill(
  context: HubContext,
  workspace: string | undefined,
  name: string,
  from: string,
  now: Date,
): Promise<KeptSkill> {
  const backups = await chooseContent(context, workspace, name, from, now)

  return { backups, sync: await syncAfterChange(context, now) }
}

// Leaves the agents without the skill until the next sync links it.
export function chooseContent(
  context: HubContext,
  workspace: string | undefined,
  name: string,
  from: string,
  now: Date,
): Promise<BackedUpFolder[]> {
  return withSyncLock(context, async () => {
    const state = await getSkills(context, workspace)
    const { hubSkill, folders } = await findConflict(context, state, name)
    const chosenFolder = folders.find((folder) => folder.targetId === from)
    const isHubChosen = from === HUB_CHOICE && hubSkill !== undefined
    if (!isHubChosen && chosenFolder === undefined) {
      const known = folders.map((folder) => folder.targetId)
      throw skillChoiceUnknown(name, from, hubSkill === undefined ? known : [HUB_CHOICE, ...known])
    }

    const moved: BackedUpFolder[] = []
    if (!isHubChosen && chosenFolder !== undefined) {
      moved.push(...(await takeIntoHub(chosenFolder, state, hubSkill, context, now)))
    }
    moved.push(...(await moveAgentFolders(folders, context, now)))

    return moved
  })
}

async function findConflict(
  context: HubContext,
  state: HubSkills,
  name: string,
): Promise<SkillConflict> {
  const library = await findSkillLibrary(context, state)
  const skill = library.find((item) => item.name === name)
  if (skill === undefined) {
    throw skillUnknown(name)
  }
  if (!canChooseContent(skill)) {
    throw nothingToChoose(name)
  }

  const scans = await scanAgents(state.config, await readManifest(context.hubDir), context)
  const folders = scans
    .filter((scan) => scan.target.workspace === state.workspace)
    .flatMap((scan) => scan.folders)
    .filter((folder) => folder.name === name && folder.handsOff === undefined)

  return { hubSkill: skill.hubSkill, folders }
}

async function takeIntoHub(
  folder: AgentSkillFolder,
  state: HubSkills,
  hubSkill: Skill | undefined,
  context: HubContext,
  now: Date,
): Promise<BackedUpFolder[]> {
  const { hubDir, dir } = await findDestination(folder.name, state, hubSkill, context)
  const backups: BackedUpFolder[] = []

  const isTaken = (await inspectPath(dir)).kind !== 'missing'
  if (isTaken) {
    const backupPath = await copyToBackup(dir, { id: HUB_CHOICE, home: hubDir }, context, now)
    backups.push({ path: dir, backupPath })
  }

  await copyFolder(folder.path, dir)
  await addToWorkspace(context, {
    workspace: state.workspace,
    instructions: [],
    skills: [folder.name],
  })

  return backups
}

// A skill of a connected repository is not replaced: the user's own folder wins over it.
async function findDestination(
  name: string,
  { config }: HubSkills,
  hubSkill: Skill | undefined,
  context: HubContext,
): Promise<{ hubDir: string; dir: string }> {
  if (hubSkill?.origin.kind === 'local') {
    return findOwnHubFolder(hubSkill, context)
  }

  const [localDir] = config.sources.local
  if (localDir === undefined) {
    throw noLocalFolder(name)
  }

  const { hubDir } = context
  return { hubDir, dir: join(resolvePath(localDir, hubDir, context.environment), name) }
}
