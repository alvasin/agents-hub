import { resolve } from 'node:path'
import type { Command } from 'commander'
import type { HookResult } from '../../core/init/git-hooks'
import { initHub } from '../../core/init/init-hub'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { EXIT_OK, runCommand } from '../run-command'

const HOOK_TEXT = {
  installed: 'auto sync hook installed',
  removed: 'auto sync hook removed (sync.auto is off)',
  unchanged: undefined,
  foreign: 'auto sync hook not installed: the file is not ours, add the call to it yourself',
} satisfies Record<HookResult['change'], string | undefined>

export function registerInitCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('init')
    .argument('[dir]', 'hub folder', '.')
    .description('create a hub (or register an existing one) and remember its folder')
    .action(
      runCommand(io, setExitCode, async (options, args) => {
        const dir = String(args[0])
        const context = await createCliContext({ ...options, hub: resolve(io.cwd, dir) }, io)
        const result = await initHub(context)

        if (options.json === true) {
          io.stdout(JSON.stringify({ hubDir: context.hubDir, ...result }, null, 2))
          return EXIT_OK
        }

        io.stdout(`hub: ${context.hubDir}`)
        for (const path of result.created) {
          io.stdout(`  created ${path}`)
        }
        for (const hook of result.hooks ?? []) {
          const text = HOOK_TEXT[hook.change]
          if (text !== undefined) {
            io.stdout(`  ${hook.name}: ${text}`)
          }
        }
        io.stdout('Next: list your agents in agents-hub.yaml and run "agents-hub sync".')

        return EXIT_OK
      }),
    )
}
