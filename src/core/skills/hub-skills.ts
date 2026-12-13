import type { Logger } from '../../platform/log/logger'
import { resolvePath } from '../../platform/paths'
import type { HubContext } from '../context'
import { findSkills } from './find-skills'
import type { Skill } from './skill'

// Local folders come first, in config order, so a local skill wins over a remote one later on.
export async function findLocalSkills(localDirs: string[], context: HubContext): Promise<Skill[]> {
  const log = context.logger.child('skills')
  const skillLists: Skill[][] = []

  for (const localDir of localDirs) {
    const dir = resolvePath(localDir, context.hubDir, context.environment)
    skillLists.push(await findSkills({ dir, origin: { kind: 'local' } }, log))
  }

  return mergeSkills(skillLists, log)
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
