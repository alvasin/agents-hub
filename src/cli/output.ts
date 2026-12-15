import { relative } from 'node:path'
import type { Diagnostic } from '../core/diagnose-hub'
import type { EjectPlan } from '../core/eject/eject-agents'
import type { EjectChange } from '../core/eject/plan-eject'
import type { ImportPlan, ImportSkipReason } from '../core/import/plan-import'
import type { SearchOutcome } from '../core/search/search-skills'
import type { SourceUpdate } from '../core/sources/manage-sources'
import type { ApplyResult } from '../core/sync/apply-plan'
import type { ConflictKind } from '../core/sync/entry-state'
import type { Manifest } from '../core/sync/manifest'
import type { Operation } from '../core/sync/operation'
import type { TargetPlan } from '../core/sync/plan-target'
import type { TargetOutcome } from '../core/sync/sync-hub'

export interface CopyWarning {
  code: 'LINK_FELL_BACK_TO_COPY'
  path: string
  reason: string
}

const CONFLICT_TEXT = {
  'user-modified': 'you changed it after the hub wrote it',
  'foreign-dir': 'a folder that the hub did not create',
  'foreign-link': 'a link to another place that the hub did not create',
  'foreign-broken-link': 'a broken link that the hub did not create',
  'unreadable-json': 'not valid JSON, fix the file and run sync again',
} satisfies Record<ConflictKind, string>

export function renderSync(outcomes: TargetOutcome[]): string[] {
  const lines: string[] = []

  for (const outcome of outcomes) {
    switch (outcome.kind) {
      case 'home-missing':
        lines.push(`${outcome.targetId}: skipped, ${outcome.home} does not exist`)
        break
      case 'planned':
        lines.push(
          `${outcome.plan.targetId} (${outcome.plan.home})`,
          ...renderPending(outcome.plan),
        )
        break
      case 'applied':
        lines.push(...renderApplied(outcome.plan, outcome.result))
        break
    }
  }

  const copies = collectCopyWarnings(outcomes)
  if (copies.length > 0) {
    lines.push(
      `warning: ${copies.length} skill folders are copies, not links (LINK_FELL_BACK_TO_COPY). Run "agents-hub doctor" for details.`,
      ...copies.map((copy) => `  ${copy.path}: ${copy.reason}`),
    )
  }

  return lines
}

export function renderStatus(outcomes: TargetOutcome[], manifest: Manifest): string[] {
  const lines: string[] = []

  for (const outcome of outcomes) {
    if (outcome.kind === 'home-missing') {
      lines.push(`${outcome.targetId}: not installed, ${outcome.home} does not exist`)
      continue
    }

    const { plan } = outcome
    const upToDateCount = plan.operations.filter((operation) => operation.op === 'keep').length
    lines.push(`${plan.targetId} (${plan.home})`, `  ${upToDateCount} up to date`)
    lines.push(...renderPending(plan))

    const copies = manifest.targets[plan.targetId]?.entries.filter((entry) => entry.kind === 'copy')
    for (const copy of copies ?? []) {
      lines.push(`  copy instead of a link: ${relative(plan.home, copy.path)}`)
    }
  }

  return lines
}

export function renderDiagnostics(diagnostics: Diagnostic[]): string[] {
  return diagnostics.map((diagnostic) => {
    const level = diagnostic.level.padEnd(5)
    if (diagnostic.targetId === undefined) {
      return `${level} ${diagnostic.message}`
    }

    return `${level} ${diagnostic.targetId}: ${diagnostic.message}`
  })
}

export function collectCopyWarnings(outcomes: TargetOutcome[]): CopyWarning[] {
  return outcomes.flatMap((outcome) => {
    if (outcome.kind !== 'applied') {
      return []
    }

    return outcome.result.copies.map((copy) => ({
      code: 'LINK_FELL_BACK_TO_COPY' as const,
      path: copy.path,
      reason: copy.reason,
    }))
  })
}

export function hasFailures(outcomes: TargetOutcome[]): boolean {
  return outcomes.some(
    (outcome) => outcome.kind === 'applied' && outcome.result.failures.length > 0,
  )
}

function renderApplied(plan: TargetPlan, result: ApplyResult): string[] {
  const counts = new Map<string, number>()
  for (const operation of result.done) {
    counts.set(operation.op, (counts.get(operation.op) ?? 0) + 1)
  }
  const keptCount = plan.operations.filter((operation) => operation.op === 'keep').length

  const parts = [
    describeCount(counts.get('create'), 'created'),
    describeCount(counts.get('update'), 'updated'),
    describeCount(counts.get('remove'), 'removed'),
    describeCount(keptCount, 'up to date'),
  ].filter((part) => part !== undefined)

  let summary = 'nothing to change'
  if (parts.length > 0) {
    summary = parts.join(', ')
  }

  const lines = [`${plan.targetId}: ${summary}`]
  for (const skipped of result.skipped) {
    lines.push(
      `  left as is: ${relative(plan.home, skipped.path)}, ${CONFLICT_TEXT[skipped.reason]}`,
    )
  }
  for (const failure of result.failures) {
    lines.push(`  failed: ${relative(plan.home, failure.path)}: ${failure.error}`)
  }

  return lines
}

function renderPending(plan: TargetPlan): string[] {
  const lines = plan.operations
    .map((operation) => describePending(operation, plan.home))
    .filter((line) => line !== undefined)

  if (lines.length === 0) {
    return ['  nothing to change']
  }

  return lines
}

function describePending(operation: Operation, home: string): string | undefined {
  switch (operation.op) {
    case 'keep':
    case 'forget':
      return undefined
    case 'skip':
      return `  left as is: ${relative(home, operation.path)}, ${CONFLICT_TEXT[operation.reason]}`
    case 'remove':
      return `  remove ${relative(home, operation.entry.path)}`
    case 'create':
    case 'update': {
      const path = relative(home, operation.entry.path)
      if (operation.backup) {
        return `  ${operation.op} ${path} (the current file goes to backups)`
      }

      return `  ${operation.op} ${path}`
    }
  }
}

function describeCount(count: number | undefined, label: string): string | undefined {
  if (count === undefined || count === 0) {
    return undefined
  }

  return `${count} ${label}`
}

const IMPORT_SKIP_TEXT = {
  'name-conflict': 'the hub already has a different skill with this name, kept the hub one',
  'file-exists': 'the hub already has a different file with this name, not imported',
  'broken-link': 'the link points nowhere, not imported',
} satisfies Record<ImportSkipReason, string>

export function renderImport(plan: ImportPlan): string[] {
  if (plan.items.length === 0 && plan.skipped.length === 0) {
    return ['nothing to import']
  }

  const lines: string[] = []
  for (const item of plan.items) {
    const what = item.kind === 'instructions' ? item.destination : `skill ${item.name}`
    const mark = item.isNew ? '+' : '='
    lines.push(`${item.targetId}: ${mark} ${what} (from ${item.original})`)
  }
  for (const skip of plan.skipped) {
    lines.push(`${skip.targetId}: ! ${skip.path}: ${IMPORT_SKIP_TEXT[skip.reason]}`)
  }

  if (plan.items.length > 0) {
    lines.push('Next: "agents-hub sync" backs up the originals and replaces them with links.')
  }

  return lines
}

const EJECT_CHANGE_TEXT = {
  'copy-link': 'replace link with a copy',
  'rewrite-file': 'make instructions standalone',
  'remove-json-item': 'remove hub hook',
  'keep-copy': 'keep existing copy',
  'forget-adopted': 'keep adopted original',
  'forget-missing': 'forget missing entry',
  'user-modified': 'keep user-modified entry',
  'unreadable-json': 'keep unreadable settings',
} satisfies Record<EjectChange, string>

export function renderEject(plan: EjectPlan, isDryRun: boolean): string[] {
  const lines: string[] = []
  if (isDryRun) {
    lines.push('Dry run: planned changes')
  }

  for (const id of plan.targetIds) {
    lines.push(`eject ${id}`)
  }
  for (const item of plan.items) {
    lines.push(`  ${item.targetId}: ${EJECT_CHANGE_TEXT[item.change]}: ${item.path}`)
  }
  for (const hook of plan.hooks) {
    if (hook.change === 'removed') {
      lines.push(`remove git hook: ${hook.path}`)
    }
  }

  const hasChanges =
    plan.targetIds.length > 0 || plan.hooks.some((hook) => hook.change === 'removed')
  if (!hasChanges) {
    lines.push('nothing to eject')
  }

  return lines
}

export function renderSourceUpdates(updates: SourceUpdate[], isDryRun: boolean): string[] {
  if (updates.length === 0) {
    return ['all sources are up to date']
  }

  const lines: string[] = []
  for (const update of updates) {
    lines.push(`${update.id}: ${update.from.slice(0, 7)} -> ${update.to.slice(0, 7)}`)
    const { added, changed, removed } = update.changes
    const skillLines = [
      ...added.map((name) => `  + ${name}`),
      ...changed.map((name) => `  ~ ${name}`),
      ...removed.map((name) => `  - ${name}`),
    ]
    if (skillLines.length === 0) {
      skillLines.push('  skills unchanged')
    }
    lines.push(...skillLines)
  }

  if (isDryRun) {
    lines.push('Dry run: nothing changed. Run "agents-hub update" to apply.')
  }

  return lines
}

export function renderSearch(outcome: SearchOutcome, text: string, page: number): string[] {
  const lines: string[] = []
  for (const failure of outcome.failed) {
    lines.push(
      `${failure.provider} is unavailable (${failure.reason}), searched ${outcome.provider} instead`,
    )
  }

  if (outcome.results.length === 0) {
    lines.push(page === 1 ? `no skills found for "${text}"` : `no more skills for "${text}"`)
    return lines
  }

  const nameWidth = Math.max(...outcome.results.map((result) => result.skillId.length))
  const repoWidth = Math.max(...outcome.results.map((result) => result.repo.length))
  for (const result of outcome.results) {
    const installs = result.installs === undefined ? '' : formatCount(result.installs)
    const action = result.isInstalled
      ? 'installed'
      : `agents-hub add github:${result.repo} --skills ${result.skillId}`
    lines.push(
      `${result.skillId.padEnd(nameWidth)}  ${result.repo.padEnd(repoWidth)}  ${installs.padStart(6)}  ${action}`,
    )
  }

  lines.push(...renderPages(outcome, text, page))

  return lines
}

function renderPages(outcome: SearchOutcome, text: string, page: number): string[] {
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

  return ['', `page ${page}`, ...pages]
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
