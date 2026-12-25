import type { Command } from 'commander'
import { setupRemote } from '../../core/remote/setup-remote'
import { renderRemoteSetup } from '../output/remote-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { askForMissing, isInteractive } from '../runtime/interaction'
import { EXIT_OK, runCommand } from '../runtime/run-command'
import { printPushOutcome, runPush } from './run-push'

interface RemoteSetupOptions {
  dryRun?: boolean
}

export function registerRemoteCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  const remote = program.command('remote').description('connect the hub to a git repository')

  remote
    .command('setup')
    .argument('[url]', 'address of an existing repository, best an empty private one')
    .description('use this repository as the git remote of the hub; sends nothing')
    .option('--dry-run', 'check the address without changing anything')
    .action(
      runCommand<RemoteSetupOptions>(io, setExitCode, async (options, args) => {
        const url = await askForMissing(io, options, args[0] as string | undefined, 'url')
        if (url === undefined) {
          return EXIT_OK
        }

        const context = await createCliContext(options, io)
        const isDryRun = options.dryRun === true
        const canAsk = isInteractive(io, options)
        const setup = await setupRemote(context, url.trim(), {
          dryRun: isDryRun,
          canPrompt: canAsk,
        })

        if (options.json === true) {
          io.stdout(JSON.stringify(setup, null, 2))
          return EXIT_OK
        }

        for (const line of renderRemoteSetup(setup, isDryRun, io.theme)) {
          io.stdout(line)
        }

        const shouldPush =
          canAsk && !isDryRun && (await io.prompts.confirm('Push the hub now?')) === true
        if (shouldPush) {
          const outcome = await runPush(context, io, options, {})
          if (outcome !== undefined) {
            printPushOutcome(io, outcome)
          }
        }

        return EXIT_OK
      }),
    )
}
