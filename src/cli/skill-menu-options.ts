import type { SkillSelector } from '../core/config/config-schema'
import type { AgentSkill } from '../core/skills/agent-skills'
import { isSkillEnabled } from '../core/skills/manage-skills'
import type { Skill } from '../core/skills/skill'
import type { SelectOption } from './prompts'
import type { Theme } from './theme'

// Hub skill names never contain a colon, so the prefixes cannot clash with one.
export const AGENT_SKILL_PREFIX = 'agent-skill:'
const HEADING_PREFIX = 'heading:'

export interface SkillMenuInput {
  skills: Skill[]
  selector: SkillSelector
  agentSkills: AgentSkill[]
  theme: Theme
}

// Groups the skills under headings: the hub's built-in skills first, then the hub's own
// skills, then each agent's skills under that agent's name.
export function buildSkillMenuOptions(input: SkillMenuInput): SelectOption[] {
  const { skills, selector, agentSkills, theme } = input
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

  let currentTargetId: string | undefined
  agentSkills.forEach((skill, index) => {
    if (skill.targetId !== currentTargetId) {
      currentTargetId = skill.targetId
      options.push(createHeading(theme.agent(skill.agent, `${skill.targetId} skills`)))
    }

    options.push({
      value: `${AGENT_SKILL_PREFIX}${index}`,
      label: skill.name,
      hint: 'belongs to the agent; can be shared with every agent',
    })
  })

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
