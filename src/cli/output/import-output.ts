import type {
  ImportItem,
  ImportResult,
  ImportSkip,
  ImportSkipReason,
} from '../../core/import/import-plan'
import { countSkills } from './count-skills'
import { renderUnavailableSources } from './sync-output'
import type { Theme } from './theme'

const IMPORT_SKIP_TEXT = {
  'name-conflict': 'the hub already has a different skill with this name, kept the hub one',
  'agents-differ': 'agents have different skills with this name, none was imported',
  'file-exists': 'the hub already has a different file with this name, not imported',
  'broken-link': 'the link points nowhere, not imported',
  link: 'a link to a folder managed elsewhere, not imported',
  'git-clone': 'a git clone, not imported; share it with "agents-hub add <owner/repo>"',
  secrets: 'has a .env file, not imported to keep secrets out of the hub',
} satisfies Record<ImportSkipReason, string>

export function renderImport(plan: ImportResult, theme: Theme): string[] {
  const sourceWarnings = renderUnavailableSources(plan.unavailableSources, theme)
  if (plan.items.length === 0 && plan.skipped.length === 0) {
    return [theme.muted('nothing to import'), ...sourceWarnings]
  }

  const lines = [
    ...renderImportItems(plan.items, theme),
    ...renderImportWarnings(plan.skipped, theme),
    ...renderSectionConflicts(plan.items, theme),
    ...sourceWarnings,
  ]

  if (plan.items.length > 0) {
    lines.push(
      theme.muted('Next: "agents-hub sync" backs up the originals and replaces them with links.'),
    )
  }

  return lines
}

// Instructions are few and worth a line each; skills are only counted.
export function renderImportSummary(items: ImportItem[], theme: Theme): string[] {
  const lines: string[] = []

  for (const targetId of new Set(items.map((item) => item.targetId))) {
    const targetItems = items.filter((item) => item.targetId === targetId)
    const skills = targetItems.filter((item) => item.kind === 'skill')
    const newCount = skills.filter((item) => item.isNew).length
    const knownCount = skills.length - newCount

    lines.push(
      ...renderImportItems(
        targetItems.filter((item) => item.kind === 'instructions'),
        theme,
      ),
    )
    if (newCount > 0) {
      lines.push(`${targetId}: ${theme.success('+')} ${countSkills(newCount)}`)
    }
    if (knownCount > 0) {
      const note = theme.muted('(the hub already has the same)')
      lines.push(`${targetId}: ${theme.muted('=')} ${countSkills(knownCount)} ${note}`)
    }
  }

  return lines
}

function renderImportItems(items: ImportItem[], theme: Theme): string[] {
  return items.map((item) => {
    const what = item.kind === 'instructions' ? item.destination : `skill ${item.name}`
    const mark = item.isNew ? theme.success('+') : theme.muted('=')
    const note = describeImportItem(item)
    return `${item.targetId}: ${mark} ${what} ${theme.muted(`(from ${item.original}${note})`)}`
  })
}

function describeImportItem(item: ImportItem): string {
  if (item.kind === 'skill') {
    return item.replacesHubVersion ? ', replaces the hub version' : ''
  }

  const count = item.repeatedSections
  if (count === 0) {
    return ''
  }

  return `, without ${count} ${count === 1 ? 'section' : 'sections'} the hub already has`
}

export function renderImportWarnings(skipped: ImportSkip[], theme: Theme): string[] {
  return skipped.map((skip) =>
    theme.warning(`${skip.targetId}: ! ${skip.path}: ${IMPORT_SKIP_TEXT[skip.reason]}`),
  )
}

// The same heading with two texts may give agents rules that contradict each other.
export function renderSectionConflicts(items: ImportItem[], theme: Theme): string[] {
  const lines: string[] = []

  for (const item of items) {
    if (item.kind !== 'instructions') {
      continue
    }

    for (const { heading, file } of item.sectionConflicts) {
      const text = `"${heading}" differs in ${file} and ${item.destination}, agents read both`
      lines.push(theme.warning(`${item.targetId}: ! ${text}`))
    }
  }

  return lines
}
