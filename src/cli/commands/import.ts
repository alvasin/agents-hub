import type { Command } from 'commander'
import { importAgents } from '../../core/import/import-agents'
import { renderImport } from '../output/import-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { EXIT_OK, runCommand } from '../runtime/run-command'

interface ImportCommandOptions {
  dryRun?: boolean
  target?: string[]
}

export function registerImportCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('import')
    .description('copy instructions and skills the agents already have into the hub')
    .option('--dry-run', 'show what would be imported without changing anything')
    .option('--target <ids...>', 'import only from these targets')
    .action(
      runCommand<ImportCommandOptions>(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const plan = await importAgents(context, {
          dryRun: options.dryRun === true,
          targetIds: options.target ?? [],
          now: io.now(),
        })

        if (options.json === true) {
          io.stdout(JSON.stringify(plan, null, 2))
          return EXIT_OK
        }

        for (const line of renderImport(plan, io.theme)) {
          io.stdout(line)
        }

        return EXIT_OK
      }),
    )
}
