import { SHARED_CONFIG_FILE } from '../../config/load-config'
import { LOCK_FILE } from '../../sources/lock-file'
import type { FileChange } from '../hub-repository'

const MAX_NAMED_SKILLS = 5
const CONFIG_FILES = [SHARED_CONFIG_FILE, LOCK_FILE, '.gitignore', '.gitattributes']

export function describeChanges(changes: FileChange[]): string {
  const skills = new Set<string>()
  const others = new Set<string>()

  for (const { path } of changes) {
    const [folder, name, ...rest] = path.split('/')
    const isInSkill = folder === 'skills' && name !== undefined && rest.length > 0
    if (isInSkill) {
      skills.add(name)
    } else if (CONFIG_FILES.includes(path)) {
      others.add('config')
    } else if (folder === 'instructions') {
      others.add('instructions')
    } else {
      others.add('other files')
    }
  }

  return `agents-hub: ${[...describeSkills([...skills]), ...others].join('; ')}`
}

function describeSkills(names: string[]): string[] {
  if (names.length === 0) {
    return []
  }

  const named = names.slice(0, MAX_NAMED_SKILLS).join(', ')
  if (names.length <= MAX_NAMED_SKILLS) {
    return [`skills ${named}`]
  }

  return [`skills ${named} and ${names.length - MAX_NAMED_SKILLS} more`]
}
