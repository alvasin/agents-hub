import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { getOsAdapter } from '../platform/os/os-adapter'
import { useTempDir } from '../testing/temp-dir'
import {
  getMachineSettingsFile,
  isAutosyncOn,
  loadMachineSettings,
  type SettingsLookup,
  saveMachineSettings,
} from './machine-settings'

const tempDir = useTempDir('machine-settings')
let lookup: SettingsLookup

beforeEach(() => {
  const configHome = join(tempDir(), 'config')
  lookup = {
    environment: { homeDir: tempDir(), env: { APPDATA: configHome, XDG_CONFIG_HOME: configHome } },
    os: getOsAdapter(),
  }
})

describe('machine settings', () => {
  it('starts with debug off when there is no file', async () => {
    expect(await loadMachineSettings(lookup)).toEqual({ isDebug: false })
  })

  it('keeps what was saved', async () => {
    const path = await saveMachineSettings({ isDebug: true }, lookup)

    expect(await loadMachineSettings(lookup)).toEqual({ isDebug: true })
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ debug: true })
  })

  it('keeps the autosync choice next to the other settings', async () => {
    await saveMachineSettings({ isDebug: false, isAutosyncOn: false }, lookup)

    expect(await loadMachineSettings(lookup)).toEqual({ isDebug: false, isAutosyncOn: false })
  })

  it('rejects a file it cannot read', async () => {
    const path = getMachineSettingsFile(lookup)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, '{"debug": "yes"}')

    await expect(loadMachineSettings(lookup)).rejects.toMatchObject({ code: 'SETTINGS_INVALID' })
  })
})

describe('isAutosyncOn', () => {
  it('follows sync.auto until a choice is made on this computer', async () => {
    expect(await isAutosyncOn(configWith(true), lookup)).toBe(true)
    expect(await isAutosyncOn(configWith(false), lookup)).toBe(false)

    await saveMachineSettings({ isDebug: true }, lookup)

    expect(await isAutosyncOn(configWith(true), lookup)).toBe(true)
    expect(await isAutosyncOn(configWith(false), lookup)).toBe(false)
  })

  it('prefers the choice made on this computer', async () => {
    await saveMachineSettings({ isDebug: false, isAutosyncOn: false }, lookup)
    expect(await isAutosyncOn(configWith(true), lookup)).toBe(false)

    await saveMachineSettings({ isDebug: false, isAutosyncOn: true }, lookup)
    expect(await isAutosyncOn(configWith(false), lookup)).toBe(true)
  })
})

function configWith(auto: boolean) {
  return { sync: { auto } }
}
