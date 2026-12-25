import type {
  AutostartState,
  AutosyncStatus,
  WatcherState,
} from '../../core/autosync/read-autosync-status'
import type {
  AutosyncStep,
  AutosyncTurnedOff,
  AutosyncTurnedOn,
  StepFailure,
} from '../../core/autosync/switch-autosync'
import type { CliIo } from '../runtime/cli-io'
import type { Theme } from './theme'

// The command, the menu and the setup wizard tell about the result in the same words.
export function printTurnedOn(io: CliIo, result: AutosyncTurnedOn): void {
  for (const line of renderTurnedOn(result, io.theme)) {
    io.stdout(line)
  }
  for (const line of renderAutosyncFailures(result.failures, io.theme)) {
    io.stderr(line)
  }
}

export function printTurnedOff(io: CliIo, result: AutosyncTurnedOff): void {
  for (const line of renderTurnedOff(result)) {
    io.stdout(line)
  }
  for (const line of renderAutosyncFailures(result.failures, io.theme)) {
    io.stderr(line)
  }
}

function renderTurnedOn({ autostart, gitHooks }: AutosyncTurnedOn, theme: Theme): string[] {
  const lines: string[] = []

  if (autostart === 'installed') {
    lines.push('autosync on: it runs in the background and starts with the system')
  } else {
    lines.push('autosync on, but only hooks sync, there is no background process')
    if (autostart === 'unsupported') {
      lines.push(theme.warning('  background sync is not supported on this system yet'))
    }
    lines.push('  run "agents-hub sync" once to put the hooks into the agents')
  }

  for (const hook of gitHooks) {
    if (hook.change === 'foreign') {
      lines.push(theme.warning(`  git hook left as is, it is not ours: ${hook.path}`))
    }
  }

  return lines
}

function renderTurnedOff({ failures, removedHooks, isHubMissing }: AutosyncTurnedOff): string[] {
  const isSaved = failures.every((failure) => failure.step !== 'choice')
  const lines = isSaved ? ['autosync off: from now on only you start a sync'] : []

  for (const path of removedHooks) {
    lines.push(`  removed the hub hook from ${path}`)
  }
  if (isHubMissing) {
    lines.push("  hub not found: hooks it added to the agents' settings may still be there")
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
