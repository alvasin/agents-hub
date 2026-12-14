import type { Command } from 'commander'
import { syncHub } from '../../core/sync/sync-hub'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { collectCopyWarnings, hasFailures, renderSync } from '../output'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../run-command'

interface SyncCommandOptions {
  dryRun?: boolean
  target?: string[]
  auto?: boolean
}

export function registerSyncCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('sync')
    .description('connect instructions and skills from the hub to every agent')
    .option('--dry-run', 'show the plan without changing anything')
    .option('--target <ids...>', 'sync only these targets')
    .option('--quiet', 'print only errors')
    .option('--auto', 'run from a hook: do nothing when sync.auto is off')
    .action(
      runCommand<SyncCommandOptions>(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const outcomes = await syncHub(context, {
          dryRun: options.dryRun === true,
          targetIds: options.target ?? [],
          isAutomatic: options.auto === true,
          now: io.now(),
        })

        if (options.json === true) {
          const warnings = collectCopyWarnings(outcomes)
          io.stdout(JSON.stringify({ targets: outcomes, warnings }, null, 2))
        } else if (options.quiet !== true) {
          for (const line of renderSync(outcomes)) {
            io.stdout(line)
          }
        }

        if (hasFailures(outcomes)) {
          return EXIT_ERROR
        }

        return EXIT_OK
      }),
    )
}
