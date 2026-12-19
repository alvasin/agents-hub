import { join } from 'node:path'
import type { Logger } from '../../platform/log/logger'
import { resolvePath } from '../../platform/paths'
import type { HubContext } from '../context'
import type { RestoredSource } from '../sources/restore-sources'
import { findBuiltinSkills } from './builtin-skills'
import { findSkills } from './find-skills'
import type { Skill } from './skill'

// Local folders come first, in config order, so a local skill wins over a built-in one,
// and both win over a remote one.
export async function findHubSkills(
  localDirs: string[],
  builtinNames: string[],
  sources: RestoredSource[],
  context: HubContext,
): Promise<Skill[]> {
  const log = context.logger.child('skills')
  const skillLists: Skill[][] = []

  for (const localDir of localDirs) {
    const dir = resolvePath(localDir, context.hubDir, context.environment)
    skillLists.push(await findSkills({ dir, origin: { kind: 'local' } }, log))
  }

  skillLists.push(await findBuiltinSkills(builtinNames, context, log))

  for (const restored of sources) {
    skillLists.push(await findSourceSkills(restored, log))
  }

  return mergeSkills(skillLists, log)
}

export async function findSourceSkills(restored: RestoredSource, logger: Logger): Promise<Skill[]> {
  const { id, source, dir } = restored
  const root = {
    dir: join(dir, source.path ?? ''),
    origin: { kind: 'remote' as const, source: id },
  }
  const skills = await findSkills(root, logger)

  const wanted = source.skills
  if (wanted === undefined) {
    return skills
  }

  const found = new Set(skills.map((skill) => skill.name))
  for (const name of wanted) {
    if (!found.has(name)) {
      logger.warn(`skill "${name}" is not in source "${id}"`)
    }
  }

  return skills.filter((skill) => wanted.includes(skill.name))
}

// The first skill with a given name wins; later ones are reported and ignored.
export function mergeSkills(skillLists: Skill[][], logger: Logger): Skill[] {
  const skillsByName = new Map<string, Skill>()

  for (const skill of skillLists.flat()) {
    const usedSkill = skillsByName.get(skill.name)
    if (usedSkill !== undefined) {
      logger.warn(`skill "${skill.name}" in ${skill.dir} ignored: ${usedSkill.dir} is used`)
      continue
    }

    skillsByName.set(skill.name, skill)
  }

  return [...skillsByName.values()]
}
