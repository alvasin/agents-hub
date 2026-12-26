import type { Command } from 'commander'
import { hasFailedTargets } from '../../core/sync/sync-after-change'
import { syncHub } from '../../core/sync/sync-hub'
import { collectCopyWarnings, renderSync } from '../output/sync-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { showSummary, withSpinner } from '../runtime/feedback'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'

const SYNC_PROGRESS = {
  start: 'Syncing agents',
  success: 'Sync complete',
  failure: 'Failed to sync agents',
}

const PLAN_PROGRESS = {
  start: 'Planning the sync',
  success: 'Dry run: nothing changed',
  failure: 'Failed to plan the sync',
}

interface SyncCommandOptions {
  dryRun?: boolean
  target?: string[]
  auto?: boolean
  reloadSkills?: boolean
}

// The SessionStart output that makes Claude Code re-scan skills once its hooks complete.
const RELOAD_SKILLS_OUTPUT = JSON.stringify({
  hookSpecificOutput: { hookEventName: 'SessionStart', reloadSkills: true },
})

export function registerSyncCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('sync')
    .description('connect instructions and skills from the hub to every agent')
    .option('--dry-run', 'show the plan without changing anything')
    .option('--target <ids...>', 'sync only these targets')
    .option('--quiet', 'print only errors')
    .option('--auto', 'run from a hook: do nothing when autosync is off')
    .option(
      '--reload-skills',
      'run from the Claude Code SessionStart hook: ask it to re-scan skills',
    )
    .action(
      runCommand<SyncCommandOptions>(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const isDryRun = options.dryRun === true
        const result = await withSpinner(
          io,
          options,
          isDryRun ? PLAN_PROGRESS : SYNC_PROGRESS,
          () =>
            syncHub(context, {
              dryRun: isDryRun,
              targetIds: options.target ?? [],
              isAutomatic: options.auto === true,
              now: io.now(),
            }),
          ({ targets }) => hasFailedTargets(targets),
        )

        if (options.json === true) {
          const warnings = collectCopyWarnings(result.targets)
          io.stdout(JSON.stringify({ ...result, warnings }, null, 2))
        } else if (options.quiet !== true) {
          showSummary(io, options, renderSync(result, io.theme), isDryRun ? 'Plan' : 'Sync')
        }

        const shouldReloadSkills = options.reloadSkills === true && options.json !== true
        if (shouldReloadSkills) {
          io.stdout(RELOAD_SKILLS_OUTPUT)
        }

        if (hasFailedTargets(result.targets)) {
          return EXIT_ERROR
        }

        return EXIT_OK
      }),
    )
}
