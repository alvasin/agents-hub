import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Command } from 'commander'
import packageJson from '../../../package.json' with { type: 'json' }
import { isAutosyncOn } from '../../core/autosync/autosync-state'
import { runSyncProcess } from '../../core/autosync/run-sync-process'
import { type FinishedRun, runWatcher, type StopReason } from '../../core/autosync/run-watcher'
import { loadHubConfig } from '../../core/config/load-config'
import type { HubContext } from '../../core/context'
import { loadMachineSettings } from '../../core/machine-settings'
import { HubError } from '../../platform/errors'
import { claimInstance } from '../../platform/instance/single-instance'
import { findPackageDir } from '../../platform/package-dir'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { getOwnCommand } from '../runtime/own-command'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'

const STOP_MESSAGES = {
  stopped: 'Stopped watching.',
  'hub-missing': 'Stopped watching: the hub folder is gone.',
  updated:
    'Stopped watching: agents-hub was updated. The new version starts by itself if autostart is on; otherwise run "agents-hub watch" again.',
  'tool-missing': 'Stopped watching: agents-hub was removed or is being updated.',
} satisfies Record<Exclude<StopReason, 'auto-sync-off'>, string>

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
        if (!(await isAutosyncOn(config, context))) {
          throw new HubError('AUTO_SYNC_OFF', await explainOff(context))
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
            readVersion: () => readInstalledVersion(process.argv[1]),
            signal: createStopSignal(),
          })
          const message =
            reason === 'auto-sync-off'
              ? `Stopped watching. ${await explainOff(context)}`
              : STOP_MESSAGES[reason]
          print(reason, message)

          const isFailure = reason === 'hub-missing' || reason === 'tool-missing'

          return isFailure ? EXIT_ERROR : EXIT_OK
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

async function explainOff(context: HubContext): Promise<string> {
  const settings = await loadMachineSettings(context)
  if (settings.isAutosyncOn === false) {
    return 'Autosync is turned off on this computer. Turn it on with "agents-hub settings autosync on".'
  }

  return 'Autosync is turned off: sync.auto is false in agents-hub.yaml. Set it to true, or turn autosync on for this computer with "agents-hub settings autosync on".'
}

// Goes through the path the tool was started with: package managers may put a new version into
// another folder and only move the link to it.
export async function readInstalledVersion(
  script: string | undefined,
): Promise<string | undefined> {
  if (script === undefined) {
    return undefined
  }

  try {
    const packageDir = await findPackageDir(pathToFileURL(await realpath(script)).href)
    const installed = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'))

    // While the package is replaced, the search may end at a package.json above it.
    return installed.name === packageJson.name ? installed.version : undefined
  } catch {
    return undefined
  }
}
