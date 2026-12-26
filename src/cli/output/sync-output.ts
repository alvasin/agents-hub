import { relative } from 'node:path'
import type { AdapterNotice } from '../../adapters/agent-adapter'
import type { UnavailableSource } from '../../core/sources/restore-sources'
import type { Manifest } from '../../core/state/manifest'
import type { ApplyResult } from '../../core/sync/apply-plan'
import type { CollectedSkill } from '../../core/sync/collect-skills'
import type { ConflictKind } from '../../core/sync/entry-state'
import type { CleanupOperation, Operation, PlacementOperation } from '../../core/sync/operation'
import type { TargetPlan } from '../../core/sync/plan-target'
import { MCP_AGENT_UNSUPPORTED, MCP_SERVER_UNSUPPORTED } from '../../core/sync/prepare-mcp'
import { SKILL_BUILT_INTO_AGENT } from '../../core/sync/prepare-targets'
import type { SyncAfterChange } from '../../core/sync/sync-after-change'
import type { SyncResult, TargetOutcome } from '../../core/sync/sync-hub'
import type { HubError } from '../../platform/errors'
import { countSkills } from './count-skills'
import type { Theme } from './theme'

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

export function renderSync({ targets, unavailableSources }: SyncResult, theme: Theme): string[] {
  return [...renderTargets(targets, theme), ...renderUnavailableSources(unavailableSources, theme)]
}

function renderTargets(outcomes: TargetOutcome[], theme: Theme): string[] {
  const lines: string[] = []

  for (const outcome of outcomes) {
    switch (outcome.kind) {
      case 'home-missing':
        lines.push(theme.muted(`${outcome.targetId}: skipped, ${outcome.home} does not exist`))
        break
      case 'failed':
        lines.push(renderFailedTarget(outcome.targetId, outcome.error, theme))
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
export function renderPlanSummary(
  { targets, unavailableSources }: SyncResult,
  theme: Theme,
): string[] {
  const lines: string[] = []

  for (const outcome of targets) {
    if (outcome.kind !== 'planned') {
      lines.push(...renderTargets([outcome], theme))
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
  lines.push(...renderUnavailableSources(unavailableSources, theme))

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

export function renderStatus(
  { targets, unavailableSources }: SyncResult,
  manifest: Manifest,
  theme: Theme,
): string[] {
  const lines = renderUnavailableSources(unavailableSources, theme)
  if (targets.length === 0) {
    return [theme.muted('No agents are connected. Run "agents-hub" to set them up.'), ...lines]
  }

  for (const outcome of targets) {
    if (outcome.kind === 'home-missing') {
      lines.push(theme.muted(`${outcome.targetId}: not installed, ${outcome.home} does not exist`))
      continue
    }
    if (outcome.kind === 'failed') {
      lines.push(renderFailedTarget(outcome.targetId, outcome.error, theme))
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

export function renderUnavailableSources(sources: UnavailableSource[], theme: Theme): string[] {
  return sources.flatMap(({ error, hasCopy }) => {
    const consequence = hasCopy
      ? 'The version downloaded earlier stays in use.'
      : 'Its skills are not on this computer. Links to them are left as they are.'

    return [`${theme.warning('warning:')} ${error.message}`, theme.muted(`  ${consequence}`)]
  })
}

function renderFailedTarget(targetId: string, error: HubError, theme: Theme): string {
  return `${theme.accent(targetId)}: ${theme.error(`not synced: ${error.message}`)}`
}

export function describeFailedSync(error: HubError): string {
  const lines = ['The hub is changed, but the agents are not synced:', error.message]

  if (error.code === 'CONFIG_INVALID') {
    lines.push('If another computer has a newer agents-hub, update it here too.')
  }
  lines.push('Then run "agents-hub sync".')

  return lines.join('\n')
}

// The error stands next to what the command has done, so scripts can tell it from a command
// that changed nothing.
export function toSyncJson(sync: SyncAfterChange): SyncResult & { error?: HubError } {
  if (sync.kind === 'failed') {
    return { targets: [], unavailableSources: [], error: sync.error }
  }

  return { targets: sync.targets, unavailableSources: sync.unavailableSources }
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
