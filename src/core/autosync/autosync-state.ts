import type { HubConfig } from '../config/load-config'
import { loadMachineSettings, type SettingsLookup } from '../machine-settings'

// The choice made on this computer wins. Until there is one, sync.auto of the hub decides, as it
// did before the setting existed.
export async function isAutosyncOn(
  config: Pick<HubConfig, 'sync'>,
  lookup: SettingsLookup,
): Promise<boolean> {
  const settings = await loadMachineSettings(lookup)

  return settings.isAutosyncOn ?? config.sync.auto
}
