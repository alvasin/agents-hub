import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { SHARED_CONFIG_FILE } from '../../core/config/load-config'
import { loadMachineSettings, saveMachineSettings } from '../../core/machine-settings'
import { createFakeAutostart, type FakeAutostart } from '../../testing/fake-autostart'
import { useTempDir } from '../../testing/temp-dir'
import { writeHubConfig, writeSkill } from '../../testing/two-agent-hub'
import { createTheme } from '../output/theme'
import { createProgram } from '../program'
import type { CliIo } from '../runtime/cli-io'
import { getMachineLookup } from '../runtime/create-context'
import type { Prompts } from '../runtime/prompts'

// Setup and the menu can switch autosync. The autostart is replaced for the whole file, so that no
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

const tempDir = useTempDir('agents-menu')
let autostart: FakeAutostart
let io: CliIo
let hubDir: string
let codexHome: string

beforeEach(() => {
  autostart = createFakeAutostart()
  system.autostart = autostart
  hubDir = join(tempDir(), 'hub')
  codexHome = join(tempDir(), '.codex')
  mkdirSync(join(tempDir(), '.claude'))
  writeSkill(join(hubDir, 'skills', 'seo'), '# seo')
  writeSkill(join(codexHome, 'skills', 'seo'), '# seo from codex')
  writeHubConfig(
    hubDir,
    'personal: {}',
    'targets:\n  - { agent: claude-code, workspace: personal }',
  )

  const configHome = join(tempDir(), 'config')
  io = {
    cwd: tempDir(),
    homeDir: tempDir(),
    env: { APPDATA: configHome, XDG_CONFIG_HOME: configHome },
    stdout: vi.fn(),
    stderr: vi.fn(),
    now: () => new Date('2026-12-24T10:00:00Z'),
    isInteractive: true,
    theme: createTheme(false),
    prompts: {
      text: vi.fn<Prompts['text']>(),
      multiselect: vi.fn<Prompts['multiselect']>(),
      confirm: vi.fn<Prompts['confirm']>(async () => true),
      select: vi.fn<Prompts['select']>(),
      note: vi.fn(),
      spinner: () => ({ stop: vi.fn() }),
    },
  }
})

it('connects an agent after a question and a plan, then disconnects it', async () => {
  await openMenu('agents', 'available:codex', 'codex', 'connected:codex', 'quit')

  expect(io.stderr).not.toHaveBeenCalled()
  expect(io.prompts.note).toHaveBeenCalledWith(
    ['Gets from the hub: 0 skills', 'Every agent uses seo from codex'],
    'Connect codex',
  )
  expect(io.prompts.note).toHaveBeenCalledWith(
    [
      'It keeps its own copies of 1 skill.',
      'Later changes in the hub will not reach it.',
      'Other agents and the hub stay as they are.',
    ],
    'Disconnect codex',
  )
  expect(readFileSync(join(tempDir(), '.claude', 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe(
    '# seo from codex',
  )
  expect(lstatSync(join(codexHome, 'skills', 'seo')).isSymbolicLink()).toBe(false)
  expect(readConfig()).not.toContain('codex')
  expect(io.stdout).not.toHaveBeenCalledWith(expect.stringContaining('Autosync is off'))
})

it('changes nothing when the question or the plan is declined', async () => {
  const config = readConfig()
  vi.mocked(io.prompts.confirm).mockResolvedValue(false)

  await openMenu(
    ...['agents', 'available:codex', undefined],
    ...['available:codex', 'hub', 'connected:claude-code', 'back', 'quit'],
  )

  expect(io.prompts.confirm).toHaveBeenCalledTimes(2)
  expect(readConfig()).toBe(config)
  expect(existsSync(join(hubDir, '.hub', 'backups'))).toBe(false)
  expect(readFileSync(join(codexHome, 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe(
    '# seo from codex',
  )
})

it('says that disconnecting the last agent turns autosync off and shows failures', async () => {
  await saveMachineSettings({ isDebug: false, isAutosyncOn: true }, getMachineLookup(io))
  autostart.error = new Error('access denied')

  await openMenu('agents', 'connected:claude-code', 'quit')

  expect(io.prompts.note).toHaveBeenCalledWith(
    expect.arrayContaining(['Autosync will be turned off: no agent stays connected.']),
    'Disconnect claude-code',
  )
  expect(io.stderr).toHaveBeenCalledWith('error: autostart was not changed: access denied')
  expect((await loadMachineSettings(getMachineLookup(io))).isAutosyncOn).toBe(false)
})

it('hints how to turn autosync on when an agent is connected while it is off', async () => {
  await saveMachineSettings({ isDebug: false, isAutosyncOn: false }, getMachineLookup(io))

  await openMenu('agents', 'available:codex', 'codex', 'back', 'quit')

  expect(io.stdout).toHaveBeenCalledWith(
    'Autosync is off: changes will not sync by themselves. Turn it on: agents-hub settings autosync on',
  )
})

async function openMenu(...choices: (string | undefined)[]): Promise<void> {
  for (const choice of choices) {
    vi.mocked(io.prompts.select).mockResolvedValueOnce(choice)
  }

  await createProgram(io, vi.fn()).parseAsync(['node', 'agents-hub', '--hub', hubDir])
  expect(io.prompts.select).toHaveBeenCalledTimes(choices.length)
}

function readConfig(): string {
  return readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')
}
