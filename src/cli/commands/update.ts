import type { Command } from 'commander'
import { updateSources } from '../../core/changes/manage-sources'
import { hasFailedSync } from '../../core/sync/sync-after-change'
import { renderSourceUpdates } from '../output/sources-output'
import { toSyncJson } from '../output/sync-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { withSpinner } from '../runtime/feedback'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'
import { showSync } from '../runtime/show-sync'

const UPDATE_PROGRESS = {
  start: 'Updating sources',
  success: 'Update complete',
  failure: 'Failed to update sources',
}

const CHECK_PROGRESS = {
  start: 'Checking sources',
  success: 'Dry run: nothing changed',
  failure: 'Failed to check sources',
}

interface UpdateCommandOptions {
  dryRun?: boolean
}

export function registerUpdateCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('update')
    .argument('[source]', 'update only this source, e.g. "owner/repo"')
    .description('move remote skill sources to their newest commit and show what changed')
    .option('--dry-run', 'show the changes without applying them')
    .action(
      runCommand<UpdateCommandOptions>(io, setExitCode, async (options, args) => {
        const context = await createCliContext(options, io)
        const isDryRun = options.dryRun === true
        const query = args[0] === undefined ? undefined : String(args[0])
        const { updates, hasFailedSources, sync } = await withSpinner(
          io,
          options,
          isDryRun ? CHECK_PROGRESS : UPDATE_PROGRESS,
          () => updateSources(context, { query, dryRun: isDryRun, now: io.now() }),
          (result) => result.hasFailedSources || hasFailedSync(result.sync),
        )

        if (options.json === true) {
          io.stdout(JSON.stringify({ updates, ...toSyncJson(sync) }, null, 2))
        } else {
          const changes = renderSourceUpdates(updates, isDryRun, io.theme)
          showSync(io, options, sync, isDryRun ? 'Plan' : 'Update', changes)
        }

        if (hasFailedSources || hasFailedSync(sync)) {
          return EXIT_ERROR
        }

        return EXIT_OK
      }),
    )
}
