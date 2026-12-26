import type { SkillRemoval } from '../../core/changes/remove-skill'
import type { BackedUpFolder } from '../../core/skills/skill-backups'
import type { AgentCopy, AgentCopyReason, LibrarySkill } from '../../core/skills/skill-library'
import type { Theme } from './theme'

const DESCRIPTION_WIDTH = 60
const MENU_DESCRIPTION_WIDTH = 200

export const COPY_REASON_TEXT = {
  new: 'new, shared with every agent after the next sync',
  'different-content': 'has its own folder with different content',
  'user-modified': 'has a folder in place of the hub link, choose which one to keep',
  'own-copy': 'still has its own folder',
  excluded: 'excluded in the workspace, so not shared',
  'collect-off': 'not shared: collecting skills is turned off in the config',
  link: 'a link to a folder managed elsewhere',
  'git-clone': 'a git clone; share it with "agents-hub add <owner/repo>"',
  secrets: 'has a .env file, not shared to keep secrets out of the hub',
  'broken-link': 'a link that points nowhere',
  'built-in': 'uses the version built into the agent',
} satisfies Record<AgentCopyReason, string>

const SOURCE_UNAVAILABLE_TEXT = 'source unavailable, the downloaded version is used'

export interface LibrarySection {
  title: string
  // Follows the count in the one-line summary.
  summary: string
  skills: LibrarySkill[]
}

// Empty sections are left out.
export function groupIntoSections(library: LibrarySkill[]): LibrarySection[] {
  const inGroup = (group: LibrarySkill['group']) => library.filter((skill) => skill.group === group)
  const agentSections = new Map<string, LibrarySkill[]>()
  for (const skill of inGroup('agent-only')) {
    const owners = listOwners(skill.copies)
    agentSections.set(owners, [...(agentSections.get(owners) ?? []), skill])
  }

  const sections: LibrarySection[] = [
    { title: 'Shared by all agents', summary: 'shared', skills: inGroup('shared') },
    ...[...agentSections].map(([owners, skills]) => ({
      title: `Only in ${owners}`,
      summary: `only in ${owners}`,
      skills,
    })),
    {
      title: 'Same name, different content',
      summary: 'with different content',
      skills: inGroup('different-content'),
    },
    { title: 'Disabled', summary: 'disabled', skills: inGroup('disabled') },
  ]

  return sections.filter((section) => section.skills.length > 0)
}

export function renderLibrary(library: LibrarySkill[], theme: Theme): string[] {
  const lines: string[] = []

  for (const { title, skills } of groupIntoSections(library)) {
    if (lines.length > 0) {
      lines.push('')
    }

    lines.push(theme.accent(`${title} (${skills.length})`))
    for (const skill of skills) {
      lines.push(...renderSkill(skill, theme))
    }
  }

  return lines
}

export function renderLibrarySummary(library: LibrarySkill[]): string | undefined {
  if (library.length === 0) {
    return undefined
  }

  const parts = groupIntoSections(library).map(
    ({ summary, skills }) => `${skills.length} ${summary}`,
  )

  return parts.join(', ')
}

// One entry per hub skill, and one per agent folder the hub does not have.
export function toLibraryJson(library: LibrarySkill[]): unknown[] {
  return library.flatMap<unknown>(({ name, group, hubSkill, isSourceUnavailable, copies }) => {
    const agentCopies = copies.map(({ targetId, path, reason }) => ({
      target: targetId,
      reason,
      path,
    }))
    if (hubSkill === undefined) {
      return agentCopies.map((copy) => ({ name, origin: 'agent', group, ...copy }))
    }

    const { origin, description } = hubSkill
    return {
      name,
      origin: origin.kind,
      ...(origin.kind === 'remote' ? { source: origin.source, isSourceUnavailable } : {}),
      isEnabled: group !== 'disabled',
      group,
      ...(description === undefined ? {} : { description }),
      ...(agentCopies.length === 0 ? {} : { copies: agentCopies }),
    }
  })
}

export function renderRemoval(name: string, removal: SkillRemoval, theme: Theme): string[] {
  const lines = [`removed ${name}`, ...renderBackups(removal.backups, theme)]

  for (const { targetId, path, handsOff } of removal.leftFolders) {
    const reason = handsOff === undefined ? '' : `: ${COPY_REASON_TEXT[handsOff]}`
    lines.push(theme.warning(`  left in ${targetId}: ${path}${reason}`))
  }

  return lines
}

export function renderBackups(backups: BackedUpFolder[], theme: Theme): string[] {
  return backups.map(({ path, backupPath }) => theme.muted(`  ${path} -> ${backupPath}`))
}

// Full descriptions run to several lines; the list shows a one-line preview.
export function shortenDescription(description: string, width = DESCRIPTION_WIDTH): string {
  const text = description.replaceAll(/\s+/g, ' ').trim()
  if (text.length <= width) {
    return text
  }

  return `${text.slice(0, width - 1).trimEnd()}…`
}

// Why a skill is not in the hub, in one line for all its owners.
export function describeOwnReason({ group, copies }: LibrarySkill): string {
  if (group === 'different-content') {
    return `not in the hub, differs between ${listOwners(copies)}`
  }

  const reasons = new Set(copies.map((copy) => COPY_REASON_TEXT[copy.reason]))
  if (reasons.size === 1) {
    return [...reasons].join()
  }

  return copies.map(describeCopy).join('; ')
}

// Details for the menu, where one skill is on the screen.
export function describeSkill(skill: LibrarySkill): string[] {
  const { hubSkill, isSourceUnavailable, copies } = skill
  if (hubSkill === undefined) {
    return [describeOwnReason(skill), ...copies.flatMap((copy) => copy.path ?? [])]
  }

  const { origin, description } = hubSkill
  const lines = [`Source: ${origin.kind === 'remote' ? origin.source : origin.kind}`]
  if (description !== undefined) {
    lines.unshift(shortenDescription(description, MENU_DESCRIPTION_WIDTH))
  }
  if (isSourceUnavailable) {
    lines.push(`⚠ ${SOURCE_UNAVAILABLE_TEXT}`)
  }

  return [...lines, ...copies.map(describeCopy)]
}

function renderSkill(skill: LibrarySkill, theme: Theme): string[] {
  const { name, hubSkill, isSourceUnavailable, copies } = skill
  if (hubSkill !== undefined) {
    const { origin, description } = hubSkill
    let line = `  ${name}  ${theme.muted(origin.kind === 'remote' ? origin.source : origin.kind)}`
    if (description !== undefined) {
      line += `  ${shortenDescription(description)}`
    }

    const lines = [line]
    if (isSourceUnavailable) {
      lines.push(theme.warning(`    ⚠ ${SOURCE_UNAVAILABLE_TEXT}`))
    }

    return [...lines, ...copies.map((copy) => theme.muted(`    ${describeCopy(copy)}`))]
  }

  return [`  ${name}  ${theme.muted(describeOwnReason(skill))}`]
}

function describeCopy({ targetId, reason }: AgentCopy): string {
  return `${targetId}: ${COPY_REASON_TEXT[reason]}`
}

function listOwners(copies: AgentCopy[]): string {
  return copies.map((copy) => copy.targetId).join(', ')
}
