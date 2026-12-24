import { resolve } from 'node:path'
import type { Command } from 'commander'
import { importAgents } from '../../core/import/import-agents'
import type { ImportPlan } from '../../core/import/plan-import'
import type { HookResult } from '../../core/init/git-hooks'
import { initHub } from '../../core/init/init-hub'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { runOnboarding } from '../onboarding'
import { renderImport } from '../output'
import { isInteractive } from '../prompts'
import { EXIT_OK, runCommand } from '../run-command'

interface InitCommandOptions {
  import?: boolean
}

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
    .argument('[dir]', 'hub folder; without it a terminal opens the setup wizard (default: ".")')
    .description('create a hub (or register an existing one) and remember its folder')
    .option(
      '--no-import',
      'do not import now; sync still collects skills unless sync.collect is off',
    )
    .action(
      runCommand<InitCommandOptions>(io, setExitCode, async (options, args) => {
        const dirArgument = args[0]
        if (dirArgument === undefined && isInteractive(io, options)) {
          await runOnboarding(io, options)
          return EXIT_OK
        }

        const dir = dirArgument === undefined ? '.' : String(dirArgument)
        const context = await createCliContext({ ...options, hub: resolve(io.cwd, dir) }, io)
        const result = await initHub(context)
        let imported: ImportPlan | undefined
        if (options.import !== false) {
          imported = await importAgents(context, { dryRun: false, targetIds: [], now: io.now() })
        }

        if (options.json === true) {
          io.stdout(JSON.stringify({ hubDir: context.hubDir, ...result, imported }, null, 2))
          return EXIT_OK
        }

        io.stdout(`hub: ${io.theme.accent(context.hubDir)}`)
        for (const path of result.created) {
          io.stdout(`  created ${path}`)
        }
        for (const hook of result.hooks ?? []) {
          const text = HOOK_TEXT[hook.change]
          if (text !== undefined) {
            io.stdout(`  ${hook.name}: ${text}`)
          }
        }
        if (imported !== undefined) {
          for (const line of renderImport(imported, io.theme)) {
            io.stdout(`  ${line}`)
          }
        }
        io.stdout(io.theme.muted('Next: check agents-hub.yaml and run "agents-hub sync".'))

        return EXIT_OK
      }),
    )
}
