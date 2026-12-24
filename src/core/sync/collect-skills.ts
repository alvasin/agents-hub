import { cp, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAdapter } from '../../adapters/registry'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import { resolvePath } from '../../platform/paths'
import type { SkillSelector } from '../config/config-schema'
import { addToWorkspace } from '../config/edit-config'
import type { HubConfig, Target } from '../config/load-config'
import type { HubContext } from '../context'
import { findAgentSkillFolders } from '../skills/agent-skills'
import { SKILL_FILE } from '../skills/find-skills'
import type { Skill } from '../skills/skill'
import type { Manifest } from './manifest'
import { isLeftToAgent, isRecorded } from './manifest-updates'
import { isStoredInHub, resolveTargetHome } from './target-home'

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

export interface CollectInput {
  config: HubConfig
  targets: Target[]
  hubSkills: Skill[]
  manifest: Manifest
  // Set for automatic runs: folders changed after this moment may still be copied by an installer.
  settledBefore?: Date
}

interface SkillCandidate {
  name: string
  source: string
}

// Another tool updates these folders in place, or they hold secrets that must not get into
// the hub's git repository.
const LEFT_TO_USER = ['.git', '.env']

// Reads only. A name the hub already has is never collected: the hub's version stays, and
// planning reports the agent's folder when the two differ.
export async function findNewSkills(
  input: CollectInput,
  context: HubContext,
): Promise<CollectedSkill[]> {
  const { config, targets, hubSkills } = input
  const [localDir] = config.sources.local
  if (!config.sync.collect || localDir === undefined) {
    return []
  }

  const hubSkillsDir = resolvePath(localDir, context.hubDir, context.environment)
  const takenNames = new Set(hubSkills.map((skill) => skill.name))
  const collected: CollectedSkill[] = []

  for (const target of targets) {
    for (const { name, source } of await findCandidates(target, input, context)) {
      const destination = join(hubSkillsDir, name)
      const isTaken = takenNames.has(name) || (await inspectPath(destination)).kind !== 'missing'
      if (isTaken) {
        continue
      }

      takenNames.add(name)
      collected.push({
        name,
        targetId: target.id,
        workspace: target.workspace,
        source,
        destination,
      })
    }
  }

  return collected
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
      await copyIntoHub(skill)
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

// Collecting is an extra: a home that cannot be read must not stop the sync.
async function findCandidates(
  target: Target,
  input: CollectInput,
  context: HubContext,
): Promise<SkillCandidate[]> {
  const log = context.logger.child('collect')
  const adapter = getAdapter(target.agent)
  const home = resolveTargetHome(target.home, adapter, context)
  const skillsDir = join(home, adapter.importLayout.skillsDir)

  try {
    const hasSkillsDir = (await inspectPath(skillsDir)).kind !== 'missing'
    if (!hasSkillsDir || (await isStoredInHub(skillsDir, context))) {
      return []
    }

    const isOwned = await createOwnershipCheck(target, home, input, context)
    const candidates: SkillCandidate[] = []
    for (const name of await readdir(skillsDir)) {
      const source = join(skillsDir, name)
      if (isOwned(name, source) || !(await isUserSkill(source))) {
        continue
      }

      if (await isStillChanging(source, input.settledBefore)) {
        log.debug(`${source} changed a moment ago, left for the next sync`)
        continue
      }

      candidates.push({ name, source })
    }

    return candidates
  } catch (error) {
    log.warn(`skills in ${skillsDir} were not collected: ${String(error)}`)
    return []
  }
}

// Tells whether a folder already has an owner: the hub, the agent itself or the user's choice.
async function createOwnershipCheck(
  target: Target,
  home: string,
  { config, manifest }: CollectInput,
  context: HubContext,
): Promise<(name: string, path: string) => boolean> {
  const { isSamePath } = context.os
  const adapter = getAdapter(target.agent)
  const shippedDirs = (adapter.importLayout.agentSkillsDirs ?? []).map((dir) => join(home, dir))
  const shippedSkills = await findAgentSkillFolders(home, adapter, context.logger.child('collect'))
  const shippedNames = new Set(shippedSkills.map((skill) => skill.name))
  const selector = config.workspaces[target.workspace]?.skills

  return (name, path) => {
    // The hub does not look for skills in such folders either.
    const isIgnored = name.startsWith('.') || name.startsWith('_')
    const isShipped =
      shippedNames.has(name) || shippedDirs.some((shippedDir) => isSamePath(shippedDir, path))
    const isManaged = isRecorded(manifest, target.id, home, path, isSamePath)
    const isLeft = isLeftToAgent(manifest, target.id, path, isSamePath)

    return isIgnored || isShipped || isManaged || isLeft || isExcluded(selector, name)
  }
}

function isExcluded(selector: SkillSelector | undefined, name: string): boolean {
  if (selector === undefined || selector === '*' || Array.isArray(selector)) {
    return false
  }

  return selector.exclude.includes(name)
}

// A link belongs to whoever made it, for example to the skills installer that keeps updating
// its target, so only real folders are taken.
async function isUserSkill(path: string): Promise<boolean> {
  if ((await inspectPath(path)).kind !== 'directory') {
    return false
  }

  const names = await readdir(path)

  return names.includes(SKILL_FILE) && !LEFT_TO_USER.some((name) => names.includes(name))
}

async function isStillChanging(dir: string, settledBefore: Date | undefined): Promise<boolean> {
  if (settledBefore === undefined) {
    return false
  }

  return (await getLastChange(dir)) > settledBefore.getTime()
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

// An interrupted copy must not look like a skill of the hub, so the folder gets its name last.
async function copyIntoHub(skill: CollectedSkill): Promise<void> {
  const hubSkillsDir = dirname(skill.destination)
  const partialDir = join(hubSkillsDir, `.collecting-${skill.name}`)

  await mkdir(hubSkillsDir, { recursive: true })
  await rm(partialDir, { recursive: true, force: true })

  try {
    await cp(skill.source, partialDir, { recursive: true, dereference: true })
    await rename(partialDir, skill.destination)
  } catch (error) {
    await rm(partialDir, { recursive: true, force: true })
    throw error
  }
}
