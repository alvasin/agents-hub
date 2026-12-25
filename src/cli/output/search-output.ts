import type { SearchOutcome } from '../../core/search/search-skills'
import type { Theme } from './theme'

export function renderSearch(
  outcome: SearchOutcome,
  text: string,
  page: number,
  theme: Theme,
): string[] {
  const lines = renderSearchWarnings(outcome, theme)

  if (outcome.results.length === 0) {
    lines.push(
      theme.muted(page === 1 ? `no skills found for "${text}"` : `no more skills for "${text}"`),
    )
    return lines
  }

  const nameWidth = Math.max(...outcome.results.map((result) => result.skillId.length))
  const repoWidth = Math.max(...outcome.results.map((result) => result.repo.length))
  for (const result of outcome.results) {
    const installs = result.installs === undefined ? '' : formatCount(result.installs)
    const action = result.isInstalled
      ? theme.success('installed')
      : theme.muted(`agents-hub add github:${result.repo} --skills ${result.skillId}`)
    // Pad before painting: color codes would count towards the width.
    const name = theme.accent(result.skillId.padEnd(nameWidth))
    lines.push(
      `${name}  ${result.repo.padEnd(repoWidth)}  ${theme.muted(installs.padStart(6))}  ${action}`,
    )
    if (result.description !== undefined) {
      lines.push(theme.muted(`  ${result.description.replaceAll(/\s+/g, ' ').trim()}`))
    }
  }

  lines.push(...renderPages(outcome, text, page, theme))

  return lines
}

function renderPages(outcome: SearchOutcome, text: string, page: number, theme: Theme): string[] {
  const pages: string[] = []
  if (page > 1) {
    pages.push(`previous: agents-hub search ${text} --page ${page - 1}`)
  }
  if (outcome.hasNextPage) {
    pages.push(`next: agents-hub search ${text} --page ${page + 1}`)
  }
  if (pages.length === 0) {
    return []
  }

  return ['', `page ${page}`, ...pages.map((line) => theme.muted(line))]
}

function formatCount(count: number): string {
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(1)}M`
  }
  if (count >= 1_000) {
    return `${Math.round(count / 1_000)}k`
  }

  return String(count)
}

export function renderSearchWarnings(outcome: SearchOutcome, theme: Theme): string[] {
  return outcome.failed.map((failure) =>
    theme.warning(
      `${failure.provider} is unavailable (${failure.reason}), searched ${outcome.provider} instead`,
    ),
  )
}
