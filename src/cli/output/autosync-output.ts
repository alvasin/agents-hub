import type { AutosyncTurnedOff, AutosyncTurnedOn } from '../../core/autosync/switch-autosync'
import type { CliIo } from '../runtime/cli-io'
import { renderAutosyncFailures } from './output'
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
