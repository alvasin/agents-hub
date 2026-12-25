import { join } from 'node:path'
import type { AgentAdapter } from '../../adapters/agent-adapter'
import { getAdapter } from '../../adapters/registry'
import { inspectPath } from '../../platform/links/inspect'
import type { Logger } from '../../platform/log/logger'
import type { HubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { hasHome, resolveTargetHome } from '../state/target-home'
import { findSkillFolders } from './find-skills'
import type { SkillFolder } from './skill'

// A skill the agent ships or syncs itself, e.g. Codex .system skills. The agent rewrites these
// folders on its own (Codex on every start), so the hub only reads them: it never imports,
// shares or disables them. Not to be confused with the hub's own built-in skills
// (sources.builtin), which the hub gives to every agent.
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

    const folders = await findAgentSkillFolders(home, adapter, log)
    skills.push(
      ...folders.map((folder) => ({ ...folder, targetId: target.id, agent: target.agent })),
    )
  }

  return skills
}

export async function findAgentSkillFolders(
  home: string,
  adapter: AgentAdapter,
  log: Logger,
): Promise<SkillFolder[]> {
  const folders: SkillFolder[] = []

  for (const relativeDir of adapter.importLayout.agentSkillsDirs ?? []) {
    const dir = join(home, relativeDir)
    const isFolder = (await inspectPath(dir)).kind === 'directory'
    if (!isFolder) {
      continue
    }

    folders.push(...(await findSkillFolders(dir, log)))
  }

  return folders
}
