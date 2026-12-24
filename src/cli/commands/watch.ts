import type { Command } from 'commander'
import { runSyncProcess, type ToolCommand } from '../../core/autosync/run-sync-process'
import { type FinishedRun, runWatcher, type StopReason } from '../../core/autosync/run-watcher'
import { loadHubConfig } from '../../core/config/load-config'
import type { HubContext } from '../../core/context'
import { HubError } from '../../platform/errors'
import { claimInstance } from '../../platform/instance/single-instance'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../run-command'

const STOP_MESSAGES = {
  stopped: 'Stopped watching.',
  'auto-sync-off': 'Stopped watching: sync.auto was turned off in agents-hub.yaml.',
  'hub-missing': 'Stopped watching: the hub folder is gone.',
} satisfies Record<StopReason, string>

export function registerWatchCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('watch')
    .description('keep running and sync after every change in the hub and the agents')
    .action(
      runCommand(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const print = (status: string, message: string) => {
          io.stdout(options.json === true ? JSON.stringify({ status, message }) : message)
        }

        const config = await loadHubConfig(context)
        if (!config.sync.auto) {
          throw autoSyncOff()
        }

        const address = context.os.getInstanceAddress(context.os.getConfigDir(context.environment))
        const instance = await claimInstance(address, context.logger)
        if (instance === undefined) {
          print('already-running', 'agents-hub watch is already running on this computer.')
          return EXIT_OK
        }

        try {
          print('watching', `Watching ${context.hubDir} and its agents. Press Ctrl+C to stop.`)
          const reason = await runWatcher(context, {
            runSync: () => runSyncProcess(getOwnCommand(), context.hubDir),
            onRun: (run) => reportRun(run, context, io, print),
            signal: createStopSignal(),
          })
          print(reason, STOP_MESSAGES[reason])

          return reason === 'hub-missing' ? EXIT_ERROR : EXIT_OK
        } finally {
          await instance.release()
        }
      }),
    )
}

// Only runs that changed something or failed are worth a line in a log that grows for weeks.
function reportRun(
  run: FinishedRun,
  context: HubContext,
  io: CliIo,
  print: (status: string, message: string) => void,
): void {
  const log = context.logger.child('watch')

  switch (run.kind) {
    case 'done': {
      if (run.changeCount === 0 && run.collected.length === 0) {
        return
      }

      const collected =
        run.collected.length === 0 ? '' : `, new in the hub: ${run.collected.join(', ')}`
      const message = `synced, changes in agents: ${run.changeCount}${collected}`
      log.info(message)
      print('synced', `${formatTime(io.now())} ${message}`)
      return
    }
    case 'busy':
      log.debug('the hub is busy with another command')
      return
    case 'failed': {
      const minutes = Math.ceil(run.nextRunInMs / 60_000)
      const message = `sync failed, next try in ${minutes} min: ${run.message}`
      log.warn(message)
      return
    }
  }
}

function formatTime(date: Date): string {
  return date.toTimeString().slice(0, 8)
}

// The first Ctrl+C lets a running sync finish; the second one stops the process as usual.
function createStopSignal(): AbortSignal {
  const controller = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => controller.abort())
  }

  return controller.signal
}

function getOwnCommand(): ToolCommand {
  const script = process.argv.slice(1, 2)

  return { program: process.execPath, args: [...process.execArgv, ...script] }
}

function autoSyncOff(): HubError {
  return new HubError(
    'AUTO_SYNC_OFF',
    'Automatic sync is turned off: sync.auto is false in agents-hub.yaml. Turn it on to use "agents-hub watch".',
  )
}
