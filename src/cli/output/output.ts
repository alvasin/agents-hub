import { relative } from 'node:path'
import type { AdapterNotice } from '../../adapters/agent-adapter'
import type {
  AutostartState,
  AutosyncStatus,
  WatcherState,
} from '../../core/autosync/read-autosync-status'
import type { AutosyncStep, StepFailure } from '../../core/autosync/switch-autosync'
import type { Diagnostic, DiagnosticLevel } from '../../core/diagnose-hub'
import type { EjectPlan } from '../../core/eject/eject-agents'
import type { EjectChange, EjectItem } from '../../core/eject/plan-eject'
import type {
  ImportItem,
  ImportPlan,
  ImportSkip,
  ImportSkipReason,
} from '../../core/import/plan-import'
import type { HookResult } from '../../core/init/git-hooks'
import type { SearchOutcome } from '../../core/search/search-skills'
import type { SourceUpdate } from '../../core/sources/manage-sources'
import type { Manifest } from '../../core/state/manifest'
import type { ApplyResult } from '../../core/sync/apply-plan'
import type { CollectedSkill } from '../../core/sync/collect-skills'
import type { ConflictKind } from '../../core/sync/entry-state'
import type { CleanupOperation, Operation, PlacementOperation } from '../../core/sync/operation'
import type { TargetPlan } from '../../core/sync/plan-target'
import { MCP_AGENT_UNSUPPORTED, MCP_SERVER_UNSUPPORTED } from '../../core/sync/prepare-mcp'
import { SKILL_BUILT_INTO_AGENT, type TargetOutcome } from '../../core/sync/sync-hub'
import type { ColorRole, Theme } from './theme'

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
  'foreign-server': 'the agent already has its own MCP server with this name',
  'unreadable-json': 'not valid JSON, fix the file and run sync again',
  'unreadable-config': 'the config of the agent cannot be read, fix the file and run sync again',
} satisfies Record<ConflictKind, string>

export function renderSync(outcomes: TargetOutcome[], theme: Theme): string[] {
  const lines: string[] = []

  for (const outcome of outcomes) {
    switch (outcome.kind) {
      case 'home-missing':
        lines.push(theme.muted(`${outcome.targetId}: skipped, ${outcome.home} does not exist`))
        break
      case 'planned':
        lines.push(
          `${theme.accent(outcome.plan.targetId)} ${theme.muted(`(${outcome.plan.home})`)}`,
          ...renderCollected(outcome.collected, 'collect', theme),
          ...renderPending(outcome.plan, theme),
          ...renderMcpNotices(outcome.notices, theme),
        )
        break
      case 'applied':
        lines.push(
          ...renderApplied(outcome.plan, outcome.result, theme),
          ...renderCollected(outcome.collected, 'collected', theme),
          ...renderMcpNotices(outcome.notices, theme),
        )
        break
    }
  }

  const copies = collectCopyWarnings(outcomes)
  if (copies.length > 0) {
    lines.push(
      `${theme.warning('warning:')} ${copies.length} skill folders are copies, not links (LINK_FELL_BACK_TO_COPY). Run "agents-hub doctor" for details.`,
      ...copies.map((copy) => `  ${copy.path}: ${copy.reason}`),
    )
  }

  return lines
}

// The wizard's plan: skills are counted, because a line for each would push the question away.
export function renderPlanSummary(outcomes: TargetOutcome[], theme: Theme): string[] {
  const lines: string[] = []

  for (const outcome of outcomes) {
    if (outcome.kind !== 'planned') {
      lines.push(...renderSync([outcome], theme))
      continue
    }

    const { plan, collected } = outcome
    const skills = plan.operations.filter(isSkillChange)
    const others = plan.operations.filter((operation) => !isSkillChange(operation))
    const changes = [
      ...countSkillChanges(skills, theme),
      ...describeOperations(others, plan.home, theme),
    ]
    if (changes.length === 0) {
      changes.push(theme.muted('  nothing to change'))
    }

    lines.push(
      `${theme.accent(plan.targetId)} ${theme.muted(`(${plan.home})`)}`,
      ...renderCollected(collected, 'collect', theme),
      ...changes,
    )
  }

  return lines
}

// Only skills are connected with links; instructions and settings are files.
function isSkillChange(operation: Operation): operation is PlacementOperation {
  const isChange = operation.op === 'create' || operation.op === 'update'

  return isChange && operation.entry.kind === 'link'
}

function countSkillChanges(skills: PlacementOperation[], theme: Theme): string[] {
  const replacedCount = skills.filter((skill) => skill.backup).length
  const newCount = skills.length - replacedCount
  const lines: string[] = []

  if (replacedCount > 0) {
    const note = theme.muted('(the current folders go to backups)')
    lines.push(`  ${theme.success('update')} ${countSkills(replacedCount)} ${note}`)
  }
  if (newCount > 0) {
    lines.push(`  ${theme.success('create')} ${countSkills(newCount)}`)
  }

  return lines
}

export function countSkills(count: number): string {
  return count === 1 ? '1 skill' : `${count} skills`
}

export function renderStatus(
  outcomes: TargetOutcome[],
  manifest: Manifest,
  theme: Theme,
): string[] {
  if (outcomes.length === 0) {
    return [theme.muted('No agents are connected. Run "agents-hub" to set them up.')]
  }

  const lines: string[] = []

  for (const outcome of outcomes) {
    if (outcome.kind === 'home-missing') {
      lines.push(theme.muted(`${outcome.targetId}: not installed, ${outcome.home} does not exist`))
      continue
    }

    const { plan } = outcome
    const upToDateCount = plan.operations.filter((operation) => operation.op === 'keep').length
    lines.push(
      `${theme.accent(plan.targetId)} ${theme.muted(`(${plan.home})`)}`,
      theme.muted(`  ${upToDateCount} up to date`),
    )
    lines.push(...renderCollected(outcome.collected, 'collect', theme))
    lines.push(...renderPending(plan, theme))
    lines.push(...renderShippedSkills(outcome.notices, theme))
    lines.push(...renderMcpNotices(outcome.notices, theme))

    const copies = manifest.targets[plan.targetId]?.entries.filter((entry) => entry.kind === 'copy')
    for (const copy of copies ?? []) {
      lines.push(theme.warning(`  copy instead of a link: ${relative(plan.home, copy.path)}`))
    }
  }

  return lines
}

const AUTOSTART_TEXT = {
  installed: 'autostart installed',
  missing: 'autostart not installed',
  unsupported: 'autostart not supported on this system',
  unknown: 'autostart unknown',
} satisfies Record<AutostartState, string>

const WATCHER_TEXT = {
  running: 'watcher running',
  stopped: 'watcher not running',
  unknown: 'watcher unknown',
} satisfies Record<WatcherState, string>

export function renderAutosyncStatus(status: AutosyncStatus): string {
  const state = status.isOn ? 'on' : 'off'
  const origin = status.isChosen ? '' : ' (not chosen here, follows sync.auto)'

  return `Autosync: ${state}${origin}, ${AUTOSTART_TEXT[status.autostart]}, ${WATCHER_TEXT[status.watcher]}`
}

const AUTOSYNC_STEP_TEXT = {
  choice: 'the setting was not saved',
  autostart: 'autostart was not changed',
  'git-hooks': 'git hooks of the hub were not installed',
  'session-hooks': "some hooks stay in the agents' settings",
} satisfies Record<AutosyncStep, string>

export function renderAutosyncFailures(failures: StepFailure[], theme: Theme): string[] {
  return failures.map(
    ({ step, message }) => `${theme.error('error:')} ${AUTOSYNC_STEP_TEXT[step]}: ${message}`,
  )
}

// Skills found only in this agent: they move to the hub, and every agent gets them from there.
function renderCollected(
  collected: CollectedSkill[],
  verb: 'collect' | 'collected',
  theme: Theme,
): string[] {
  return collected.map(
    ({ name }) => `  ${theme.success(verb)} skill ${name} ${theme.muted('(into the hub)')}`,
  )
}

// A hub skill the agent ships itself stays with the agent's copy; status says why it is missing.
function renderShippedSkills(notices: AdapterNotice[], theme: Theme): string[] {
  return notices
    .filter((notice) => notice.code === SKILL_BUILT_INTO_AGENT)
    .map((notice) => theme.muted(`  ${notice.message}`))
}

function renderMcpNotices(notices: AdapterNotice[], theme: Theme): string[] {
  return notices
    .filter(({ code }) => code === MCP_SERVER_UNSUPPORTED || code === MCP_AGENT_UNSUPPORTED)
    .map((notice) => theme.warning(`  ${notice.message}`))
}

const DIAGNOSTIC_ROLE = {
  ok: 'success',
  warn: 'warning',
  error: 'error',
} satisfies Record<DiagnosticLevel, ColorRole>

export function renderDiagnostics(diagnostics: Diagnostic[], theme: Theme): string[] {
  return diagnostics.map((diagnostic) => {
    const level = theme[DIAGNOSTIC_ROLE[diagnostic.level]](diagnostic.level.padEnd(5))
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

function renderApplied(plan: TargetPlan, result: ApplyResult, theme: Theme): string[] {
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

  let summary = theme.muted('nothing to change')
  if (parts.length > 0) {
    summary = theme.success(parts.join(', '))
  }

  const lines = [`${theme.accent(plan.targetId)}: ${summary}`]
  for (const skipped of result.skipped) {
    lines.push(
      theme.warning(
        `  left as is: ${describePlace(skipped, plan.home)}, ${CONFLICT_TEXT[skipped.reason]}`,
      ),
    )
  }
  for (const failure of result.failures) {
    lines.push(theme.error(`  failed: ${describePlace(failure, plan.home)}: ${failure.error}`))
  }

  return lines
}

function renderPending(plan: TargetPlan, theme: Theme): string[] {
  const lines = describeOperations(plan.operations, plan.home, theme)
  if (lines.length === 0) {
    return [theme.muted('  nothing to change')]
  }

  return lines
}

function describeOperations(operations: Operation[], home: string, theme: Theme): string[] {
  return operations
    .map((operation) => describePending(operation, home, theme))
    .filter((line) => line !== undefined)
}

function describePending(operation: Operation, home: string, theme: Theme): string | undefined {
  switch (operation.op) {
    case 'keep':
    case 'forget':
      return undefined
    case 'skip':
      return theme.warning(
        `  left as is: ${describePlace(operation, home)}, ${CONFLICT_TEXT[operation.reason]}`,
      )
    case 'remove':
      return `  ${theme.error('remove')} ${describeEntry(operation.entry, home)}`
    case 'create':
    case 'update': {
      const path = describeEntry(operation.entry, home)
      if (operation.backup) {
        return `  ${theme.success(operation.op)} ${path} ${theme.muted('(the current file goes to backups)')}`
      }

      return `  ${theme.success(operation.op)} ${path}`
    }
  }
}

function describeEntry(
  entry: PlacementOperation['entry'] | CleanupOperation['entry'],
  home: string,
): string {
  const server = entry.kind === 'mcp-server' ? entry.name : undefined

  return describePlace({ path: entry.path, server }, home)
}

function describePlace({ path, server }: { path: string; server?: string }, home: string): string {
  if (server === undefined) {
    return relative(home, path)
  }

  return `MCP server ${server}`
}

function describeCount(count: number | undefined, label: string): string | undefined {
  if (count === undefined || count === 0) {
    return undefined
  }

  return `${count} ${label}`
}

const IMPORT_SKIP_TEXT = {
  'name-conflict': 'the hub already has a different skill with this name, kept the hub one',
  'agents-differ': 'agents have different skills with this name, none was imported',
  'file-exists': 'the hub already has a different file with this name, not imported',
  'broken-link': 'the link points nowhere, not imported',
  link: 'a link to a folder managed elsewhere, not imported',
  'git-clone': 'a git clone, not imported; share it with "agents-hub add <owner/repo>"',
  secrets: 'has a .env file, not imported to keep secrets out of the hub',
} satisfies Record<ImportSkipReason, string>

export function renderImportWarnings(skipped: ImportSkip[], theme: Theme): string[] {
  return skipped.map((skip) =>
    theme.warning(`${skip.targetId}: ! ${skip.path}: ${IMPORT_SKIP_TEXT[skip.reason]}`),
  )
}

export function renderImportItems(items: ImportItem[], theme: Theme): string[] {
  return items.map((item) => {
    const what = item.kind === 'instructions' ? item.destination : `skill ${item.name}`
    const mark = item.isNew ? theme.success('+') : theme.muted('=')
    const note = describeImportItem(item)
    return `${item.targetId}: ${mark} ${what} ${theme.muted(`(from ${item.original}${note})`)}`
  })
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

export function renderImport(plan: ImportPlan, theme: Theme): string[] {
  if (plan.items.length === 0 && plan.skipped.length === 0) {
    return [theme.muted('nothing to import')]
  }

  const lines = [
    ...renderImportItems(plan.items, theme),
    ...renderImportWarnings(plan.skipped, theme),
    ...renderSectionConflicts(plan.items, theme),
  ]

  if (plan.items.length > 0) {
    lines.push(
      theme.muted('Next: "agents-hub sync" backs up the originals and replaces them with links.'),
    )
  }

  return lines
}

const EJECT_CHANGE_TEXT = {
  'copy-link': 'replace link with a copy',
  'rewrite-file': 'make instructions standalone',
  'remove-json-item': 'remove hub hook',
  'keep-copy': 'keep existing copy',
  'keep-mcp-server': 'keep MCP server',
  'forget-adopted': 'keep adopted original',
  'forget-missing': 'forget missing entry',
  'user-modified': 'keep user-modified entry',
  'unreadable-json': 'keep unreadable settings',
} satisfies Record<EjectChange, string>

export function renderEjectItems(items: EjectItem[], theme: Theme): string[] {
  return items.map(
    (item) =>
      `  ${item.targetId}: ${EJECT_CHANGE_TEXT[item.change]}: ${theme.muted(item.server ?? item.path)}`,
  )
}

export function renderRemovedHooks(hooks: HookResult[]): string[] {
  return hooks
    .filter((hook) => hook.change === 'removed')
    .map((hook) => `remove git hook: ${hook.path}`)
}

export function renderEjectPlan(plan: EjectPlan, theme: Theme): string[] {
  const lines = [theme.warning('Dry run: planned changes')]

  if (plan.autosync.isTurnedOff) {
    lines.push('turn off autosync: no agent stays connected')
  }
  for (const id of plan.targetIds) {
    lines.push(`eject ${theme.accent(id)}`)
  }
  lines.push(...renderEjectItems(plan.items, theme))
  const hookLines = renderRemovedHooks(plan.hooks)
  lines.push(...hookLines)

  const hasChanges = plan.targetIds.length > 0 || plan.autosync.isTurnedOff || hookLines.length > 0
  if (!hasChanges) {
    lines.push(theme.muted('nothing to eject'))
  }

  return lines
}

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
