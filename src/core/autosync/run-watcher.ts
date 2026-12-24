import { inspectPath } from '../../platform/links/inspect'
import { createLogger } from '../../platform/log/logger'
import { createFolderWatcher, type FolderWatcher } from '../../platform/watch-folders'
import { loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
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
import { getWatchedFolders } from './watched-folders'

export type StopReason = 'stopped' | 'auto-sync-off' | 'hub-missing'

export type FinishedRun = SyncRun & { nextRunInMs: number }

export interface WatcherOptions {
  runSync: () => Promise<SyncRun>
  onRun: (run: FinishedRun) => void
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
  let wakeUp = () => {}

  const onChange = () => {
    schedule = noteChange(schedule, readClock())
    wakeUp()
  }
  const onStop = () => wakeUp()
  const folders = createFolderWatcher(onChange, context.logger.child('watch'))
  signal.addEventListener('abort', onStop)

  try {
    await updateFolders(folders, context)

    while (!signal.aborted) {
      const waitMs = getNextRunAt(schedule, timing) - readClock()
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

      if ((await inspectPath(context.hubDir)).kind === 'missing') {
        return 'hub-missing'
      }

      schedule = startRun(schedule, readClock(), timing)
      const run = await options.runSync()
      schedule = finishRun(schedule, readClock(), getOutcome(run), timing)

      const update = await updateFolders(folders, context)
      if (update === 'auto-sync-off') {
        return 'auto-sync-off'
      }
      // A folder that was not watched during the run may have changed unnoticed.
      if (update === 'changed') {
        schedule = noteChange(schedule, readClock())
      }

      options.onRun({ ...run, nextRunInMs: getNextRunAt(schedule, timing) - readClock() })
    }

    return 'stopped'
  } finally {
    signal.removeEventListener('abort', onStop)
    folders.close()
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

async function updateFolders(
  folders: FolderWatcher,
  context: HubContext,
): Promise<'same' | 'changed' | 'auto-sync-off'> {
  try {
    // Every sync already logs what it read from the config.
    const silentContext = { ...context, logger: createLogger({ scope: 'watch', sinks: [] }) }
    const config = await loadHubConfig(silentContext)
    if (!config.sync.auto) {
      return 'auto-sync-off'
    }

    const isChanged = await folders.update(getWatchedFolders(config, context))

    return isChanged ? 'changed' : 'same'
  } catch {
    // The config may be half-edited: sync reports what is wrong, the known folders stay watched.
    return 'same'
  }
}
