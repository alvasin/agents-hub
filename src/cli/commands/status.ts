import type { Command } from 'commander'
import { readManifest } from '../../core/sync/manifest'
import { syncHub } from '../../core/sync/sync-hub'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { renderStatus } from '../output'
import { EXIT_OK, runCommand } from '../run-command'

export function registerStatusCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('status')
    .description('show what is connected and what is waiting for sync')
    .action(
      runCommand(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const outcomes = await syncHub(context, { dryRun: true, targetIds: [], now: io.now() })
        const manifest = await readManifest(context.hubDir)

        if (options.json === true) {
          io.stdout(JSON.stringify({ targets: outcomes, manifest }, null, 2))
        } else {
          for (const line of renderStatus(outcomes, manifest, io.theme)) {
            io.stdout(line)
          }
        }

        return EXIT_OK
      }),
    )
}
