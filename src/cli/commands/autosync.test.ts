import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SHARED_CONFIG_FILE } from '../../core/config/load-config'
import type { HubContext } from '../../core/context'
import { saveHubLocation } from '../../core/hub-location'
import { loadMachineSettings } from '../../core/machine-settings'
import { claimInstance } from '../../platform/instance/single-instance'
import { createFakeAutostart, createTestOs, type FakeAutostart } from '../../testing/fake-autostart'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { createTwoAgentHub, type TwoAgentHub } from '../../testing/two-agent-hub'
import { createTheme } from '../output/theme'
import { createProgram } from '../program'
import { type CliIo, createProcessIo } from '../runtime/cli-io'

// The commands ask for the adapter of this system. Its autostart is replaced for the whole file,
// so that no test can reach the real one.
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

const tempDir = useTempDir('autosync-cli')
let hub: TwoAgentHub
let autostart: FakeAutostart
let context: HubContext

beforeEach(async () => {
  hub = createTwoAgentHub(tempDir())
  autostart = createFakeAutostart()
  system.autostart = autostart
  context = {
    ...createTestContext(hub.hubDir),
    environment: { homeDir: tempDir(), env: getEnv() },
    os: createTestOs(autostart),
  }
  await saveHubLocation(hub.hubDir, context)
})

describe('settings autosync', () => {
  it('turns on and off and is shown in settings', async () => {
    expect((await run('settings')).stdout).toEqual([
      'debug     off',
      'autosync  not chosen, follows sync.auto in agents-hub.yaml',
    ])

    expect(await run('settings', 'autosync', 'on')).toEqual({
      exitCode: 0,
      stdout: ['autosync on: it runs in the background and starts with the system'],
      stderr: [],
    })
    expect(autostart.command?.args.at(-1)).toBe('watch')
    expect(await runJson('settings')).toEqual({ debug: false, autosync: true })

    await run('sync')
    expect(await run('settings', 'autosync', 'off')).toEqual({
      exitCode: 0,
      stdout: [
        'autosync off: from now on only you start a sync',
        `  removed the hub hook from ${join(hub.claudeHome, 'settings.json')}`,
      ],
      stderr: [],
    })
    expect(await runJson('settings')).toEqual({ debug: false, autosync: false })
  })

  it('succeeds without autostart support and says that only hooks sync', async () => {
    system.autostart = undefined

    const result = await run('settings', 'autosync', 'on')

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toEqual([
      'autosync on, but only hooks sync, there is no background process',
      '  background sync is not supported on this system yet',
      '  run "agents-hub sync" once to put the hooks into the agents',
    ])
  })

  it('fails with the reason when autostart cannot be installed', async () => {
    autostart.error = new Error('access denied')

    const result = await run('settings', 'autosync', 'on')

    expect(result.exitCode).toBe(1)
    expect(result.stdout[0]).toBe(
      'autosync on, but only hooks sync, there is no background process',
    )
    expect(result.stderr).toEqual(['error: autostart was not changed: access denied'])
  })

  it('needs a hub to turn on, but not to turn off', async () => {
    writeFileSync(join(context.os.getConfigDir(context.environment), 'hub-path'), '')

    expect((await run('settings', 'autosync', 'on')).exitCode).toBe(1)
    expect((await loadMachineSettings(context)).isAutosyncOn).toBeUndefined()

    expect(await run('settings', 'autosync', 'off')).toEqual({
      exitCode: 0,
      stdout: [
        'autosync off: from now on only you start a sync',
        "  hub not found: hooks it added to the agents' settings may still be there",
      ],
      stderr: [],
    })
  })
})

describe('autosync in status and doctor', () => {
  it('shows the state before and after the choice', async () => {
    expect((await run('status')).stdout.at(-1)).toBe(
      'Autosync: on (not chosen here, follows sync.auto), autostart not installed, watcher not running',
    )
    expect(await readDoctorCodes()).toEqual([])

    await run('settings', 'autosync', 'on')
    expect((await run('status')).stdout.at(-1)).toBe(
      'Autosync: on, autostart installed, watcher not running',
    )
    expect(await readDoctorCodes()).toEqual(['AUTOSYNC_WATCHER_STOPPED'])

    const address = context.os.getInstanceAddress(context.os.getConfigDir(context.environment))
    const watcher = await claimInstance(address, context.logger)
    try {
      expect(await runJson('status')).toMatchObject({
        autosync: { isOn: true, isChosen: true, autostart: 'installed', watcher: 'running' },
      })
      expect(await readDoctorCodes()).toEqual([])

      autostart.command = undefined
      expect(await readDoctorCodes()).toEqual(['AUTOSYNC_AUTOSTART_MISSING'])
    } finally {
      await watcher?.release()
    }
  })

  it('does not warn about a watcher that this system cannot start', async () => {
    system.autostart = undefined
    await run('settings', 'autosync', 'on')

    expect(await readDoctorCodes()).toEqual([])
  })

  it('advises to remove sync.auto: false only after a choice', async () => {
    const configFile = join(hub.hubDir, SHARED_CONFIG_FILE)
    writeFileSync(configFile, `${readFileSync(configFile, 'utf8')}sync: { auto: false }\n`)
    expect(await readDoctorCodes()).toEqual([])

    await run('settings', 'autosync', 'off')

    expect(await readDoctorCodes()).toEqual(['SYNC_AUTO_UNUSED'])
  })
})

describe('autosync and eject', () => {
  it('says that the last agent turns autosync off and fails when a step does', async () => {
    mkdirSync(join(hub.hubDir, '.git'))
    await run('settings', 'autosync', 'on')

    const preview = await run('eject', '--dry-run')
    expect(preview.stdout.slice(0, 2)).toEqual([
      'Dry run: planned changes',
      'turn off autosync: no agent stays connected',
    ])
    expect(autostart.command).toBeDefined()

    autostart.error = new Error('access denied')
    const result = await run('eject')

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toEqual(['error: autostart was not changed: access denied'])
    expect(result.stdout).toContain('autosync turned off: no agent stays connected')
    expect((await loadMachineSettings(context)).isAutosyncOn).toBe(false)
  })
})

function getEnv(): Record<string, string> {
  const configHome = join(tempDir(), 'config')

  return { APPDATA: configHome, XDG_CONFIG_HOME: configHome }
}

async function run(...args: string[]) {
  const result = { exitCode: 0, stdout: [] as string[], stderr: [] as string[] }
  const io: CliIo = {
    ...createProcessIo(),
    cwd: tempDir(),
    homeDir: tempDir(),
    env: getEnv(),
    stdout: (text) => result.stdout.push(text),
    stderr: (text) => result.stderr.push(text),
    isInteractive: false,
    theme: createTheme(false),
  }
  const program = createProgram(io, (code) => {
    result.exitCode = code
  })

  await program.parseAsync(['node', 'agents-hub', ...args])

  return result
}

async function runJson(...args: string[]): Promise<unknown> {
  return JSON.parse((await run('--json', ...args)).stdout.join('\n'))
}

async function readDoctorCodes(): Promise<string[]> {
  const report = (await runJson('doctor')) as { diagnostics: { code: string }[] }

  return report.diagnostics
    .map((diagnostic) => diagnostic.code)
    .filter((code) => code.startsWith('AUTOSYNC_') || code.startsWith('SYNC_AUTO_'))
}
