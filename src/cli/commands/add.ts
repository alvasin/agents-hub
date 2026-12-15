import type { Command } from 'commander'
import { addSource, toRemoteSource } from '../../core/sources/manage-sources'
import { describeSource } from '../../core/sources/restore-sources'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { hasFailures, renderSync } from '../output'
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
    .argument('<source>', 'GitHub "owner/repo", or any git URL')
    .description('add a remote skill source and connect its skills to the agents')
    .option('--ref <ref>', 'branch or tag to follow (default: the default branch)')
    .option('--path <path>', 'folder inside the repository to look for skills in')
    .option('--skills <names...>', 'take only these skills')
    .action(
      runCommand<AddCommandOptions>(io, setExitCode, async (options, args) => {
        const context = await createCliContext(options, io)
        const source = toRemoteSource(String(args[0]), options)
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
      }),
    )
}
