import type { SourceUpdate } from '../../core/sources/manage-sources'
import type { Theme } from './theme'

export function renderSourceUpdates(
  updates: SourceUpdate[],
  isDryRun: boolean,
  theme: Theme,
): string[] {
  if (updates.length === 0) {
    return [theme.muted('all sources are up to date')]
  }

  const lines: string[] = []
  for (const update of updates) {
    lines.push(
      `${theme.accent(update.id)}: ${theme.muted(`${update.from.slice(0, 7)} -> ${update.to.slice(0, 7)}`)}`,
    )
    const { added, changed, removed } = update.changes
    const skillLines = [
      ...added.map((name) => `  ${theme.success('+')} ${name}`),
      ...changed.map((name) => `  ${theme.warning('~')} ${name}`),
      ...removed.map((name) => `  ${theme.error('-')} ${name}`),
    ]
    if (skillLines.length === 0) {
      skillLines.push(theme.muted('  skills unchanged'))
    }
    lines.push(...skillLines)
  }

  if (isDryRun) {
    lines.push(theme.warning('Dry run: nothing changed. Run "agents-hub update" to apply.'))
  }

  return lines
}
