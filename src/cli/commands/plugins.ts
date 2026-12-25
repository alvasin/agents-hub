import type { Command } from 'commander'
import {
  hasPluginFailures,
  type PluginSyncResult,
  syncPlugins,
} from '../../core/plugins/sync-plugins'
import { renderPluginSync } from '../output/plugins-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { showSummary, withSpinner } from '../runtime/feedback'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'

const SYNC_PROGRESS = {
  start: 'Installing missing plugins',
  success: 'Plugins are in sync',
  failure: 'Some plugins were not installed',
}

const PLAN_PROGRESS = {
  start: 'Checking plugins',
  success: 'Dry run: nothing changed',
  failure: 'Some plugins cannot be installed',
}

interface PluginsSyncOptions {
  dryRun?: boolean
}

export function registerPluginsCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  const plugins = program.command('plugins').description('manage plugins of the agents')

  plugins
    .command('sync')
    .description("install missing plugins of the hub's list with the agents' own commands")
    .option('--dry-run', 'show what is missing without changing anything')
    .action(
      runCommand<PluginsSyncOptions>(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const isDryRun = options.dryRun === true
        const result = await withSpinner(
          io,
          options,
          isDryRun ? PLAN_PROGRESS : SYNC_PROGRESS,
          () => syncPlugins(context, { dryRun: isDryRun }),
          hasFailures,
        )

        if (options.json === true) {
          const targets = result.kind === 'finished' ? result.targets : []
          io.stdout(JSON.stringify({ targets }, null, 2))
        } else {
          showSummary(
            io,
            options,
            renderPluginSync(result, io.theme),
            isDryRun ? 'Plan' : 'Plugins',
          )
        }

        return hasFailures(result) ? EXIT_ERROR : EXIT_OK
      }),
    )
}

function hasFailures(result: PluginSyncResult): boolean {
  return result.kind === 'finished' && hasPluginFailures(result.targets)
}
