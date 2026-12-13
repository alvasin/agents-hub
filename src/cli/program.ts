import { Command } from 'commander'
import packageJson from '../../package.json' with { type: 'json' }

export function createProgram(): Command {
  const program = new Command()

  program
    .name('agents-hub')
    .description(packageJson.description)
    .version(packageJson.version, '-v, --version')

  return program
}
