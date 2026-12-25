import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getAdapter } from '../../adapters/registry'
import { hashDirectory } from '../../platform/hash'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import type { Logger } from '../../platform/log/logger'
import type { SkillSelector } from '../config/config-schema'
import type { HubConfig, Target } from '../config/load-config'
import type { HubContext } from '../context'
import type { Manifest, ManifestEntry } from '../state/manifest'
import { findRecordedEntry } from '../state/manifest-updates'
import { isStoredInHub, resolveTargetHome } from '../state/target-home'
import { findAgentSkillFolders } from './agent-skills'
import { SKILL_FILE } from './find-skills'
import { findKeptOutReason, type KeptOutReason } from './kept-out'
import { hasSameContent } from './same-content'

// Why the hub never takes or removes a skill folder of an agent.
export type HandsOffReason = KeptOutReason | 'broken-link' | 'built-in'

// How the manifest knows the folder. "replaced": the user put it where the hub had its own entry.
export type FolderRecord = 'none' | 'adopted' | 'replaced'

// A skill in the agent's skills folder that is not the hub's link or copy.
export interface AgentSkillFolder {
  name: string
  path: string
  targetId: string
  home: string
  workspace: string
  record: FolderRecord
  handsOff?: HandsOffReason
}

export interface AgentSkillScan {
  target: Target
  folders: AgentSkillFolder[]
  // Skills the agent ships itself; the hub's skill with such a name is not linked there.
  shippedNames: Set<string>
}

// Reads only. An agent whose folders cannot be read is reported and left out.
export async function scanAgents(
  config: HubConfig,
  manifest: Manifest,
  context: HubContext,
): Promise<AgentSkillScan[]> {
  const scans: AgentSkillScan[] = []

  for (const target of config.targets) {
    try {
      scans.push(await scanAgent(target, manifest, context))
    } catch (error) {
      const log = context.logger.child('skills')
      log.warn(`skills of ${target.id} cannot be read: ${String(error)}`)
    }
  }

  return scans
}

// Skills sync can collect, by name: new, not kept out and not excluded in the workspace.
export function groupNewFolders(
  scans: AgentSkillScan[],
  config: HubConfig,
): Map<string, AgentSkillFolder[]> {
  const foldersByName = new Map<string, AgentSkillFolder[]>()

  for (const folder of scans.flatMap((scan) => scan.folders)) {
    const isNew = folder.record === 'none' && folder.handsOff === undefined
    if (!isNew || isExcluded(config.workspaces[folder.workspace]?.skills, folder.name)) {
      continue
    }

    foldersByName.set(folder.name, [...(foldersByName.get(folder.name) ?? []), folder])
  }

  return foldersByName
}

export async function haveSameContent(
  folders: AgentSkillFolder[],
  logger: Logger,
): Promise<boolean> {
  const [first, ...others] = folders
  if (first === undefined) {
    return true
  }

  for (const other of others) {
    if (!(await hasSameContent(first.path, other.path, logger))) {
      return false
    }
  }

  return true
}

export function isExcluded(selector: SkillSelector | undefined, name: string): boolean {
  if (selector === undefined || selector === '*' || Array.isArray(selector)) {
    return false
  }

  return selector.exclude.includes(name)
}

async function scanAgent(
  target: Target,
  manifest: Manifest,
  context: HubContext,
): Promise<AgentSkillScan> {
  const { isSamePath } = context.os
  const adapter = getAdapter(target.agent)
  const home = resolveTargetHome(target.home, adapter, context)
  const shippedSkills = await findAgentSkillFolders(home, adapter, context.logger.child('skills'))
  const shippedNames = new Set(shippedSkills.map((skill) => skill.name))
  const shippedDirs = (adapter.importLayout.agentSkillsDirs ?? []).map((dir) => join(home, dir))
  const scan: AgentSkillScan = { target, folders: [], shippedNames }

  const skillsDir = join(home, adapter.importLayout.skillsDir)
  const hasSkillsDir = (await stat(skillsDir).catch(ignoreMissing)) !== undefined
  if (!hasSkillsDir || (await isStoredInHub(skillsDir, context))) {
    return scan
  }

  for (const name of await readdir(skillsDir)) {
    const path = join(skillsDir, name)
    // The hub does not look for skills in such folders either.
    const isIgnored = name.startsWith('.') || name.startsWith('_')
    const isShippedDir = shippedDirs.some((dir) => isSamePath(dir, path))
    if (isIgnored || isShippedDir || !(await isSkillPath(path))) {
      continue
    }

    const recorded = findRecordedEntry(manifest, target.id, home, path, isSamePath)
    if (await isPlacedByHub(path, recorded, context)) {
      continue
    }

    const handsOff = shippedNames.has(name) ? 'built-in' : await findHandsOffReason(path)
    scan.folders.push({
      name,
      path,
      targetId: target.id,
      home,
      workspace: target.workspace,
      record: describeRecord(recorded),
      ...(handsOff === undefined ? {} : { handsOff }),
    })
  }

  return scan
}

// A broken link counts: the agent has an entry with this name, although nothing is behind it.
async function isSkillPath(path: string): Promise<boolean> {
  const state = await inspectPath(path)
  if (state.kind === 'missing' || state.kind === 'file') {
    return false
  }

  if (state.kind === 'link' && state.isBroken) {
    return true
  }

  // A link may lead to a file.
  const isFolder = (await stat(path)).isDirectory()

  return isFolder && (await readdir(path)).includes(SKILL_FILE)
}

async function isPlacedByHub(
  path: string,
  recorded: ManifestEntry | undefined,
  context: HubContext,
): Promise<boolean> {
  const state = await inspectPath(path)

  if (state.kind === 'link') {
    const isRecordedLink =
      recorded?.kind === 'link' && context.os.isSamePath(state.target, recorded.target)

    return isRecordedLink || (!state.isBroken && (await isStoredInHub(path, context)))
  }

  return recorded?.kind === 'copy' && (await hashDirectory(path)) === recorded.hash
}

async function findHandsOffReason(path: string): Promise<HandsOffReason | undefined> {
  const state = await inspectPath(path)
  if (state.kind === 'link' && state.isBroken) {
    return 'broken-link'
  }

  return findKeptOutReason(path)
}

function describeRecord(recorded: ManifestEntry | undefined): FolderRecord {
  if (recorded === undefined) {
    return 'none'
  }

  return recorded.kind === 'adopted' ? 'adopted' : 'replaced'
}
