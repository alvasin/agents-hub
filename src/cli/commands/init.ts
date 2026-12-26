import type { Command } from 'commander'
import { importAgents } from '../../core/import/import-agents'
import type { ImportResult } from '../../core/import/import-plan'
import type { HookResult } from '../../core/init/git-hooks'
import { initHub } from '../../core/init/init-hub'
import { cloneHub } from '../../core/remote/clone/clone-hub'
import { DEFAULT_HUB_DIR, runOnboarding } from '../menus/onboarding'
import { renderImport } from '../output/import-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { isInteractive } from '../runtime/interaction'
import { EXIT_OK, runCommand } from '../runtime/run-command'

interface InitCommandOptions {
  import?: boolean
  from?: string
}

const HOOK_TEXT = {
  installed: 'auto sync hook installed',
  removed: 'auto sync hook removed (autosync is off)',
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
    .argument(
      '[dir]',
      `hub folder; without it a terminal opens the setup wizard (default: ".", with --from: "${DEFAULT_HUB_DIR}")`,
    )
    .description('create a hub (or register an existing one) and remember its folder')
    .option('--from <url>', 'clone the hub of another computer from its git repository')
    .option(
      '--no-import',
      'do not import now; sync still collects skills unless sync.collect is off',
    )
    .action(
      runCommand<InitCommandOptions>(io, setExitCode, async (options, args) => {
        const dirArgument = args[0] as string | undefined
        const url = options.from?.trim()
        const canAsk = isInteractive(io, options)
        if (dirArgument === undefined && url === undefined && canAsk) {
          await runOnboarding(io, options)
          return EXIT_OK
        }

        const defaultDir = url === undefined ? '.' : DEFAULT_HUB_DIR
        const context = await createCliContext({ ...options, hub: dirArgument ?? defaultDir }, io)
        if (url !== undefined) {
          await cloneHub(context, url, { cwd: io.cwd, canPrompt: canAsk })
        }

        const result = await initHub(context)
        let imported: ImportResult | undefined
        if (options.import !== false) {
          imported = await importAgents(context, { dryRun: false, targetIds: [], now: io.now() })
        }

        if (options.json === true) {
          const output = { hubDir: context.hubDir, clonedFrom: url, ...result, imported }
          io.stdout(JSON.stringify(output, null, 2))
          return EXIT_OK
        }

        io.stdout(`hub: ${io.theme.accent(context.hubDir)}`)
        if (url !== undefined) {
          io.stdout(`  cloned from ${url}`)
        }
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
