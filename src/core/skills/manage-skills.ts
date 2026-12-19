import { realpath, rm } from 'node:fs/promises'
import { isInsideDir } from '../../platform/paths'
import type { SkillSelector } from '../config/config-schema'
import {
  forgetSkill,
  setBuiltinSkills,
  setSourceSkills,
  setWorkspaceSkills,
} from '../config/edit-config'
import { type HubConfig, loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { describeSource, type RestoredSource, restoreSources } from '../sources/restore-sources'
import { syncHub, type TargetOutcome } from '../sync/sync-hub'
import { findHubSkills, findSourceSkills } from './hub-skills'
import type { Skill } from './skill'
import {
  localRemovalNotConfirmed,
  skillOutsideHub,
  skillUnknown,
  sourceWouldBeEmpty,
  workspaceRequired,
} from './skill-errors'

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

export async function removeSkill(
  context: HubContext,
  workspace: string | undefined,
  name: string,
  now: Date,
  options: { isConfirmed: boolean },
): Promise<TargetOutcome[]> {
  const state = await getSkills(context, workspace)
  const skill = state.skills.find((item) => item.name === name)
  if (skill === undefined) {
    throw skillUnknown(name)
  }

  switch (skill.origin.kind) {
    case 'local':
      await removeLocalSkill(context, skill, options)
      break
    case 'builtin':
      await setBuiltinSkills(
        context,
        state.config.sources.builtin.filter((item) => item !== name),
      )
      break
    case 'remote':
      await removeSourceSkill(context, state, skill.origin.source, name)
      break
  }

  await forgetSkill(context, name)
  const outcomes = await syncHub(context, { dryRun: false, targetIds: [], now })

  return outcomes
}

async function removeLocalSkill(
  context: HubContext,
  skill: Skill,
  options: { isConfirmed: boolean },
): Promise<void> {
  const { name } = skill

  if (!options.isConfirmed) {
    throw localRemovalNotConfirmed(name)
  }

  const hub = await realpath(context.hubDir)
  const dir = await realpath(skill.dir)
  if (!isInsideDir(hub, dir)) {
    throw skillOutsideHub(name)
  }

  await rm(dir, { recursive: true })
}

async function removeSourceSkill(
  context: HubContext,
  state: HubSkills,
  sourceId: string,
  name: string,
): Promise<void> {
  const index = state.config.sources.remote.findIndex(
    (source) => describeSource(source).id === sourceId,
  )
  const source = state.sources.find((item) => item.id === sourceId)
  if (source === undefined || index < 0) {
    throw skillUnknown(name)
  }

  const available =
    source.source.skills ??
    (await findSourceSkills(source, context.logger.child('skills'))).map((item) => item.name)
  const remaining = available.filter((item) => item !== name)
  if (remaining.length === 0) {
    throw sourceWouldBeEmpty(sourceId)
  }

  await setSourceSkills(context, index, remaining)
}
