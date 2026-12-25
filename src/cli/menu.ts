import { type Command, CommanderError } from 'commander'
import { loadHubConfig } from '../core/config/load-config'
import type { HubContext } from '../core/context'
import { loadMachineSettings, type MachineSettings } from '../core/machine-settings'
import { describeSource } from '../core/sources/restore-sources'
import { HubError } from '../platform/errors'
import { browseAgents } from './agents-menu'
import type { CliIo } from './cli-io'
import { createCliContext, type GlobalOptions, getMachineLookup } from './create-context'
import { globalCommandOptions } from './prompts'
import { reportError } from './run-command'
import { browseSkillLibrary } from './skills-library-menu'

const BACK = 'back'

const MENU_OPTIONS = [
  {
    value: 'sync',
    label: 'Sync agents',
    hint: 'link hub skills and instructions into every agent',
  },
  { value: 'status', label: 'Status', hint: 'show what sync would change, without changing it' },
  { value: 'doctor', label: 'Doctor', hint: 'check the hub, config and agent links for problems' },
  {
    value: 'search',
    label: 'Find and add skills',
    hint: 'search the skills catalog and install one',
  },
  {
    value: 'skills',
    label: 'Skills library',
    hint: 'which skills are shared, which are not and why',
  },
  {
    value: 'agents',
    label: 'Agents',
    hint: 'which agents the hub manages; connect or disconnect one',
  },
  { value: 'update', label: 'Update sources', hint: 'pull the latest skills from remote sources' },
  {
    value: 'remove',
    label: 'Remove a source',
    hint: 'stop using a remote source and unlink its skills',
  },
  {
    value: 'settings',
    label: 'Settings',
    hint: 'debug mode and other preferences of this computer',
  },
  { value: 'quit', label: 'Quit' },
]

type CreateProgram = (io: CliIo, setExitCode: (code: number) => void) => Command

export async function showMenu(
  io: CliIo,
  options: GlobalOptions,
  createProgram: CreateProgram,
): Promise<void> {
  while (true) {
    const choice = await io.prompts.select('What would you like to do?', MENU_OPTIONS)
    if (choice === undefined || choice === 'quit') {
      return
    }

    let args = [choice]
    if (choice === 'remove') {
      const source = await selectSource(io, options)
      if (source === undefined) {
        continue
      }

      args = ['remove', source]
    }

    if (choice === 'skills') {
      const skillArgs = await openScreen(io, options, browseSkillLibrary)
      if (skillArgs === undefined) {
        continue
      }

      args = skillArgs
    }

    if (choice === 'agents') {
      const agentArgs = await openScreen(io, options, browseAgents)
      if (agentArgs === undefined) {
        continue
      }

      args = agentArgs
    }

    if (choice === 'settings') {
      const settingsArgs = await selectSettingsAction(io, options)
      if (settingsArgs === undefined) {
        continue
      }

      args = settingsArgs
    }

    const program = createProgram(io, () => {})
    overrideExits(program)
    try {
      await program.parseAsync(['node', 'agents-hub', ...globalCommandOptions(options), ...args])
    } catch (error) {
      if (!(error instanceof CommanderError)) {
        throw error
      }
    }
  }
}

async function selectSettingsAction(
  io: CliIo,
  options: GlobalOptions,
): Promise<string[] | undefined> {
  let settings: MachineSettings
  try {
    settings = await loadMachineSettings(getMachineLookup(io))
  } catch (error) {
    if (!(error instanceof HubError)) {
      throw error
    }

    reportError(io, error, options)
    return undefined
  }

  const action = await io.prompts.select('Settings', [
    {
      value: 'debug',
      label: `Debug mode: ${settings.isDebug ? 'on' : 'off'}`,
      hint: 'show skills agents ship themselves and the detailed log',
    },
    { value: BACK, label: 'Back' },
  ])
  if (action !== 'debug') {
    return undefined
  }

  return ['settings', 'debug', settings.isDebug ? 'off' : 'on']
}

async function selectSource(io: CliIo, options: GlobalOptions): Promise<string | undefined> {
  try {
    const context = await createCliContext(options, io)
    const config = await loadHubConfig(context)
    const sources = config.sources.remote.map((source) => describeSource(source).id)
    if (sources.length === 0) {
      io.stdout('No remote sources configured.')
      return undefined
    }

    const source = await io.prompts.select('Choose a source to remove', [
      ...sources.map((id) => ({ value: id, label: id })),
      { value: BACK, label: 'Back' },
    ])
    if (source === undefined || source === BACK) {
      return undefined
    }

    const isConfirmed = await io.prompts.confirm(
      `Remove ${source}? Every agent loses the skills that come from it.`,
      { defaultValue: false },
    )

    return isConfirmed === true ? source : undefined
  } catch (error) {
    if (!(error instanceof HubError)) {
      throw error
    }

    reportError(io, error, options)
    return undefined
  }
}

// Commander exits the process on errors and --help; the menu must survive both.
function overrideExits(command: Command): void {
  command.exitOverride()
  for (const subcommand of command.commands) {
    overrideExits(subcommand)
  }
}

type Screen = (
  io: CliIo,
  context: HubContext,
  options: GlobalOptions,
) => Promise<string[] | undefined>

// A screen returns the command to run, or undefined to stay in the menu.
async function openScreen(
  io: CliIo,
  options: GlobalOptions,
  screen: Screen,
): Promise<string[] | undefined> {
  try {
    const context = await createCliContext(options, io)

    return await screen(io, context, options)
  } catch (error) {
    if (!(error instanceof HubError)) {
      throw error
    }

    reportError(io, error, options)
    return undefined
  }
}
