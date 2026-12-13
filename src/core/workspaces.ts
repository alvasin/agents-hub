import { inspectPath } from '../platform/links/inspect'
import type { Logger } from '../platform/log/logger'
import { type PathEnvironment, resolvePath } from '../platform/paths'
import type { SkillSelector, Workspace } from './config/config-schema'
import { HubError } from './errors'
import type { Skill } from './skills/find-skills'

export interface ResolvedWorkspace {
  name: string
  instructions: string[]
  skills: Skill[]
}

export interface WorkspaceContext {
  hubDir: string
  skills: Skill[]
  environment: PathEnvironment
  logger: Logger
}

export async function resolveWorkspace(
  name: string,
  workspace: Workspace,
  context: WorkspaceContext,
): Promise<ResolvedWorkspace> {
  const log = context.logger.child('workspaces')

  const instructions = await resolveInstructions(name, workspace.instructions, context)
  const skills = selectSkills(name, workspace.skills, context.skills, log)
  log.debug(`workspace "${name}": ${instructions.length} instructions, ${skills.length} skills`)

  return { name, instructions, skills }
}

async function resolveInstructions(
  workspaceName: string,
  files: string[],
  context: WorkspaceContext,
): Promise<string[]> {
  const paths: string[] = []

  for (const file of files) {
    const path = resolvePath(file, context.hubDir, context.environment)
    const state = await inspectPath(path)
    if (state.kind !== 'file') {
      throw new HubError(
        'INSTRUCTION_NOT_FOUND',
        `Workspace "${workspaceName}" lists instruction file "${file}", which does not exist: ${path}`,
        { workspace: workspaceName, file, path },
      )
    }

    paths.push(path)
  }

  return paths
}

function selectSkills(
  workspaceName: string,
  selector: SkillSelector,
  allSkills: Skill[],
  log: Logger,
): Skill[] {
  if (selector === '*') {
    return allSkills
  }

  if (Array.isArray(selector)) {
    return selector.map((skillName) => findSkillByName(workspaceName, skillName, allSkills))
  }

  const excludedNames = new Set(selector.exclude)
  for (const skillName of excludedNames) {
    const isKnown = allSkills.some((skill) => skill.name === skillName)
    if (!isKnown) {
      log.warn(`workspace "${workspaceName}" excludes unknown skill "${skillName}"`)
    }
  }

  return allSkills.filter((skill) => !excludedNames.has(skill.name))
}

function findSkillByName(workspaceName: string, skillName: string, allSkills: Skill[]): Skill {
  const skill = allSkills.find((candidate) => candidate.name === skillName)
  if (skill === undefined) {
    throw new HubError(
      'SKILL_NOT_FOUND',
      `Workspace "${workspaceName}" lists skill "${skillName}", which was not found in the hub`,
      { workspace: workspaceName, skill: skillName },
    )
  }

  return skill
}
