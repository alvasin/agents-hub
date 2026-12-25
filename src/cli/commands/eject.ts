import type { Command } from 'commander'
import { ejectAgents } from '../../core/eject/eject-agents'
import { renderEjected } from '../output/agents-output'
import { renderAutosyncFailures } from '../output/autosync-output'
import { renderEjectFailures, renderEjectPlan } from '../output/eject-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'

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

        const hasFailures = plan.failures.length > 0 || plan.autosync.failures.length > 0
        const exitCode = hasFailures ? EXIT_ERROR : EXIT_OK
        if (options.json === true) {
          io.stdout(JSON.stringify(plan, null, 2))
          return exitCode
        }

        const lines = isDryRun ? renderEjectPlan(plan, io.theme) : renderEjected(plan, io.theme)
        for (const line of lines) {
          io.stdout(line)
        }
        const errorLines = [
          ...renderEjectFailures(plan.failures, io.theme),
          ...renderAutosyncFailures(plan.autosync.failures, io.theme),
        ]
        for (const line of errorLines) {
          io.stderr(line)
        }

        return exitCode
      }),
    )
}
