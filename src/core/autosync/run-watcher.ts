import { mkdir } from 'node:fs/promises'
import { inspectPath } from '../../platform/links/inspect'
import { createLogger } from '../../platform/log/logger'
import { createFolderWatcher, type FolderWatcher } from '../../platform/watch-folders'
import { type HubConfig, loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { loadMachineSettings } from '../machine-settings'
import { isAutosyncOn } from './autosync-state'
import type { SyncRun } from './run-sync-process'
import {
  createSchedule,
  DEFAULT_TIMING,
  finishRun,
  getNextRunAt,
  noteChange,
  type RunOutcome,
  type RunTiming,
  startRun,
} from './schedule-runs'
import { getSettingsFolder, getWatchedFolders } from './watched-folders'

export type StopReason = 'stopped' | 'auto-sync-off' | 'hub-missing' | 'updated' | 'tool-missing'

// Reading the switch waits this long after an event, so that many events need only one reading.
const SWITCH_CHECK_DELAY_MS = 500

export type FinishedRun = SyncRun & { nextRunInMs: number }

export interface WatcherOptions {
  runSync: () => Promise<SyncRun>
  onRun: (run: FinishedRun) => void
  // Version of the tool on disk, undefined while it cannot be read.
  readVersion: () => Promise<string | undefined>
  // Stops the watcher; a sync that is already running finishes first.
  signal: AbortSignal
  timing?: RunTiming
}

// Runs sync once at the start, because the hub may have changed while nobody watched, and then
// after every change. One run at a time: changes during a run lead to one more after it.
export async function runWatcher(
  context: HubContext,
  options: WatcherOptions,
): Promise<StopReason> {
  const { signal, timing = DEFAULT_TIMING } = options
  let schedule = createSchedule(readClock(), timing)
  let switchCheckAt: number | undefined
  let wakeUp = () => {}

  // Does not touch the schedule: a pause after failures goes on, only the switch is read.
  const onSettingsChange = () => {
    switchCheckAt ??= readClock() + SWITCH_CHECK_DELAY_MS
    wakeUp()
  }
  // The switch may also be in the config of the hub.
  const onChange = () => {
    schedule = noteChange(schedule, readClock())
    onSettingsChange()
  }
  const onStop = () => wakeUp()
  const log = context.logger.child('watch')
  const folders = createFolderWatcher(onChange, log)
  const settingsFolder = createFolderWatcher(onSettingsChange, log)
  signal.addEventListener('abort', onStop)

  try {
    const startVersion = await options.readVersion()
    // A folder that does not exist yet cannot be watched.
    await mkdir(getSettingsFolder(context).path, { recursive: true })
    await settingsFolder.update([getSettingsFolder(context)])
    await updateFolders(folders, context)

    while (!signal.aborted) {
      const wakeAt = Math.min(getNextRunAt(schedule, timing), switchCheckAt ?? Infinity)
      const waitMs = wakeAt - readClock()
      if (waitMs > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, waitMs)
          wakeUp = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        continue
      }

      switchCheckAt = undefined
      if (await isTurnedOff(context)) {
        return 'auto-sync-off'
      }

      const isRunDue = getNextRunAt(schedule, timing) <= readClock()
      if (!isRunDue) {
        continue
      }

      if ((await inspectPath(context.hubDir)).kind === 'missing') {
        return 'hub-missing'
      }

      schedule = startRun(schedule, readClock(), timing)
      const run = await options.runSync()
      schedule = finishRun(schedule, readClock(), getOutcome(run), timing)

      await settingsFolder.update([getSettingsFolder(context)])
      if (await isTurnedOff(context)) {
        return 'auto-sync-off'
      }

      // A folder that was not watched during the run may have changed unnoticed.
      if (await updateFolders(folders, context)) {
        schedule = noteChange(schedule, readClock())
      }

      options.onRun({ ...run, nextRunInMs: getNextRunAt(schedule, timing) - readClock() })

      const version = await options.readVersion()
      // Removed, or in the middle of an update; then autostart brings the new version up.
      if (version === undefined && run.kind === 'failed') {
        return 'tool-missing'
      }

      // While sync still works, a version that cannot be read is compared after a later run.
      if (version !== undefined && version !== startVersion) {
        return 'updated'
      }
    }

    return 'stopped'
  } finally {
    signal.removeEventListener('abort', onStop)
    folders.close()
    settingsFolder.close()
  }
}

// Unlike the wall clock it never jumps back.
function readClock(): number {
  return performance.now()
}

function getOutcome(run: SyncRun): RunOutcome {
  if (run.kind !== 'done') {
    return run.kind
  }

  return run.waiting.length > 0 ? 'unsettled' : 'done'
}

// Half-written settings or config do not count as "off": the next event reads them again.
async function isTurnedOff(context: HubContext): Promise<boolean> {
  try {
    // Enough on its own: the config of the hub may be broken or gone.
    const settings = await loadMachineSettings(context)
    if (settings.isAutosyncOn === false) {
      return true
    }

    const config = await loadConfigSilently(context)

    return !(await isAutosyncOn(config, context))
  } catch {
    return false
  }
}

// Returns true when other folders are watched than before.
async function updateFolders(folders: FolderWatcher, context: HubContext): Promise<boolean> {
  try {
    const config = await loadConfigSilently(context)

    return await folders.update(getWatchedFolders(config, context))
  } catch {
    // The config may be half-edited: sync reports what is wrong, the known folders stay watched.
    return false
  }
}

// Every sync already logs what it read from the config.
function loadConfigSilently(context: HubContext): Promise<HubConfig> {
  const logger = createLogger({ scope: 'watch', sinks: [] })

  return loadHubConfig({ ...context, logger })
}
