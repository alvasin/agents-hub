import type { Command } from 'commander'
import { updateSources } from '../../core/sources/manage-sources'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { showSummary, withSpinner } from '../feedback'
import { hasFailures, renderSourceUpdates, renderSync } from '../output'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../run-command'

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
        const { updates, outcomes } = await withSpinner(
          io,
          options,
          {
            start: 'Updating sources',
            success: 'Update complete',
            failure: 'Failed to update sources',
          },
          () => updateSources(context, { query, dryRun: isDryRun, now: io.now() }),
          (result) => hasFailures(result.outcomes),
        )

        if (options.json === true) {
          io.stdout(JSON.stringify({ updates, targets: outcomes }, null, 2))
        } else {
          showSummary(
            io,
            options,
            [
              ...renderSourceUpdates(updates, isDryRun, io.theme),
              ...renderSync(outcomes, io.theme),
            ],
            'Update',
          )
        }

        if (hasFailures(outcomes)) {
          return EXIT_ERROR
        }

        return EXIT_OK
      }),
    )
}
