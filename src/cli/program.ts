import { Command } from 'commander'
import packageJson from '../../package.json' with { type: 'json' }
import { type CliIo, createProcessIo } from './cli-io'
import { registerAddCommand } from './commands/add'
import { registerDoctorCommand } from './commands/doctor'
import { registerEjectCommand } from './commands/eject'
import { registerImportCommand } from './commands/import'
import { registerInitCommand } from './commands/init'
import { registerRemoveCommand } from './commands/remove'
import { registerSearchCommand } from './commands/search'
import { registerSkillsCommand } from './commands/skills'
import { registerStatusCommand } from './commands/status'
import { registerSyncCommand } from './commands/sync'
import { registerUpdateCommand } from './commands/update'
import { showMenu } from './menu'
import { isInteractive } from './prompts'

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
  registerSearchCommand(program, io, setExitCode)
  registerAddCommand(program, io, setExitCode)
  registerUpdateCommand(program, io, setExitCode)
  registerRemoveCommand(program, io, setExitCode)
  registerSkillsCommand(program, io, setExitCode)
  registerStatusCommand(program, io, setExitCode)
  registerDoctorCommand(program, io, setExitCode)

  program.allowExcessArguments().action(async () => {
    if (program.args.length > 0) {
      const command = program as Command & { unknownCommand(): never }
      command.unknownCommand()
    }

    const options = program.opts()
    if (!isInteractive(io, options)) {
      program.help({ error: true })
    }

    await showMenu(io, options, createProgram)
    setExitCode(0)
  })

  return program
}
