import type { SkillSelector } from '../core/config/config-schema'
import { isSkillEnabled } from '../core/skills/manage-skills'
import type { Skill } from '../core/skills/skill'
import type { SelectOption } from './prompts'
import type { Theme } from './theme'

// Hub skill names never contain a colon, so the prefix cannot clash with one.
const HEADING_PREFIX = 'heading:'

export interface SkillMenuInput {
  skills: Skill[]
  selector: SkillSelector
  theme: Theme
}

// Groups the skills the hub manages under headings: its built-in skills first, then its own.
// Skills agents ship themselves are not listed: the hub cannot manage them.
export function buildSkillMenuOptions(input: SkillMenuInput): SelectOption[] {
  const { skills, selector, theme } = input
  const builtinSkills = skills.filter((skill) => skill.origin.kind === 'builtin')
  const hubSkills = skills.filter((skill) => skill.origin.kind !== 'builtin')
  const options: SelectOption[] = []

  if (builtinSkills.length > 0) {
    options.push(createHeading(theme.accent('Integrated skills')))
    for (const skill of builtinSkills) {
      options.push(createHubOption(skill, selector, theme.accent))
    }
  }

  if (hubSkills.length > 0) {
    options.push(createHeading('Hub skills'))
    for (const skill of hubSkills) {
      options.push(createHubOption(skill, selector, (text) => text))
    }
  }

  return options
}

function createHeading(label: string): SelectOption {
  return { value: `${HEADING_PREFIX}${label}`, label, isDisabled: true }
}

function createHubOption(
  skill: Skill,
  selector: SkillSelector,
  paint: (text: string) => string,
): SelectOption {
  const name = paint(skill.name)
  const label = isSkillEnabled(selector, skill.name) ? name : `${name}  (disabled)`
  const hint = skill.origin.kind === 'remote' ? skill.origin.source : skill.origin.kind

  return { value: skill.name, label, hint }
}
