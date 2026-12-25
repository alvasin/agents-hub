import { readFile } from 'node:fs/promises'
import type { InstructionFile } from '../../adapters/agent-adapter'
import { inspectPath } from '../../platform/links/inspect'
import type { Logger } from '../../platform/log/logger'
import { resolvePath } from '../../platform/paths'
import type { SkillSelector, Workspace } from '../config/config-schema'
import type { HubContext } from '../context'
import type { Skill } from '../skills/skill'
import { instructionNotFound, skillNotFound } from './workspace-errors'

export interface ResolvedWorkspace {
  name: string
  instructions: InstructionFile[]
  skills: Skill[]
}

export async function resolveWorkspace(
  name: string,
  workspace: Pick<Workspace, 'instructions' | 'skills'>,
  hubSkills: Skill[],
  context: HubContext,
): Promise<ResolvedWorkspace> {
  const log = context.logger.child('workspaces')

  const instructions = await resolveInstructions(name, workspace.instructions, context)
  const skills = selectSkills(name, workspace.skills, hubSkills, log)
  log.debug(`workspace "${name}": ${instructions.length} instructions, ${skills.length} skills`)

  return { name, instructions, skills }
}

async function resolveInstructions(
  workspaceName: string,
  files: string[],
  context: HubContext,
): Promise<InstructionFile[]> {
  const instructions: InstructionFile[] = []

  for (const file of files) {
    const path = resolvePath(file, context.hubDir, context.environment)
    const state = await inspectPath(path)
    if (state.kind !== 'file') {
      throw instructionNotFound(workspaceName, file, path)
    }

    instructions.push({ path, content: await readFile(path, 'utf8') })
  }

  return instructions
}

function selectSkills(
  workspaceName: string,
  selector: SkillSelector,
  hubSkills: Skill[],
  log: Logger,
): Skill[] {
  if (selector === '*') {
    return hubSkills
  }

  if (Array.isArray(selector)) {
    return selector.map((skillName) => findSkillByName(workspaceName, skillName, hubSkills))
  }

  const excludedNames = new Set(selector.exclude)
  for (const skillName of excludedNames) {
    const isKnown = hubSkills.some((skill) => skill.name === skillName)
    if (!isKnown) {
      log.warn(`workspace "${workspaceName}" excludes unknown skill "${skillName}"`)
    }
  }

  return hubSkills.filter((skill) => !excludedNames.has(skill.name))
}

function findSkillByName(workspaceName: string, skillName: string, hubSkills: Skill[]): Skill {
  const skill = hubSkills.find((candidate) => candidate.name === skillName)
  if (skill === undefined) {
    throw skillNotFound(workspaceName, skillName)
  }

  return skill
}
