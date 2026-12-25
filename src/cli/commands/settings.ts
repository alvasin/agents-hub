import { Argument, type Command } from 'commander'
import { turnAutosyncOff, turnAutosyncOn } from '../../core/autosync/switch-autosync'
import type { HubContext } from '../../core/context'
import { loadMachineSettings, saveMachineSettings } from '../../core/machine-settings'
import { HubError } from '../../platform/errors'
import { printTurnedOff, printTurnedOn } from '../output/autosync-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext, getMachineLookup } from '../runtime/create-context'
import type { GlobalOptions } from '../runtime/global-options'
import { getOwnCommand } from '../runtime/own-command'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'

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
          // null: not chosen on this computer.
          const autosync = settings.isAutosyncOn ?? null
          io.stdout(JSON.stringify({ debug: settings.isDebug, autosync }, null, 2))
          return EXIT_OK
        }

        io.stdout(`debug     ${settings.isDebug ? 'on' : 'off'}`)
        io.stdout(`autosync  ${describeAutosync(settings.isAutosyncOn)}`)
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

  group
    .command('autosync')
    .addArgument(new Argument('<state>').choices(['on', 'off']))
    .description('sync by itself: in the background and from hooks')
    .action(
      runCommand(io, setExitCode, (options, args) => {
        if (args[0] === 'on') {
          return runAutosyncOn(io, options)
        }

        return runAutosyncOff(io, options)
      }),
    )
}

async function runAutosyncOn(io: CliIo, options: GlobalOptions): Promise<number> {
  const context = await createCliContext(options, io)
  const result = await turnAutosyncOn(context, getOwnCommand())
  const exitCode = result.failures.length > 0 ? EXIT_ERROR : EXIT_OK

  if (options.json === true) {
    io.stdout(JSON.stringify({ autosync: true, ...result }, null, 2))
    return exitCode
  }

  printTurnedOn(io, result)

  return exitCode
}

async function runAutosyncOff(io: CliIo, options: GlobalOptions): Promise<number> {
  const hub = await findHub(io, options)
  const result = await turnAutosyncOff(getMachineLookup(io), hub)
  const exitCode = result.failures.length > 0 ? EXIT_ERROR : EXIT_OK

  if (options.json === true) {
    io.stdout(JSON.stringify({ autosync: false, ...result }, null, 2))
    return exitCode
  }

  printTurnedOff(io, result)

  return exitCode
}

// Autosync can be turned off after the hub is gone.
async function findHub(io: CliIo, options: GlobalOptions): Promise<HubContext | undefined> {
  try {
    return await createCliContext(options, io)
  } catch (error) {
    if (error instanceof HubError && error.code === 'HUB_NOT_FOUND') {
      return undefined
    }

    throw error
  }
}

function describeAutosync(isAutosyncOn: boolean | undefined): string {
  if (isAutosyncOn === undefined) {
    return 'not chosen, follows sync.auto in agents-hub.yaml'
  }

  return isAutosyncOn ? 'on' : 'off'
}
