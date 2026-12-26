import type { HubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { readManifest } from '../state/manifest'
import {
  type AgentSkillFolder,
  type AgentSkillScan,
  groupNewFolders,
  type HandsOffReason,
  haveSameContent,
  isExcluded,
  scanAgents,
} from './agent-folders'
import type { HubSkills } from './get-skills'
import { hasSameContent } from './same-content'
import type { Skill } from './skill'
import { isSkillEnabled } from './skill-selector'

export type SkillGroup = 'shared' | 'agent-only' | 'different-content' | 'disabled'

// Why an agent does not use the hub's skill.
export type AgentCopyReason =
  | HandsOffReason
  // The next sync collects it and shares it with every agent.
  | 'new'
  | 'different-content'
  | 'user-modified'
  // The hub's skill is disabled, and the agent still has a folder of its own.
  | 'own-copy'
  | 'excluded'
  | 'collect-off'

export interface AgentCopy {
  targetId: string
  // Missing when the agent keeps the skill among those it ships.
  path?: string
  reason: AgentCopyReason
}

export interface LibrarySkill {
  name: string
  group: SkillGroup
  // Missing when only agents have the skill.
  hubSkill?: Skill
  // The repository of the skill does not answer; the version downloaded earlier is in use.
  isSourceUnavailable: boolean
  // Agents that use something else than the hub's skill.
  copies: AgentCopy[]
}

// Whether the user can pick one content for every agent. A disabled skill has to be enabled first.
export function canChooseContent({ group, copies }: LibrarySkill): boolean {
  const hasOwnContent = copies.some(
    (copy) => copy.reason === 'different-content' || copy.reason === 'user-modified',
  )

  return group !== 'disabled' && hasOwnContent
}

// The one place that decides where a skill belongs and why. Covers the hub's skills and the
// agents of one workspace; reads only.
export async function findSkillLibrary(
  context: HubContext,
  state: HubSkills,
): Promise<LibrarySkill[]> {
  const { config, workspace, skills } = state
  const scans = await scanAgents(config, await readManifest(context.hubDir), context)
  const ownScans = scans.filter((scan) => scan.target.workspace === workspace)
  const library: LibrarySkill[] = []

  for (const skill of skills) {
    library.push(await describeHubSkill(skill, state, ownScans, context))
  }

  const hubNames = new Set(skills.map((skill) => skill.name))
  const agentFolders = ownScans
    .flatMap((scan) => scan.folders)
    .filter((folder) => !hubNames.has(folder.name))
  const differingNames = await findDifferingNames(scans, config, context)
  for (const name of new Set(agentFolders.map((folder) => folder.name))) {
    const folders = agentFolders.filter((folder) => folder.name === name)
    library.push(describeAgentSkill(name, folders, config, differingNames.has(name)))
  }

  return library
}

async function describeHubSkill(
  skill: Skill,
  state: HubSkills,
  scans: AgentSkillScan[],
  context: HubContext,
): Promise<LibrarySkill> {
  const { name } = skill
  const isEnabled = isSkillEnabled(state.selector, name)
  const copies: AgentCopy[] = []

  for (const { target, folders, shippedNames } of scans) {
    const folder = folders.find((candidate) => candidate.name === name)
    if (isEnabled && shippedNames.has(name)) {
      copies.push({ targetId: target.id, path: folder?.path, reason: 'built-in' })
      continue
    }

    if (folder === undefined) {
      continue
    }

    const reason = isEnabled
      ? await findDifference(folder, skill, context)
      : (folder.handsOff ?? 'own-copy')
    if (reason !== undefined) {
      copies.push({ targetId: target.id, path: folder.path, reason })
    }
  }

  const { origin } = skill
  const isSourceUnavailable =
    origin.kind === 'remote' && state.unavailableSources.some(({ id }) => id === origin.source)

  return {
    name,
    group: chooseHubGroup(isEnabled, copies),
    hubSkill: skill,
    isSourceUnavailable,
    copies,
  }
}

function chooseHubGroup(isEnabled: boolean, copies: AgentCopy[]): SkillGroup {
  if (!isEnabled) {
    return 'disabled'
  }

  const hasDifferentContent = copies.some((copy) => copy.reason === 'different-content')

  return hasDifferentContent ? 'different-content' : 'shared'
}

// Undefined when the next sync replaces the folder with a link.
async function findDifference(
  folder: AgentSkillFolder,
  skill: Skill,
  context: HubContext,
): Promise<AgentCopyReason | undefined> {
  if (folder.record === 'adopted') {
    return undefined
  }

  const log = context.logger.child('skills')
  const isBrokenLink = folder.handsOff === 'broken-link'
  if (!isBrokenLink && (await hasSameContent(folder.path, skill.dir, log))) {
    return describeSameContent(folder)
  }

  return folder.handsOff ?? 'different-content'
}

function describeAgentSkill(
  name: string,
  folders: AgentSkillFolder[],
  config: HubConfig,
  isDiffering: boolean,
): LibrarySkill {
  const copies = folders.map((folder) => ({
    targetId: folder.targetId,
    path: folder.path,
    reason: findOwnReason(folder, config, isDiffering),
  }))
  const hasDifferentContent = copies.some((copy) => copy.reason === 'different-content')

  return {
    name,
    group: hasDifferentContent ? 'different-content' : 'agent-only',
    isSourceUnavailable: false,
    copies,
  }
}

function findOwnReason(
  folder: AgentSkillFolder,
  config: HubConfig,
  isDiffering: boolean,
): AgentCopyReason {
  if (folder.handsOff !== undefined) {
    return folder.handsOff
  }
  if (folder.record === 'replaced') {
    return 'user-modified'
  }
  if (isExcluded(config.workspaces[folder.workspace]?.skills, folder.name)) {
    return 'excluded'
  }
  if (isDiffering) {
    return 'different-content'
  }

  const isCollecting = config.sync.collect && config.sources.local.length > 0
  return isCollecting ? 'new' : 'collect-off'
}

// All agents of the hub count, as they do when sync collects skills.
async function findDifferingNames(
  scans: AgentSkillScan[],
  config: HubConfig,
  context: HubContext,
): Promise<Set<string>> {
  const names = new Set<string>()

  for (const [name, folders] of groupNewFolders(scans, config)) {
    if (!(await haveSameContent(folders, context.logger.child('skills')))) {
      names.add(name)
    }
  }

  return names
}

// Sync takes over a plain folder. It leaves links alone, and also a folder put in place of the
// hub's own entry, even when the content is the same.
function describeSameContent(folder: AgentSkillFolder): AgentCopyReason | undefined {
  if (folder.handsOff === 'link') {
    return 'link'
  }

  return folder.record === 'replaced' ? 'user-modified' : undefined
}
