import type { SkillSelector } from '../config/config-schema'
import { type HubConfig, loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { type RestoredSource, restoreSources } from '../sources/restore-sources'
import { findHubSkills } from './hub-skills'
import type { Skill } from './skill'
import { workspaceRequired } from './skill-errors'

export interface HubSkills {
  config: HubConfig
  workspace: string
  sources: RestoredSource[]
  skills: Skill[]
  selector: SkillSelector
}

export async function getSkills(context: HubContext, workspaceName?: string): Promise<HubSkills> {
  const config = await loadHubConfig(context)
  const names = Object.keys(config.workspaces)
  const workspace = workspaceName ?? (names.length === 1 ? names[0] : undefined)
  const selected =
    workspace === undefined || !Object.hasOwn(config.workspaces, workspace)
      ? undefined
      : config.workspaces[workspace]
  if (workspace === undefined || selected === undefined) {
    throw workspaceRequired(names, workspaceName)
  }

  const { local, builtin, remote } = config.sources
  const { restored, unavailable } = await restoreSources(context, remote, { canDownload: false })
  const log = context.logger.child('sources')
  for (const { error } of unavailable) {
    log.warn(error.message)
  }
  const skills = await findHubSkills(local, builtin, restored, context)

  return { config, workspace, sources: restored, skills, selector: selected.skills }
}
