import type { Command } from 'commander'
import { ejectAgents } from '../../core/eject/eject-agents'
import { renderEjected } from '../agents-output'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { renderEjectPlan } from '../output'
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
        const isDryRun = options.dryRun === true
        const plan = await ejectAgents(context, {
          dryRun: isDryRun,
          targetIds: options.target ?? [],
        })

        if (options.json === true) {
          io.stdout(JSON.stringify(plan, null, 2))
          return EXIT_OK
        }

        const lines = isDryRun ? renderEjectPlan(plan, io.theme) : renderEjected(plan, io.theme)
        for (const line of lines) {
          io.stdout(line)
        }

        return EXIT_OK
      }),
    )
}
