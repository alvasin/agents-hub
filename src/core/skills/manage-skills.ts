import type { SkillSelector } from '../config/config-schema'
import { setWorkspaceSkills } from '../config/edit-config'
import { type HubConfig, loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { type RestoredSource, restoreSources } from '../sources/restore-sources'
import { syncHub, type TargetOutcome } from '../sync/sync-hub'
import { findHubSkills } from './hub-skills'
import type { Skill } from './skill'
import { skillUnknown, workspaceRequired } from './skill-errors'

export interface HubSkills {
  config: HubConfig
  workspace: string
  sources: RestoredSource[]
  skills: Skill[]
  selector: SkillSelector
}

export function isSkillEnabled(selector: SkillSelector, name: string): boolean {
  if (selector === '*') {
    return true
  }

  if (Array.isArray(selector)) {
    return selector.includes(name)
  }

  return !selector.exclude.includes(name)
}

export function updateSelector(
  selector: SkillSelector,
  names: string[],
  enabled: boolean,
): SkillSelector {
  if (selector === '*') {
    return enabled ? '*' : { exclude: [...new Set(names)] }
  }

  if (Array.isArray(selector)) {
    return enabled
      ? [...new Set([...selector, ...names])]
      : selector.filter((name) => !names.includes(name))
  }

  const exclude = enabled
    ? selector.exclude.filter((name) => !names.includes(name))
    : [...new Set([...selector.exclude, ...names])]

  return exclude.length === 0 ? '*' : { exclude }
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

  const sources = await restoreSources(context, config.sources.remote, { canDownload: false })
  const skills = await findHubSkills(config.sources.local, config.sources.builtin, sources, context)

  return { config, workspace, sources, skills, selector: selected.skills }
}

export async function setSkillsEnabled(
  context: HubContext,
  workspace: string | undefined,
  names: string[],
  enabled: boolean,
  now: Date,
): Promise<{ changed: string[]; outcomes: TargetOutcome[] }> {
  const state = await getSkills(context, workspace)
  for (const name of names) {
    if (!state.skills.some((skill) => skill.name === name)) {
      throw skillUnknown(name)
    }
  }

  const changed = [...new Set(names)].filter(
    (name) => isSkillEnabled(state.selector, name) !== enabled,
  )
  if (changed.length === 0) {
    return { changed, outcomes: [] }
  }

  await setWorkspaceSkills(
    context,
    state.workspace,
    updateSelector(state.selector, changed, enabled),
  )
  const outcomes = await syncHub(context, { dryRun: false, targetIds: [], now })

  return { changed, outcomes }
}
