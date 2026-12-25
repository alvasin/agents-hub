import type { Command } from 'commander'
import { toPushJson } from '../output/remote-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { EXIT_OK, runCommand } from '../runtime/run-command'
import { printPushOutcome, runPush } from './run-push'

interface PushCommandOptions {
  message?: string
  dryRun?: boolean
  allow?: string[]
  allowPublic?: boolean
  allowUnverified?: boolean
}

export function registerPushCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('push')
    .description('check the hub for secrets, commit its changes and send them to the git remote')
    .option('-m, --message <text>', 'commit message (default: a list of what changed)')
    .option('--dry-run', 'show what would be sent; only asks the remote for its new commits')
    .option('--allow <paths...>', 'send these files although a secret was found in them')
    .option('--allow-public', 'agree to send to a public repository, remembered for its address')
    .option(
      '--allow-unverified',
      'agree to send to a repository whose visibility cannot be checked, remembered for its address',
    )
    .action(
      runCommand<PushCommandOptions>(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const outcome = await runPush(context, io, options, {
          message: options.message,
          dryRun: options.dryRun === true,
          approval: {
            allowPublic: options.allowPublic === true,
            allowUnverified: options.allowUnverified === true,
            allowedPaths: options.allow ?? [],
          },
        })
        if (outcome === undefined) {
          return EXIT_OK
        }

        if (options.json === true) {
          io.stdout(JSON.stringify(toPushJson(outcome), null, 2))
        } else {
          printPushOutcome(io, outcome)
        }

        return EXIT_OK
      }),
    )
}
