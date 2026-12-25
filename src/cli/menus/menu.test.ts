import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { SHARED_CONFIG_FILE } from '../../core/config/load-config'
import {
  getMachineSettingsFile,
  loadMachineSettings,
  saveMachineSettings,
} from '../../core/machine-settings'
import { createFakeAutostart, type FakeAutostart } from '../../testing/fake-autostart'
import { useTempDir } from '../../testing/temp-dir'
import { writeHubConfig } from '../../testing/two-agent-hub'
import { createTheme } from '../output/theme'
import { createProgram } from '../program'
import { type CliIo, createProcessIo } from '../runtime/cli-io'
import { getMachineLookup } from '../runtime/create-context'
import type { Prompts, SelectOption } from '../runtime/prompts'

// The menu can switch autosync. The autostart is replaced for the whole file, so that no
// test can reach the real one.
const system = vi.hoisted(() => ({ autostart: undefined as FakeAutostart | undefined }))

vi.mock('../../platform/os/os-adapter', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../platform/os/os-adapter')>()

  return {
    ...original,
    getOsAdapter: () => {
      const os = { ...original.getOsAdapter() }
      delete os.getAutostart
      const { autostart } = system

      return autostart === undefined ? os : { ...os, getAutostart: () => autostart }
    },
  }
})

const tempDir = useTempDir('menu')
let autostart: FakeAutostart
let io: CliIo
let hubDir: string

beforeEach(() => {
  autostart = createFakeAutostart()
  system.autostart = autostart
  hubDir = join(tempDir(), 'hub')
  mkdirSync(hubDir)
  writeHubConfig(hubDir, 'personal: {}')

  const configHome = join(tempDir(), 'config')
  const processIo = createProcessIo()
  io = {
    ...processIo,
    cwd: tempDir(),
    homeDir: tempDir(),
    env: { APPDATA: configHome, XDG_CONFIG_HOME: configHome, AGENTS_HUB_DIR: hubDir },
    stdout: vi.fn(),
    stderr: vi.fn(),
    isInteractive: true,
    theme: createTheme(false),
    prompts: { ...processIo.prompts, select: vi.fn<Prompts['select']>() },
  }
})

it('shows the state of autosync and switches it', async () => {
  // The background sync works only with the saved hub folder.
  await createProgram(io, vi.fn()).parseAsync(['node', 'agents-hub', 'init', 'hub', '--no-import'])
  vi.mocked(io.stdout).mockClear()

  await openMenu(
    ...['settings', 'autosync'],
    ...['settings', 'autosync'],
    ...['settings', 'autosync'],
    'settings',
    'back',
    'quit',
  )

  expect(readAutosyncItems()).toEqual([
    {
      value: 'autosync',
      label: 'Autosync: hooks only',
      hint: 'turn it on: the hub syncs by itself after every change',
    },
    { value: 'autosync', label: 'Autosync: on', hint: 'turn it off: only you start a sync' },
    {
      value: 'autosync',
      label: 'Autosync: off',
      hint: 'turn it on: the hub syncs by itself after every change',
    },
    { value: 'autosync', label: 'Autosync: on', hint: 'turn it off: only you start a sync' },
  ])
  expect(vi.mocked(io.stdout).mock.calls.flat()).toEqual([
    'autosync on: it runs in the background and starts with the system',
    'autosync off: from now on only you start a sync',
    'autosync on: it runs in the background and starts with the system',
  ])
  expect(io.stderr).not.toHaveBeenCalled()
  expect(autostart.command?.args.at(-1)).toBe('watch')
})

it('follows sync.auto until there is a choice on this computer', async () => {
  writeHubConfig(hubDir, 'personal: {}', 'sync: { auto: false }')

  await openMenu('settings', 'back', 'quit')

  expect(readAutosyncItems()).toMatchObject([{ label: 'Autosync: off' }])
  expect((await loadMachineSettings(getMachineLookup(io))).isAutosyncOn).toBeUndefined()
})

it('returns to the menu when a step fails', async () => {
  await saveMachineSettings({ isDebug: false, isAutosyncOn: true }, getMachineLookup(io))
  autostart.error = new Error('access denied')

  await openMenu('settings', 'autosync', 'quit')

  expect(io.stderr).toHaveBeenCalledWith('error: autostart was not changed: access denied')
})

it('returns to the menu when the system refuses to read the settings', async () => {
  const settingsFile = getMachineSettingsFile(getMachineLookup(io))
  vi.mocked(io.prompts.select)
    .mockResolvedValueOnce('settings')
    .mockImplementationOnce(async () => {
      rmSync(settingsFile, { force: true })
      mkdirSync(settingsFile, { recursive: true })
      return 'autosync'
    })

  await openMenu('quit')

  expect(io.prompts.select).toHaveBeenCalledTimes(3)
  expect(io.stderr).toHaveBeenCalledWith(expect.stringContaining('error: EISDIR'))
})

it('hides autosync when a broken config leaves its state unknown', async () => {
  writeFileSync(join(hubDir, SHARED_CONFIG_FILE), 'version: [')

  await openMenu('settings', 'back', 'quit')

  expect(readAutosyncItems()).toEqual([])
  expect(io.stderr).toHaveBeenCalledWith(expect.stringContaining('error:'))
})

async function openMenu(...choices: string[]): Promise<void> {
  for (const choice of choices) {
    vi.mocked(io.prompts.select).mockResolvedValueOnce(choice)
  }

  await createProgram(io, vi.fn()).parseAsync(['node', 'agents-hub'])
}

function readAutosyncItems(): SelectOption[] {
  return vi
    .mocked(io.prompts.select)
    .mock.calls.flatMap(([, options]) => options)
    .filter((option) => option.value === 'autosync')
}
