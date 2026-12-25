import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createFakeAutostart, createTestOs, type FakeAutostart } from '../../testing/fake-autostart'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { createTwoAgentHub, type TwoAgentHub } from '../../testing/two-agent-hub'
import { SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { saveHubLocation } from '../hub-location'
import { loadMachineSettings, saveMachineSettings } from '../machine-settings'
import { MANIFEST_FILE, readManifest } from '../state/manifest'
import { SYNC_LOCK_FILE } from '../state/sync-lock'
import { syncHub } from '../sync/sync-hub'
import { turnAutosyncOff, turnAutosyncOn } from './switch-autosync'

const tempDir = useTempDir('switch')
const TOOL = { program: 'node', args: ['main.js'] }
const WATCH_COMMAND = { program: 'node', args: ['main.js', 'watch'] }
const SYNC_ALL = { dryRun: false, targetIds: [], now: new Date('2026-12-25T10:00:00Z') }
const USER_SETTINGS = {
  theme: 'dark',
  hooks: {
    SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'echo mine' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'echo bye' }] }],
  },
}

let hub: TwoAgentHub
let autostart: FakeAutostart
let context: HubContext
let settingsFile: string

beforeEach(async () => {
  hub = createTwoAgentHub(tempDir())
  autostart = createFakeAutostart()
  context = createContext(autostart)
  settingsFile = join(hub.claudeHome, 'settings.json')
  await saveHubLocation(hub.hubDir, context)
})

describe('turnAutosyncOn', () => {
  it('saves the choice, sets up autostart and puts the git hooks back', async () => {
    mkdirSync(join(hub.hubDir, '.git'))

    const result = await turnAutosyncOn(context, TOOL)

    expect(result).toMatchObject({ autostart: 'installed', failures: [] })
    expect(result.gitHooks.map((hook) => hook.change)).toEqual(['installed', 'installed'])
    expect(await readChoice()).toBe(true)
    expect(autostart.command).toMatchObject(WATCH_COMMAND)
  })

  it('passes on the variables that decide where a sync looks, and no others', async () => {
    const env = { ...context.environment.env, PATH: '/bin', CODEX_HOME: '/codex', TOKEN: 'secret' }

    await turnAutosyncOn({ ...context, environment: { ...context.environment, env } }, TOOL)

    expect(autostart.command?.env).toMatchObject({ PATH: '/bin', CODEX_HOME: '/codex' })
    expect(autostart.command?.env).not.toHaveProperty('TOKEN')
  })

  it('can be repeated and keeps the other settings', async () => {
    await saveMachineSettings({ isDebug: true }, context)

    await turnAutosyncOn(context, TOOL)
    const again = await turnAutosyncOn(context, TOOL)

    expect(again).toEqual({ autostart: 'installed', gitHooks: [], failures: [] })
    expect(await loadMachineSettings(context)).toEqual({ isDebug: true, isAutosyncOn: true })
  })

  it('stays on without autostart support', async () => {
    context = createContext(undefined)

    const result = await turnAutosyncOn(context, TOOL)

    expect(result).toEqual({ autostart: 'unsupported', gitHooks: [], failures: [] })
    expect(await readChoice()).toBe(true)
  })

  it('stays on and tells the reason when autostart cannot be installed', async () => {
    autostart.error = new Error('access denied')

    const result = await turnAutosyncOn(context, TOOL)

    expect(result.autostart).toBe('failed')
    expect(result.failures).toEqual([{ step: 'autostart', message: 'access denied' }])
    expect(await readChoice()).toBe(true)
  })

  it('does not install autostart that would sync another hub', async () => {
    await saveHubLocation(join(tempDir(), 'other'), context)

    const result = await turnAutosyncOn(context, TOOL)

    expect(result.autostart).toBe('failed')
    expect(result.failures[0]?.message).toContain('agents-hub init')
    expect(autostart.command).toBeUndefined()
  })

  it.each([
    'C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\1a2b\\node_modules\\agents-hub\\main.js',
    '/home/me/.cache/pnpm/dlx/1a2b/node_modules/agents-hub/main.js',
  ])('does not install autostart from a temporary folder: %s', async (script) => {
    const result = await turnAutosyncOn(context, { program: 'node', args: [script] })

    expect(result.autostart).toBe('failed')
    expect(result.failures[0]?.message).toContain('npm install -g')
    expect(autostart.command).toBeUndefined()
  })

  it('changes nothing when the config of the hub is broken', async () => {
    writeFileSync(join(hub.hubDir, SHARED_CONFIG_FILE), 'version: 2\n')

    await expect(turnAutosyncOn(context, TOOL)).rejects.toMatchObject({ code: 'CONFIG_INVALID' })
    expect(await readChoice()).toBeUndefined()
    expect(autostart.command).toBeUndefined()
  })
})

describe('turnAutosyncOff', () => {
  it('removes only our hook from the settings of the agent and syncs nothing else', async () => {
    await syncWithUserSettings()
    await turnAutosyncOn(context, TOOL)
    expect(readFileSync(settingsFile, 'utf8')).toContain('agents-hub')
    const skillsBefore = (await readManifest(hub.hubDir)).targets.codex
    mkdirSync(join(hub.hubDir, 'skills', 'late'))
    writeFileSync(join(hub.hubDir, 'skills', 'late', 'SKILL.md'), '# late')

    const result = await turnAutosyncOff(context, context)

    expect(result).toEqual({ removedHooks: [settingsFile], isHubMissing: false, failures: [] })
    expect(readSettings()).toEqual(USER_SETTINGS)
    expect(await readChoice()).toBe(false)
    expect(autostart.command).toBeUndefined()
    const manifest = await readManifest(hub.hubDir)
    expect(JSON.stringify(manifest)).not.toContain('json-item')
    expect(manifest.targets.codex).toEqual(skillsBefore)
    expect(existsSync(join(hub.claudeHome, 'skills', 'late'))).toBe(false)
  })

  it('can be repeated without writing the settings of the agent again', async () => {
    await syncWithUserSettings()
    await turnAutosyncOff(context, context)
    const ownFormat = JSON.stringify(USER_SETTINGS)
    writeFileSync(settingsFile, ownFormat)

    const again = await turnAutosyncOff(context, context)

    expect(again).toEqual({ removedHooks: [], isHubMissing: false, failures: [] })
    expect(readFileSync(settingsFile, 'utf8')).toBe(ownFormat)
  })

  it('removes the hooks although autostart cannot be removed', async () => {
    await syncWithUserSettings()
    await turnAutosyncOn(context, TOOL)
    autostart.error = new Error('access denied')

    const result = await turnAutosyncOff(context, context)

    expect(result.failures).toEqual([{ step: 'autostart', message: 'access denied' }])
    expect(await readChoice()).toBe(false)
    expect(readSettings()).toEqual(USER_SETTINGS)
  })

  it('keeps a hook in the manifest while the settings of the agent are unreadable', async () => {
    await syncWithUserSettings()
    await turnAutosyncOn(context, TOOL)
    const synced = readFileSync(settingsFile, 'utf8')
    writeFileSync(settingsFile, '{ broken')

    const failed = await turnAutosyncOff(context, context)
    expect(failed.failures).toMatchObject([{ step: 'session-hooks' }])
    expect(failed.failures[0]?.message).toContain(settingsFile)
    expect(readFileSync(settingsFile, 'utf8')).toBe('{ broken')
    expect(autostart.command).toBeUndefined()

    writeFileSync(settingsFile, synced)
    const retried = await turnAutosyncOff(context, context)
    expect(retried.failures).toEqual([])
    expect(readSettings()).toEqual(USER_SETTINGS)
  })

  it('works with a broken config', async () => {
    await syncWithUserSettings()
    writeFileSync(join(hub.hubDir, SHARED_CONFIG_FILE), 'version: 2\n')

    const result = await turnAutosyncOff(context, context)

    expect(result.failures).toEqual([])
    expect(readSettings()).toEqual(USER_SETTINGS)
  })

  it('reports a broken manifest and still turns the rest off', async () => {
    await syncWithUserSettings()
    await turnAutosyncOn(context, TOOL)
    writeFileSync(join(hub.hubDir, MANIFEST_FILE), '{ broken')

    const result = await turnAutosyncOff(context, context)

    expect(result.failures).toMatchObject([{ step: 'session-hooks' }])
    expect(await readChoice()).toBe(false)
    expect(autostart.command).toBeUndefined()
  })

  it('works without a hub and does not create its folder again', async () => {
    await turnAutosyncOn(context, TOOL)
    rmSync(hub.hubDir, { recursive: true })

    const withDeletedHub = await turnAutosyncOff(context, context)
    const withoutHub = await turnAutosyncOff(context, undefined)

    const expected = { removedHooks: [], isHubMissing: true, failures: [] }
    expect(withDeletedHub).toEqual(expected)
    expect(withoutHub).toEqual(expected)
    expect(existsSync(hub.hubDir)).toBe(false)
    expect(await readChoice()).toBe(false)
    expect(autostart.command).toBeUndefined()
  })

  it('waits for the sync lock before it touches the agents', async () => {
    await syncWithUserSettings()
    const synced = readFileSync(settingsFile, 'utf8')
    writeFileSync(join(hub.hubDir, SYNC_LOCK_FILE), String(process.pid))

    const result = await turnAutosyncOff(context, context)

    expect(result.failures).toMatchObject([{ step: 'session-hooks' }])
    expect(readFileSync(settingsFile, 'utf8')).toBe(synced)
    expect(await readChoice()).toBe(false)
  }, 15_000)
})

function createContext(fake: FakeAutostart | undefined): HubContext {
  const configHome = join(tempDir(), 'config')
  const env = { APPDATA: configHome, XDG_CONFIG_HOME: configHome }

  return {
    ...createTestContext(hub.hubDir),
    environment: { homeDir: tempDir(), env },
    os: createTestOs(fake),
  }
}

async function readChoice(): Promise<boolean | undefined> {
  return (await loadMachineSettings(context)).isAutosyncOn
}

async function syncWithUserSettings(): Promise<void> {
  writeFileSync(settingsFile, JSON.stringify(USER_SETTINGS))
  await syncHub(context, SYNC_ALL)
}

function readSettings(): unknown {
  return JSON.parse(readFileSync(settingsFile, 'utf8'))
}
