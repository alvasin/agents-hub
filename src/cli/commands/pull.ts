import type { Command } from 'commander'
import type { HubContext } from '../../core/context'
import { pullHub, type SyncAfterPull, syncAfterPull } from '../../core/remote/pull/pull-hub'
import {
  hasFailedPullSync,
  renderPullOutcome,
  renderSyncAfterPull,
  toPullJson,
} from '../output/pull-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { showSummary, withSpinner } from '../runtime/feedback'
import type { GlobalOptions } from '../runtime/global-options'
import { isInteractive } from '../runtime/interaction'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'
import { showFailedSync } from '../runtime/show-sync'

const SYNC_PROGRESS = {
  start: 'Syncing agents',
  success: 'Agents checked',
  failure: 'Failed to sync agents',
}

export function registerPullCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('pull')
    .description('get the changes of another computer from the git remote and sync the agents')
    .option('--dry-run', 'show what would come; only asks the remote for its new commits')
    .action(
      runCommand<{ dryRun?: boolean }>(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)

        // No spinner: git may ask for a password in the terminal.
        const outcome = await pullHub(context, {
          dryRun: options.dryRun === true,
          canPrompt: isInteractive(io, options),
        })
        if (options.json !== true) {
          for (const line of renderPullOutcome(outcome, io.theme)) {
            io.stdout(line)
          }
        }

        let sync: SyncAfterPull | undefined
        if (outcome.kind === 'pulled') {
          sync = await syncAgents(context, io, options)
        }
        if (options.json === true) {
          io.stdout(JSON.stringify(toPullJson(outcome, sync), null, 2))
        }

        return hasFailedPullSync(sync) ? EXIT_ERROR : EXIT_OK
      }),
    )
}

async function syncAgents(
  context: HubContext,
  io: CliIo,
  options: GlobalOptions,
): Promise<SyncAfterPull> {
  const sync = await withSpinner(
    io,
    options,
    SYNC_PROGRESS,
    () => syncAfterPull(context, io.now()),
    hasFailedPullSync,
  )
  if (options.json === true) {
    return sync
  }

  if (sync.kind === 'failed') {
    showFailedSync(io, sync.error)
  } else {
    showSummary(io, options, renderSyncAfterPull(sync, io.theme), 'Sync')
  }

  return sync
}
