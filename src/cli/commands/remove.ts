import type { Command } from 'commander'
import { removeSource } from '../../core/changes/manage-sources'
import { hasFailedSync } from '../../core/sync/sync-after-change'
import { toSyncJson } from '../output/sync-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { askForMissing } from '../runtime/interaction'
import { globalCommandOptions, printCommand } from '../runtime/print-command'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'
import { showSync } from '../runtime/show-sync'

export function registerRemoveCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('remove')
    .argument('[source]', 'source as shown by update, e.g. "owner/repo"')
    .description('remove a remote skill source and disconnect its skills from the agents')
    .action(
      runCommand(io, setExitCode, async (options, args) => {
        const input = await askForMissing(io, options, args[0] as string | undefined, 'source')
        if (input === undefined) {
          return EXIT_OK
        }

        if (args[0] === undefined) {
          printCommand(io, [...globalCommandOptions(options), 'remove', input])
        }

        const context = await createCliContext(options, io)
        const { id, sync } = await removeSource(context, input, io.now())

        if (options.json === true) {
          io.stdout(JSON.stringify({ removed: id, ...toSyncJson(sync) }, null, 2))
        } else {
          io.stdout(io.theme.success(`removed ${id}`))
          showSync(io, options, sync, 'Sync')
        }

        if (hasFailedSync(sync)) {
          return EXIT_ERROR
        }

        return EXIT_OK
      }),
    )
}
