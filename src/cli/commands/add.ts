import type { Command } from 'commander'
import { addSource, toRemoteSource } from '../../core/changes/manage-sources'
import { describeSource } from '../../core/sources/restore-sources'
import { hasFailedTargets } from '../../core/sync/sync-after-change'
import { renderSync } from '../output/sync-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { showSummary, withSpinner } from '../runtime/feedback'
import type { GlobalOptions } from '../runtime/global-options'
import { askForMissing, isInteractive } from '../runtime/interaction'
import { globalCommandOptions, printCommand } from '../runtime/print-command'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'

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
  const { id } = describeSource(source)
  const result = await withSpinner(
    io,
    options,
    { start: `Cloning ${id}`, success: `Added ${id}`, failure: `Failed to add ${id}` },
    () => addSource(context, source, io.now()),
    ({ targets }) => hasFailedTargets(targets),
  )

  if (options.json === true) {
    io.stdout(JSON.stringify({ added: id, ...result }, null, 2))
  } else {
    if (!isInteractive(io, options)) {
      io.stdout(io.theme.success(`added ${id}`))
    }
    showSummary(io, options, renderSync(result, io.theme), 'Agents')
  }

  if (hasFailedTargets(result.targets)) {
    return EXIT_ERROR
  }

  return EXIT_OK
}
