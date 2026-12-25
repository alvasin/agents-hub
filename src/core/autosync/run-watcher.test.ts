import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { getMachineSettingsFile, saveMachineSettings } from '../machine-settings'
import type { SyncRun } from './run-sync-process'
import { runWatcher, type StopReason } from './run-watcher'
import type { RunTiming } from './schedule-runs'

const tempDir = useTempDir('watcher')

// The real proportions, but short enough for a test. "check" never comes.
const FAST_TIMING: RunTiming = {
  quiet: 100,
  maxWait: 3_000,
  check: 60_000,
  retryDelays: [100, 100, 100],
  failurePauses: [300, 1_000, 60_000],
  quickRunGap: 1_000,
  quickRunLimit: 5,
  quickRunPause: 60_000,
}
const SILENCE_MS = 700

const DONE: SyncRun = { kind: 'done', changeCount: 0, collected: [], waiting: [] }

let hubDir: string
let codexSkills: string
let context: HubContext
let version: string | undefined
let runCount: number
let controller: AbortController
let finished: Promise<StopReason> | undefined

beforeEach(() => {
  hubDir = join(tempDir(), 'hub')
  codexSkills = join(tempDir(), 'codex', 'skills')
  context = createTestContext(hubDir)
  context.environment = {
    homeDir: tempDir(),
    env: { CODEX_HOME: join(tempDir(), 'codex') },
  }
  version = '1.0.0'
  runCount = 0
  controller = new AbortController()
  finished = undefined
  mkdirSync(join(hubDir, 'skills'), { recursive: true })
  mkdirSync(join(hubDir, '.hub'))
  mkdirSync(codexSkills, { recursive: true })
  writeConfig()
})

afterEach(async () => {
  controller.abort()
  await finished
})

function writeConfig(isAuto = true): void {
  const lines = [
    'version: 1',
    'workspaces: { personal: {} }',
    'targets: [{ agent: codex, workspace: personal }]',
    `sync: { auto: ${isAuto} }`,
  ]
  writeFileSync(join(hubDir, SHARED_CONFIG_FILE), `${lines.join('\n')}\n`)
}

async function chooseAutosync(isAutosyncOn: boolean): Promise<void> {
  await saveMachineSettings({ isDebug: false, isAutosyncOn }, context)
}

async function startWatcher(
  runSync: () => Promise<SyncRun> = async () => DONE,
  timing = FAST_TIMING,
): Promise<void> {
  finished = runWatcher(context, {
    runSync: () => {
      runCount += 1
      return runSync()
    },
    onRun: () => {},
    readVersion: async () => version,
    signal: controller.signal,
    timing,
  })
  await vi.waitFor(() => expect(runCount).toBeGreaterThan(0))
  // macOS may deliver events from just before the start.
  await delay(SILENCE_MS)
  runCount = 0
}

describe('runWatcher', () => {
  it('runs after a change in the hub or in an agent and then stays silent', async () => {
    await startWatcher()

    mkdirSync(join(codexSkills, 'pdf'))
    await delay(SILENCE_MS)
    expect(runCount).toBe(1)

    writeConfig()
    await delay(SILENCE_MS)
    expect(runCount).toBe(2)
  })

  it('ignores what the hub writes for itself', async () => {
    await startWatcher()

    writeFileSync(join(hubDir, '.hub', 'manifest.json'), '{}')
    rmSync(join(hubDir, '.hub'), { recursive: true })
    mkdirSync(join(hubDir, '.hub'))
    await delay(SILENCE_MS)

    expect(runCount).toBe(0)
  })

  it('answers 500 changes with at most two runs, one at a time', async () => {
    let activeCount = 0
    let maxActiveCount = 0
    await startWatcher(async () => {
      activeCount += 1
      maxActiveCount = Math.max(maxActiveCount, activeCount)
      await delay(200)
      activeCount -= 1
      return DONE
    })

    for (let index = 0; index < 500; index += 1) {
      writeFileSync(join(hubDir, 'skills', `${index}.txt`), '')
    }
    await delay(2 * SILENCE_MS)

    expect(runCount).toBeGreaterThan(0)
    expect(runCount).toBeLessThanOrEqual(2)
    expect(maxActiveCount).toBe(1)
  })

  it('stops a loop of runs that cause each other', async () => {
    await startWatcher()
    let isLooping = true
    const timer = setInterval(() => {
      if (isLooping) writeFileSync(join(codexSkills, 'state.txt'), String(runCount))
    }, 250)

    await delay(4_000)
    const countWhilePaused = runCount
    await delay(1_000)
    isLooping = false
    clearInterval(timer)

    expect(countWhilePaused).toBeGreaterThan(0)
    expect(countWhilePaused).toBeLessThanOrEqual(FAST_TIMING.quickRunLimit + 2)
    expect(runCount).toBe(countWhilePaused)
  }, 15_000)

  it('waits longer and longer when sync keeps failing', async () => {
    finished = undefined
    await startWatcher(async () => ({ kind: 'failed', message: 'boom' }))

    writeConfig()
    await delay(1_500)

    // The start and the runs after 300 and 1000 ms, then a minute of silence.
    expect(runCount).toBeLessThanOrEqual(2)
    const countWhilePaused = runCount
    writeConfig()
    await delay(SILENCE_MS)
    expect(runCount).toBe(countWhilePaused)
  })

  it('watches the new folder after the old one was replaced', async () => {
    await startWatcher()
    renameSync(codexSkills, `${codexSkills}-old`)
    mkdirSync(codexSkills)
    writeConfig()
    await delay(2 * SILENCE_MS)
    runCount = 0

    mkdirSync(join(codexSkills, 'pdf'))
    await delay(SILENCE_MS)

    expect(runCount).toBe(1)
  })

  it('survives a config that is broken for a while', async () => {
    await startWatcher()

    writeFileSync(join(hubDir, SHARED_CONFIG_FILE), 'version: [')
    await delay(SILENCE_MS)
    writeConfig()
    await delay(SILENCE_MS)

    expect(runCount).toBe(2)
  })

  it('stops when automatic sync is turned off', async () => {
    await startWatcher()

    writeConfig(false)

    expect(await finished).toBe('auto-sync-off')
  })

  it('stops when autosync is turned off on this computer, without a sync', async () => {
    await startWatcher()

    await chooseAutosync(false)

    expect(await finished).toBe('auto-sync-off')
    expect(runCount).toBe(0)
  })

  it('keeps running with sync.auto off when autosync is on for this computer', async () => {
    writeConfig(false)
    await chooseAutosync(true)
    await startWatcher()

    mkdirSync(join(codexSkills, 'pdf'))
    await delay(SILENCE_MS)

    expect(runCount).toBe(1)
  })

  it.each([
    ['on this computer', () => chooseAutosync(false)],
    ['in the config', async () => writeConfig(false)],
  ])('stops during a pause after failures when turned off %s', async (_place, turnOff) => {
    await startWatcher(async () => ({ kind: 'failed', message: 'boom' }))
    // The runs after 300 and 1000 ms; the next one is a minute away.
    await delay(1_500)
    runCount = 0

    const turnedOffAt = performance.now()
    await turnOff()

    expect(await finished).toBe('auto-sync-off')
    expect(performance.now() - turnedOffAt).toBeLessThan(3_000)
    expect(runCount).toBe(0)
  })

  it.each([
    ['broken', () => writeFileSync(join(hubDir, SHARED_CONFIG_FILE), 'version: [')],
    ['missing', () => rmSync(join(hubDir, SHARED_CONFIG_FILE))],
  ])('stops when turned off on this computer while the config is %s', async (_state, damage) => {
    await startWatcher()
    damage()
    await delay(SILENCE_MS)
    runCount = 0

    await chooseAutosync(false)

    expect(await finished).toBe('auto-sync-off')
    expect(runCount).toBe(0)
  })

  it('stops during a pause after too many quick runs', async () => {
    await startWatcher(async () => DONE, { ...FAST_TIMING, quickRunLimit: 1 })
    for (const name of ['pdf', 'seo']) {
      mkdirSync(join(codexSkills, name))
      await delay(SILENCE_MS)
    }
    runCount = 0
    mkdirSync(join(codexSkills, 'notes'))
    await delay(SILENCE_MS)
    expect(runCount).toBe(0)

    await chooseAutosync(false)

    expect(await finished).toBe('auto-sync-off')
    expect(runCount).toBe(0)
  })

  it('goes on without a sync when other settings change or the file is half-written', async () => {
    await startWatcher()

    await saveMachineSettings({ isDebug: true }, context)
    await delay(2 * SILENCE_MS)
    writeFileSync(getMachineSettingsFile(context), '{ "autosync": fal')
    await delay(2 * SILENCE_MS)
    expect(runCount).toBe(0)
    mkdirSync(join(codexSkills, 'pdf'))
    await delay(SILENCE_MS)
    expect(runCount).toBe(1)

    await chooseAutosync(false)
    expect(await finished).toBe('auto-sync-off')
  })

  it('stops after a run when another version of the tool is installed', async () => {
    await startWatcher()

    // The package is gone for a moment while it is being replaced.
    version = undefined
    mkdirSync(join(codexSkills, 'pdf'))
    await delay(SILENCE_MS)
    expect(runCount).toBe(1)

    version = '1.1.0'
    mkdirSync(join(codexSkills, 'seo'))

    expect(await finished).toBe('updated')
    expect(runCount).toBe(2)
  })

  it('stops when sync fails because the tool was removed', async () => {
    await startWatcher(async () => {
      const isRemoved = version === undefined

      return isRemoved ? { kind: 'failed', message: 'no such file' } : DONE
    })

    version = undefined
    mkdirSync(join(codexSkills, 'pdf'))

    expect(await finished).toBe('tool-missing')
    expect(runCount).toBe(1)
  })

  it('lets a running sync finish before it stops', async () => {
    let isFinished = false
    await startWatcher(async () => {
      isFinished = false
      await delay(400)
      isFinished = true
      return DONE
    })

    writeConfig()
    await vi.waitFor(() => expect(runCount).toBe(1))
    controller.abort()

    expect(await finished).toBe('stopped')
    expect(isFinished).toBe(true)
  })
})
