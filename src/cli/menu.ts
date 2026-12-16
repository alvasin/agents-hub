import { type Command, CommanderError } from 'commander'
import { loadHubConfig } from '../core/config/load-config'
import { describeSource } from '../core/sources/restore-sources'
import { HubError } from '../platform/errors'
import type { CliIo } from './cli-io'
import { createCliContext, type GlobalOptions } from './create-context'
import { globalCommandOptions } from './prompts'
import { reportError } from './run-command'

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
  { value: 'update', label: 'Update sources', hint: 'pull the latest skills from remote sources' },
  {
    value: 'remove',
    label: 'Remove a source',
    hint: 'stop using a remote source and unlink its skills',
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

    const program = createProgram(io, () => {})
    program.exitOverride()
    for (const command of program.commands) {
      command.exitOverride()
    }
    try {
      await program.parseAsync(['node', 'agents-hub', ...globalCommandOptions(options), ...args])
    } catch (error) {
      if (!(error instanceof CommanderError)) {
        throw error
      }
    }
  }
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

    return await io.prompts.select(
      'Choose a source to remove',
      sources.map((source) => ({ value: source, label: source })),
    )
  } catch (error) {
    if (!(error instanceof HubError)) {
      throw error
    }

    reportError(io, error, options)
    return undefined
  }
}
