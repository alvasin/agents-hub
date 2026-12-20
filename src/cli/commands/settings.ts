import { Argument, type Command } from 'commander'
import { loadMachineSettings, saveMachineSettings } from '../../core/machine-settings'
import type { CliIo } from '../cli-io'
import { getMachineLookup } from '../create-context'
import { EXIT_OK, runCommand } from '../run-command'

export function registerSettingsCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  const group = program
    .command('settings')
    .description("show this computer's settings (kept outside the hub)")
    .action(
      runCommand(io, setExitCode, async (options) => {
        const settings = await loadMachineSettings(getMachineLookup(io))
        if (options.json) {
          io.stdout(JSON.stringify({ debug: settings.isDebug }, null, 2))
          return EXIT_OK
        }

        io.stdout(`debug  ${settings.isDebug ? 'on' : 'off'}`)
        return EXIT_OK
      }),
    )

  group
    .command('debug')
    .addArgument(new Argument('<state>').choices(['on', 'off']))
    .description('show skills agents ship themselves in skills list and the detailed log')
    .action(
      runCommand(io, setExitCode, async (options, args) => {
        const isDebug = args[0] === 'on'
        const lookup = getMachineLookup(io)
        const settings = await loadMachineSettings(lookup)
        const path = await saveMachineSettings({ ...settings, isDebug }, lookup)
        if (options.json) {
          io.stdout(JSON.stringify({ debug: isDebug, path }, null, 2))
          return EXIT_OK
        }

        io.stdout(`debug mode ${isDebug ? 'on' : 'off'} (${path})`)
        return EXIT_OK
      }),
    )
}
