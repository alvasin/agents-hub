import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HubError } from '../platform/errors'
import { ignoreMissing } from '../platform/ignore-missing'
import type { OsAdapter } from '../platform/os/os-adapter'
import type { PathEnvironment } from '../platform/paths'
import { writeFileAtomic } from '../platform/write-file-atomic'

// Preferences of this computer, not of the hub: they stay out of the hub's git repository.
export const MACHINE_SETTINGS_FILE = 'settings.json'

export interface MachineSettings {
  // Shows what is normally hidden (skills agents ship themselves) and the detailed log.
  isDebug: boolean
}

export interface SettingsLookup {
  environment: PathEnvironment
  os: OsAdapter
}

const DEFAULT_SETTINGS: MachineSettings = { isDebug: false }

export function getMachineSettingsFile(lookup: SettingsLookup): string {
  return join(lookup.os.getConfigDir(lookup.environment), MACHINE_SETTINGS_FILE)
}

export async function loadMachineSettings(lookup: SettingsLookup): Promise<MachineSettings> {
  const path = getMachineSettingsFile(lookup)
  const text = await readFile(path, 'utf8').catch(ignoreMissing)
  if (text === undefined) {
    return DEFAULT_SETTINGS
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw settingsInvalid(path)
  }

  const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
  if (!isObject) {
    throw settingsInvalid(path)
  }

  const debug = (parsed as Record<string, unknown>).debug
  if (debug !== undefined && typeof debug !== 'boolean') {
    throw settingsInvalid(path)
  }

  return { isDebug: debug === true }
}

export async function saveMachineSettings(
  settings: MachineSettings,
  lookup: SettingsLookup,
): Promise<string> {
  const path = getMachineSettingsFile(lookup)
  await writeFileAtomic(path, `${JSON.stringify({ debug: settings.isDebug }, null, 2)}\n`)

  return path
}

function settingsInvalid(path: string): HubError {
  return new HubError(
    'SETTINGS_INVALID',
    `Cannot read ${path}: expected JSON like {"debug": false}. Fix or delete the file.`,
    { path },
  )
}
