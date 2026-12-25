import type { HubContext } from '../../core/context'
import { getSkills } from '../../core/skills/manage-skills'
import {
  canChooseContent,
  findSkillLibrary,
  type LibrarySkill,
} from '../../core/skills/skill-library'
import {
  describeOwnReason,
  describeSkill,
  groupIntoSections,
  type LibrarySection,
} from '../output/skill-library-output'
import type { CliIo } from '../runtime/cli-io'
import type { SelectOption } from '../runtime/prompts'

const BACK = 'back'
// Skill names never contain a colon, so the prefix cannot clash with one.
const HEADING_PREFIX = 'heading:'

type SkillAction = 'keep' | 'sync' | 'disable' | 'enable' | 'remove'

const ACTION_OPTIONS = {
  keep: { label: 'Choose which one to keep', hint: 'every agent gets it, the rest go to backups' },
  sync: { label: 'Sync now', hint: 'share it with every agent' },
  disable: { label: 'Disable', hint: 'agents lose it, the hub keeps its files' },
  enable: { label: 'Enable', hint: 'connect it to every agent again' },
  remove: {
    label: 'Remove',
    hint: 'take it away from the hub and all agents, own files go to backups',
  },
} satisfies Record<SkillAction, { label: string; hint: string }>

// Returns the command to run, or undefined when the user went back.
export async function browseSkillLibrary(
  io: CliIo,
  context: HubContext,
): Promise<string[] | undefined> {
  const library = await findSkillLibrary(context, await getSkills(context))
  const sections = groupIntoSections(library)
  if (sections.length === 0) {
    io.stdout('No skills in the hub or its agents.')
    return undefined
  }

  while (true) {
    const section = await selectSection(io, sections)
    if (section === undefined) {
      return undefined
    }

    const args = await browseSection(io, section)
    if (args !== undefined) {
      return args
    }
  }
}

async function selectSection(
  io: CliIo,
  sections: LibrarySection[],
): Promise<LibrarySection | undefined> {
  const choice = await io.prompts.select('Skills library', [
    ...sections.map(({ title, summary, skills }) => ({
      value: summary,
      label: `${title} (${skills.length})`,
    })),
    { value: BACK, label: 'Back' },
  ])

  return sections.find((section) => section.summary === choice)
}

async function browseSection(io: CliIo, section: LibrarySection): Promise<string[] | undefined> {
  while (true) {
    const options = buildSkillOptions(section.skills, io)
    const name = await io.prompts.select(section.title, options)
    const skill = section.skills.find((item) => item.name === name)
    if (skill === undefined) {
      return undefined
    }

    const action = await selectAction(io, skill)
    if (action === 'sync') {
      return ['sync']
    }
    if (action !== undefined) {
      return ['skills', action, skill.name]
    }
  }
}

// The skills that come with agents-hub go first, under a heading of their own.
function buildSkillOptions(skills: LibrarySkill[], io: CliIo): SelectOption[] {
  const isIntegrated = (skill: LibrarySkill) => skill.hubSkill?.origin.kind === 'builtin'
  const integrated = skills.filter(isIntegrated)
  const others = skills.filter((skill) => !isIntegrated(skill))
  const options: SelectOption[] = []

  if (integrated.length > 0) {
    options.push(createHeading(io.theme.accent('Integrated skills')))
    for (const skill of integrated) {
      options.push({ ...createSkillOption(skill), label: io.theme.accent(skill.name) })
    }
  }

  if (integrated.length > 0 && others.length > 0) {
    options.push(createHeading('Hub skills'))
  }
  options.push(...others.map(createSkillOption), {
    value: `${HEADING_PREFIX}${BACK}`,
    label: 'Back',
  })

  return options
}

function createHeading(label: string): SelectOption {
  return { value: `${HEADING_PREFIX}${label}`, label, isDisabled: true }
}

function createSkillOption(skill: LibrarySkill): SelectOption {
  const { hubSkill } = skill
  if (hubSkill === undefined) {
    return { value: skill.name, label: skill.name, hint: describeOwnReason(skill) }
  }

  const { origin } = hubSkill
  const hint = origin.kind === 'remote' ? origin.source : origin.kind
  return { value: skill.name, label: skill.name, hint }
}

async function selectAction(io: CliIo, skill: LibrarySkill): Promise<SkillAction | undefined> {
  io.prompts.note(describeSkill(skill), skill.name)

  const actions = findActions(skill)
  if (actions.length === 0) {
    return undefined
  }

  const choice = await io.prompts.select(`What to do with ${skill.name}?`, [
    ...actions.map((action) => ({ value: action, ...ACTION_OPTIONS[action] })),
    { value: BACK, label: 'Back' },
  ])

  return actions.find((action) => action === choice)
}

function findActions(skill: LibrarySkill): SkillAction[] {
  const actions: SkillAction[] = []
  if (canChooseContent(skill)) {
    actions.push('keep')
  }

  if (skill.hubSkill === undefined) {
    const isWaitingForSync = skill.copies.some((copy) => copy.reason === 'new')
    return isWaitingForSync ? ['sync'] : actions
  }

  return [...actions, skill.group === 'disabled' ? 'enable' : 'disable', 'remove']
}
