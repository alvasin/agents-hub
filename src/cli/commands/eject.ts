import type { Command } from 'commander'
import { ejectAgents } from '../../core/eject/eject-agents'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { renderEject } from '../output'
import { EXIT_OK, runCommand } from '../run-command'

interface EjectCommandOptions {
  dryRun?: boolean
  target?: string[]
}

export function registerEjectCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('eject')
    .description('make agents independent of the hub')
    .option('--dry-run', 'show what would be ejected without changing anything')
    .option('--target <ids...>', 'eject only these targets')
    .action(
      runCommand<EjectCommandOptions>(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const plan = await ejectAgents(context, {
          dryRun: options.dryRun === true,
          targetIds: options.target ?? [],
        })

        if (options.json === true) {
          io.stdout(JSON.stringify(plan, null, 2))
          return EXIT_OK
        }

        for (const line of renderEject(plan, options.dryRun === true, io.theme)) {
          io.stdout(line)
        }

        return EXIT_OK
      }),
    )
}
