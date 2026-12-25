import { isInstanceRunning } from '../../platform/instance/single-instance'
import type { Autostart } from '../../platform/os/autostart/autostart'
import type { HubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { loadMachineSettings, type SettingsLookup } from '../machine-settings'
import { isAutosyncOn } from './autosync-state'

// "unknown" means that the system did not answer; the reason is in the log.
export type AutostartState = 'installed' | 'missing' | 'unsupported' | 'unknown'
export type WatcherState = 'running' | 'stopped' | 'unknown'

export interface AutosyncStatus {
  isOn: boolean
  // False until the user chooses on this computer: sync.auto of the hub decides then.
  isChosen: boolean
  autostart: AutostartState
  watcher: WatcherState
}

export async function readAutosyncStatus(
  context: HubContext,
  config: Pick<HubConfig, 'sync'>,
): Promise<AutosyncStatus> {
  const settings = await loadMachineSettings(context)
  const isChosen = settings.isAutosyncOn !== undefined

  return {
    isOn: await isAutosyncOn(config, context),
    isChosen,
    autostart: await readAutostartState(context, isChosen),
    watcher: await readWatcherState(context),
  }
}

// Undefined where the system is not supported.
export function getAutostart({ environment, os }: SettingsLookup): Autostart | undefined {
  return os.getAutostart?.(os.getConfigDir(environment))
}

async function readAutostartState(context: HubContext, isChosen: boolean): Promise<AutostartState> {
  const autostart = getAutostart(context)
  if (autostart === undefined) {
    return 'unsupported'
  }
  // Only a choice installs it, and Windows takes almost a second to say that it is not there.
  if (!isChosen) {
    return 'missing'
  }

  try {
    return (await autostart.isInstalled()) ? 'installed' : 'missing'
  } catch (error) {
    context.logger.child('autosync').warn(`cannot check autostart: ${String(error)}`)
    return 'unknown'
  }
}

async function readWatcherState({ environment, os, logger }: HubContext): Promise<WatcherState> {
  const address = os.getInstanceAddress(os.getConfigDir(environment))

  try {
    return (await isInstanceRunning(address)) ? 'running' : 'stopped'
  } catch (error) {
    logger.child('autosync').warn(`cannot check the watcher: ${String(error)}`)
    return 'unknown'
  }
}
