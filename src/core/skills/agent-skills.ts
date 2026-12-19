import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { getAdapter } from '../../adapters/registry'
import { inspectPath } from '../../platform/links/inspect'
import { resolvePath } from '../../platform/paths'
import { setWorkspaceSkills } from '../config/edit-config'
import type { HubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { syncHub, type TargetOutcome } from '../sync/sync-hub'
import { hasHome, resolveTargetHome } from '../sync/target-home'
import { findSkillFolders } from './find-skills'
import { getSkills, isSkillEnabled, updateSelector } from './manage-skills'
import type { SkillFolder } from './skill'
import { agentSkillAmbiguous, agentSkillUnknown, skillExists } from './skill-errors'

// A skill the agent ships or syncs itself, e.g. Codex .system skills. Not to be confused with
// the hub's own built-in skills (sources.builtin), which the hub gives to every agent.
export interface AgentSkill extends SkillFolder {
  targetId: string
  agent: string
}

export async function findAgentSkills(
  context: HubContext,
  config: HubConfig,
): Promise<AgentSkill[]> {
  const log = context.logger.child('skills')
  const skills: AgentSkill[] = []

  for (const target of config.targets) {
    const adapter = getAdapter(target.agent)
    const home = resolveTargetHome(target.home, adapter, context)
    if (!(await hasHome(home))) {
      continue
    }

    for (const relativeDir of adapter.importLayout.agentSkillsDirs ?? []) {
      const dir = join(home, relativeDir)
      const isFolder = (await inspectPath(dir)).kind === 'directory'
      if (!isFolder) {
        continue
      }

      const folders = await findSkillFolders(dir, log)
      skills.push(
        ...folders.map((folder) => ({ ...folder, targetId: target.id, agent: target.agent })),
      )
    }
  }

  return skills
}

export interface SharedAgentSkill {
  name: string
  from: string
  destination: string
  outcomes: TargetOutcome[]
}

// Copies the skill into the hub's first local folder, so sync gives it to every agent like
// any local skill. The agent's own copy stays where it is.
export async function shareAgentSkill(
  context: HubContext,
  options: { name: string; from?: string; workspace?: string; now: Date },
): Promise<SharedAgentSkill> {
  const { name, from } = options
  const state = await getSkills(context, options.workspace)
  const candidates = (await findAgentSkills(context, state.config)).filter(
    (skill) => skill.name === name && (from === undefined || skill.targetId === from),
  )

  const skill = candidates[0]
  if (skill === undefined) {
    throw agentSkillUnknown(name, from)
  }
  if (candidates.length > 1) {
    throw agentSkillAmbiguous(
      name,
      candidates.map((candidate) => candidate.targetId),
    )
  }

  const localDir = resolvePath(
    state.config.sources.local[0] ?? 'skills',
    context.hubDir,
    context.environment,
  )
  const destination = join(localDir, name)
  const isInHub = state.skills.some((hubSkill) => hubSkill.name === name)
  const isPathTaken = (await inspectPath(destination)).kind !== 'missing'
  if (isInHub || isPathTaken) {
    throw skillExists(name)
  }

  await cp(skill.dir, destination, { recursive: true, dereference: true })

  if (!isSkillEnabled(state.selector, name)) {
    await setWorkspaceSkills(context, state.workspace, updateSelector(state.selector, [name], true))
  }

  const outcomes = await syncHub(context, { dryRun: false, targetIds: [], now: options.now })

  return { name, from: skill.targetId, destination, outcomes }
}
