import type { Command } from 'commander'
import { diagnoseHub } from '../../core/diagnose-hub'
import { renderDiagnostics } from '../output/doctor-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'

export function registerDoctorCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('doctor')
    .description('check the hub, its config and every agent')
    .action(
      runCommand(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const diagnostics = await diagnoseHub(context, io.now())

        if (options.json === true) {
          io.stdout(JSON.stringify({ diagnostics }, null, 2))
        } else {
          for (const line of renderDiagnostics(diagnostics, io.theme)) {
            io.stdout(line)
          }
        }

        const hasErrors = diagnostics.some((diagnostic) => diagnostic.level === 'error')
        if (hasErrors) {
          return EXIT_ERROR
        }

        return EXIT_OK
      }),
    )
}
