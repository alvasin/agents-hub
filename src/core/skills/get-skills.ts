import type { SkillSelector } from '../config/config-schema'
import { type HubConfig, loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import {
  addKnownFailures,
  type RestoredSource,
  restoreSources,
  type UnavailableSource,
} from '../sources/restore-sources'
import { findHubSkills } from './hub-skills'
import type { Skill } from './skill'
import { workspaceRequired } from './skill-errors'

export interface HubSkills {
  config: HubConfig
  workspace: string
  sources: RestoredSource[]
  unavailableSources: UnavailableSource[]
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
  const sources = await restoreSources(context, remote, { canDownload: false })
  const skills = await findHubSkills(local, builtin, sources.restored, context)

  return {
    config,
    workspace,
    sources: sources.restored,
    unavailableSources: await addKnownFailures(context, sources),
    skills,
    selector: selected.skills,
  }
}
