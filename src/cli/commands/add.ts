import type { Command } from 'commander'
import { addSource, toRemoteSource } from '../../core/sources/manage-sources'
import { describeSource } from '../../core/sources/restore-sources'
import type { CliIo } from '../cli-io'
import { createCliContext, type GlobalOptions } from '../create-context'
import { hasFailures, renderSync } from '../output'
import { askForMissing, globalCommandOptions, printCommand } from '../prompts'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../run-command'

interface AddCommandOptions {
  ref?: string
  path?: string
  skills?: string[]
}

export function registerAddCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('add')
    .argument('[source]', 'GitHub "owner/repo", or any git URL')
    .description('add a remote skill source and connect its skills to the agents')
    .option('--ref <ref>', 'branch or tag to follow (default: the default branch)')
    .option('--path <path>', 'folder inside the repository to look for skills in')
    .option('--skills <names...>', 'take only these skills')
    .action(
      runCommand<AddCommandOptions>(io, setExitCode, async (options, args) => {
        const input = await askForMissing(io, options, args[0] as string | undefined, 'source')
        if (input === undefined) {
          return EXIT_OK
        }

        if (args[0] === undefined) {
          const command = [...globalCommandOptions(options), 'add', input]
          if (options.ref !== undefined) {
            command.push('--ref', options.ref)
          }
          if (options.path !== undefined) {
            command.push('--path', options.path)
          }
          if (options.skills !== undefined) {
            command.push('--skills', ...options.skills)
          }
          printCommand(io, command)
        }

        return addSkillSource(io, options, input)
      }),
    )
}

export async function addSkillSource(
  io: CliIo,
  options: AddCommandOptions & GlobalOptions,
  input: string,
  skills?: string[],
): Promise<number> {
  const context = await createCliContext(options, io)
  const source = toRemoteSource(input, { ...options, skills: skills ?? options.skills })
  const outcomes = await addSource(context, source, io.now())
  const { id } = describeSource(source)

  if (options.json === true) {
    io.stdout(JSON.stringify({ added: id, targets: outcomes }, null, 2))
  } else {
    io.stdout(io.theme.success(`added ${id}`))
    for (const line of renderSync(outcomes, io.theme)) {
      io.stdout(line)
    }
  }

  if (hasFailures(outcomes)) {
    return EXIT_ERROR
  }

  return EXIT_OK
}
