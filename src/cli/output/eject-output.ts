import type { EjectFailure, EjectPlan } from '../../core/eject/eject-agents'
import type { EjectChange, EjectItem } from '../../core/eject/plan-eject'
import type { HookResult } from '../../core/init/git-hooks'
import type { Theme } from './theme'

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
  if (!hasChanges && plan.failures.length === 0) {
    lines.push(theme.muted('nothing to eject'))
  }

  return lines
}

export function renderEjectFailures(failures: EjectFailure[], theme: Theme): string[] {
  return failures.map(
    ({ targetId, error }) =>
      `${theme.error('error:')} ${targetId} stays connected: ${error.message}`,
  )
}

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
