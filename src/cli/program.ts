import { Command } from 'commander'
import packageJson from '../../package.json' with { type: 'json' }
import { findHubDir } from '../core/hub-location'
import { HubError } from '../platform/errors'
import { getOsAdapter } from '../platform/os/os-adapter'
import { registerAddCommand } from './commands/add'
import { registerDoctorCommand } from './commands/doctor'
import { registerEjectCommand } from './commands/eject'
import { registerImportCommand } from './commands/import'
import { registerInitCommand } from './commands/init'
import { registerPluginsCommand } from './commands/plugins'
import { registerPullCommand } from './commands/pull'
import { registerPushCommand } from './commands/push'
import { registerRemoteCommand } from './commands/remote'
import { registerRemoveCommand } from './commands/remove'
import { registerSearchCommand } from './commands/search'
import { registerSettingsCommand } from './commands/settings'
import { registerSkillsCommand } from './commands/skills'
import { registerStatusCommand } from './commands/status'
import { registerSyncCommand } from './commands/sync'
import { registerUpdateCommand } from './commands/update'
import { registerWatchCommand } from './commands/watch'
import { showMenu } from './menus/menu'
import { runOnboarding } from './menus/onboarding'
import { type CliIo, createProcessIo } from './runtime/cli-io'
import type { GlobalOptions } from './runtime/global-options'
import { isInteractive } from './runtime/interaction'

export function createProgram(
  io: CliIo = createProcessIo(),
  setExitCode: (code: number) => void = (code) => {
    process.exitCode = code
  },
): Command {
  const program = new Command()

  program
    .name('agents-hub')
    .description(packageJson.description)
    .version(packageJson.version, '-v, --version')
    .option('--hub <dir>', 'hub folder (default: AGENTS_HUB_DIR or the folder saved by init)')
    .option('--no-interactive', 'disable interactive prompts')
    .option('--json', 'print machine-readable output')
    .option('--verbose', 'print the detailed log to the terminal')

  registerInitCommand(program, io, setExitCode)
  registerImportCommand(program, io, setExitCode)
  registerEjectCommand(program, io, setExitCode)
  registerSyncCommand(program, io, setExitCode)
  registerWatchCommand(program, io, setExitCode)
  registerSearchCommand(program, io, setExitCode)
  registerAddCommand(program, io, setExitCode)
  registerUpdateCommand(program, io, setExitCode)
  registerRemoveCommand(program, io, setExitCode)
  registerSkillsCommand(program, io, setExitCode)
  registerPluginsCommand(program, io, setExitCode)
  registerStatusCommand(program, io, setExitCode)
  registerDoctorCommand(program, io, setExitCode)
  registerRemoteCommand(program, io, setExitCode)
  registerPushCommand(program, io, setExitCode)
  registerPullCommand(program, io, setExitCode)
  registerSettingsCommand(program, io, setExitCode)

  program.allowExcessArguments().action(async () => {
    if (program.args.length > 0) {
      const command = program as Command & { unknownCommand(): never }
      command.unknownCommand()
    }

    const options = program.opts()
    if (!isInteractive(io, options)) {
      program.help({ error: true })
    }

    if (await needsOnboarding(io, options)) {
      const isComplete = await runOnboarding(io, options)
      if (!isComplete) {
        setExitCode(0)
        return
      }
    }

    await showMenu(io, options, createProgram)
    setExitCode(0)
  })

  return program
}

async function needsOnboarding(io: CliIo, options: GlobalOptions): Promise<boolean> {
  try {
    await findHubDir({
      flag: options.hub,
      cwd: io.cwd,
      environment: { homeDir: io.homeDir, env: io.env },
      os: getOsAdapter(),
    })
    return false
  } catch (error) {
    if (error instanceof HubError && error.code === 'HUB_NOT_FOUND') {
      return true
    }

    throw error
  }
}
