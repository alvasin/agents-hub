import type { PluginFailure } from '../../core/plugins/agent-program'
import type { MarketplaceStep, PluginPlan, PluginStep } from '../../core/plugins/plan-plugins'
import type { PluginSyncResult, PluginTargetOutcome } from '../../core/plugins/sync-plugins'
import type { Theme } from './theme'

export function renderPluginSync(result: PluginSyncResult, theme: Theme): string[] {
  if (result.kind === 'no-list') {
    return [theme.muted('The hub has no list of plugins. Add "plugins" to agents-hub.yaml.')]
  }

  if (result.targets.length === 0) {
    return [theme.muted('No agents are connected. Run "agents-hub" to set them up.')]
  }

  return result.targets.flatMap((target) => renderTarget(target, theme))
}

function renderTarget(target: PluginTargetOutcome, theme: Theme): string[] {
  switch (target.kind) {
    case 'unsupported':
      return [
        theme.muted(
          `${target.targetId}: skipped, plugins of ${target.agent} are not supported yet`,
        ),
      ]
    case 'home-missing':
      return [theme.muted(`${target.targetId}: skipped, ${target.home} does not exist`)]
    case 'failed':
      return [
        renderHeader(target, theme),
        renderFailure('cannot check plugins', target.error, theme),
      ]
    case 'checked':
      return [renderHeader(target, theme), ...renderPlan(target, theme)]
  }
}

function renderHeader(target: { targetId: string; home: string }, theme: Theme): string {
  return `${theme.accent(target.targetId)} ${theme.muted(`(${target.home})`)}`
}

function renderPlan({ marketplaces, plugins, notInList }: PluginPlan, theme: Theme): string[] {
  const lines = [
    ...marketplaces.map((step) => renderMarketplace(step, theme)),
    ...plugins.flatMap((step) => renderPlugin(step, theme)),
  ]

  const presentCount = plugins.filter(({ status }) => status === 'present').length
  if (presentCount > 0) {
    lines.push(theme.muted(`  ${presentCount} already installed`))
  }
  if (plugins.length === 0) {
    lines.push(theme.muted('  the workspace of this agent selects no plugins'))
  }

  for (const id of notInList) {
    lines.push(theme.muted(`  ${id} is installed but not in the list, left as it is`))
  }

  return lines
}

const MARKETPLACE_VERB = {
  add: { planned: 'add', done: 'added' },
  restore: { planned: 'restore', done: 'restored' },
} satisfies Record<MarketplaceStep['action'], Record<'planned' | 'done', string>>

function renderMarketplace({ name, action, status, error }: MarketplaceStep, theme: Theme): string {
  if (status === 'failed') {
    return renderFailure(`marketplace ${name}`, error, theme)
  }

  return `  ${theme.success(MARKETPLACE_VERB[action][status])} marketplace ${name}`
}

// Installed plugins are counted, not listed.
function renderPlugin({ id, status, error }: PluginStep, theme: Theme): string[] {
  switch (status) {
    case 'present':
      return []
    case 'planned':
      return [`  ${theme.success('install')} ${id}`]
    case 'done':
      return [`  ${theme.success('installed')} ${id}`]
    case 'unknown':
      return [
        `  ${theme.warning('check')} ${id} ${theme.muted('(after the marketplace is restored)')}`,
      ]
    case 'failed':
      return [renderFailure(id, error, theme)]
  }
}

function renderFailure(subject: string, error: PluginFailure | undefined, theme: Theme): string {
  return `  ${theme.error('failed')} ${subject}: ${error?.message ?? 'unknown error'}`
}
