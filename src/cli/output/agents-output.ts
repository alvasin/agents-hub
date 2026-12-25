import type { ConnectionPlan } from '../../core/agents/connect-agent'
import type { AvailableAgent } from '../../core/agents/list-agents'
import type { EjectPlan } from '../../core/eject/eject-agents'
import type { EjectChange, EjectItem } from '../../core/eject/plan-eject'
import { countSkills } from './count-skills'
import { renderEjectItems, renderRemovedHooks } from './eject-output'
import { renderImportWarnings, renderSectionConflicts } from './import-output'
import { COPY_REASON_TEXT } from './skill-library-output'
import type { Theme } from './theme'

export function renderConnectionPlan(
  plan: ConnectionPlan,
  keptSkills: ReadonlyMap<string, string>,
  agent: AvailableAgent,
  theme: Theme,
): string[] {
  const { receivedCount, sharedNames, leftSkills, instructions } = plan
  const lines = [`Gets from the hub: ${countSkills(receivedCount)}`]

  if (sharedNames.length > 0) {
    lines.push(`Shares with every agent: ${sharedNames.join(', ')}`)
  }
  for (const [name, from] of keptSkills) {
    lines.push(`Every agent uses ${name} from ${from}`)
  }
  for (const { name, reason } of leftSkills) {
    lines.push(`Stays as it is: ${name} (${COPY_REASON_TEXT[reason]})`)
  }
  if (instructions.items.some((item) => item.isNew)) {
    lines.push('Its instructions are added to the shared ones, every agent will read them')
  }
  if (agent.readsSkillsOf.length > 0) {
    const sources = agent.readsSkillsOf.join(', ')
    lines.push(theme.warning(`It already reads ${sources} skills, so they may show up twice`))
  }

  return [
    ...lines,
    ...renderImportWarnings(instructions.skipped, theme),
    ...renderSectionConflicts(instructions.items, theme),
  ]
}

export function renderDisconnection({ items, autosync }: EjectPlan): string[] {
  const kept = describeKept(items)
  const lines = [
    'Later changes in the hub will not reach it.',
    'Other agents and the hub stay as they are.',
  ]
  if (autosync.isTurnedOff) {
    lines.push('Autosync will be turned off: no agent stays connected.')
  }
  if (kept === undefined) {
    return ['Nothing in it comes from the hub yet.', ...lines]
  }

  return [`It keeps its own copies of ${kept}.`, ...lines]
}

// Changes the summary covers. The rest need attention and keep a line of their own.
const SUMMARIZED_CHANGES: EjectChange[] = [
  'copy-link',
  'keep-copy',
  'rewrite-file',
  'remove-json-item',
]

export function renderEjected(plan: EjectPlan, theme: Theme): string[] {
  const lines: string[] = []

  for (const targetId of plan.targetIds) {
    const items = plan.items.filter((item) => item.targetId === targetId)
    const kept = describeKept(items)
    const result = kept === undefined ? 'nothing in it came from the hub' : `keeps ${kept}`
    const others = items.filter((item) => !SUMMARIZED_CHANGES.includes(item.change))
    lines.push(
      `${theme.success('disconnected')} ${theme.accent(targetId)}: ${result}`,
      ...renderEjectItems(others, theme),
    )
  }

  if (plan.autosync.isTurnedOff) {
    const reason = plan.failures.length === 0 ? ': no agent stays connected' : ''
    lines.push(`autosync turned off${reason}`)
  }
  lines.push(...renderRemovedHooks(plan.hooks))
  if (lines.length === 0 && plan.failures.length === 0) {
    return [theme.muted('nothing to eject')]
  }

  return lines
}

function describeKept(items: EjectItem[]): string | undefined {
  const countChanges = (...changes: EjectChange[]) =>
    items.filter((item) => changes.includes(item.change)).length
  const skillCount = countChanges('copy-link', 'keep-copy')
  const kept: string[] = []
  if (skillCount > 0) {
    kept.push(countSkills(skillCount))
  }
  if (countChanges('rewrite-file') > 0) {
    kept.push('the instructions')
  }

  return kept.length === 0 ? undefined : kept.join(' and ')
}
