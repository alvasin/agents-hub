import { once } from 'node:events'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveMachineSettings } from '../src/core/machine-settings'
import { getOsAdapter } from '../src/platform/os/os-adapter'
import { useTempDir } from '../src/testing/temp-dir'
import { runBuiltCli, type StartedCli, startBuiltCli } from './built-cli'

// Longer than the watcher waits for silence plus a run on a slow CI machine.
const SYNC_TIMEOUT = { timeout: 30_000, interval: 200 }
const SILENCE_MS = 6_000

// Short: macOS limits the length of a socket path.
const homeDir = useTempDir('w')
let hubDir: string
let claudeSkills: string
let codexSkills: string
let started: StartedCli[]

beforeEach(() => {
  started = []
  hubDir = join(homeDir(), 'hub')
  claudeSkills = join(homeDir(), '.claude', 'skills')
  codexSkills = join(homeDir(), '.codex', 'skills')
  writeSkill(claudeSkills, 'seo')
  writeSkill(codexSkills, 'pdf')
  run('init', hubDir)
  run('sync')
})

// Registered after the temp folder hook, so it runs before the folder is removed.
afterEach(async () => {
  for (const { process: child } of started) {
    if (isRunning(child)) {
      child.kill('SIGKILL')
      await once(child, 'exit')
    }
  }
})

describe('built CLI: watch', () => {
  it('shares a new skill and a change of the config without a manual sync', async () => {
    const watcher = await startWatch()

    writeSkill(codexSkills, 'notes')
    for (const skillsDir of [claudeSkills, codexSkills]) {
      await vi.waitFor(() => expect(isLink(join(skillsDir, 'notes'))).toBe(true), SYNC_TIMEOUT)
    }
    await vi.waitFor(
      () => expect(watcher.readOutput()).toContain('new in the hub: notes'),
      SYNC_TIMEOUT,
    )

    writeSkill(join(hubDir, 'skills'), 'review')
    await vi.waitFor(() => expect(isLink(join(codexSkills, 'review'))).toBe(true), SYNC_TIMEOUT)
  })

  it('has one process however many are started', async () => {
    const candidates = Array.from({ length: 10 }, () => start('watch'))
    await vi.waitFor(
      () => expect(candidates.filter(({ process: child }) => isRunning(child))).toHaveLength(1),
      SYNC_TIMEOUT,
    )

    const others = candidates.filter(({ process: child }) => !isRunning(child))
    for (const other of others) {
      expect(other.process.exitCode).toBe(0)
      expect(other.readOutput()).toContain('already running')
    }

    const [owner] = candidates.filter(({ process: child }) => isRunning(child))
    owner?.process.kill('SIGKILL')
    if (owner !== undefined) {
      await once(owner.process, 'exit')
    }
    await startWatch()
  })

  it('goes quiet after one change', async () => {
    await startWatch()
    await delay(SILENCE_MS)
    const runsBefore = countSyncRuns()

    writeSkill(join(hubDir, 'skills'), 'review')
    await vi.waitFor(() => expect(isLink(join(codexSkills, 'review'))).toBe(true), SYNC_TIMEOUT)
    await delay(SILENCE_MS)
    const runsAfterChange = countSyncRuns()
    await delay(SILENCE_MS)

    expect(runsAfterChange - runsBefore).toBeLessThanOrEqual(2)
    expect(countSyncRuns()).toBe(runsAfterChange)
  })

  it('waits until a skill is copied completely', async () => {
    await startWatch()

    const names = Array.from({ length: 12 }, (_, index) => `part-${index}.md`)
    writeSkill(codexSkills, 'notes')
    for (const name of names) {
      await delay(700)
      writeText(join(codexSkills, 'notes', 'parts', name), name)
    }
    await vi.waitFor(() => expect(isLink(join(codexSkills, 'notes'))).toBe(true), SYNC_TIMEOUT)

    const collected = readdirSync(join(hubDir, 'skills', 'notes', 'parts'))
    expect(collected.sort()).toEqual([...names].sort())
  })

  it('keeps a skill in the hub and other agents when one agent loses it', async () => {
    await startWatch()

    rmSync(join(codexSkills, 'seo'), { recursive: true })
    await delay(SILENCE_MS)

    expect(existsSync(join(hubDir, 'skills', 'seo', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(claudeSkills, 'seo', 'SKILL.md'))).toBe(true)
  })

  it('does not bring links back after eject', async () => {
    await startWatch()

    run('eject')
    await delay(SILENCE_MS)

    expect(isLink(join(claudeSkills, 'seo'))).toBe(false)
    expect(existsSync(join(claudeSkills, 'seo', 'SKILL.md'))).toBe(true)
  })

  it('stops when sync.auto is turned off and does not start again', async () => {
    const watcher = await startWatch()

    const configFile = join(hubDir, 'agents-hub.yaml')
    writeText(configFile, readFileSync(configFile, 'utf8').replace('auto: true', 'auto: false'))
    await vi.waitFor(() => expect(isRunning(watcher.process)).toBe(false), SYNC_TIMEOUT)
    const again = runBuiltCli(homeDir(), ['watch', '--json'])

    expect(watcher.process.exitCode).toBe(0)
    expect(again.exitCode).toBe(1)
    expect(JSON.parse(again.stdout)).toMatchObject({ error: { code: 'AUTO_SYNC_OFF' } })
  })

  it('stops without a sync when autosync is turned off on this computer', async () => {
    const watcher = await startWatch()
    await delay(SILENCE_MS)
    const runsBefore = countSyncRuns()

    const lookup = { environment: { homeDir: homeDir(), env: {} }, os: getOsAdapter() }
    await saveMachineSettings({ isDebug: false, isAutosyncOn: false }, lookup)
    await vi.waitFor(() => expect(isRunning(watcher.process)).toBe(false), SYNC_TIMEOUT)
    expect(countSyncRuns()).toBe(runsBefore)
    const again = runBuiltCli(homeDir(), ['watch', '--json'])

    expect(watcher.process.exitCode).toBe(0)
    expect(watcher.readOutput()).toContain('agents-hub settings autosync on')
    expect(JSON.parse(again.stdout)).toMatchObject({
      error: {
        code: 'AUTO_SYNC_OFF',
        message: expect.stringContaining('agents-hub settings autosync on'),
      },
    })
  })
})

function start(...args: string[]): StartedCli {
  const cli = startBuiltCli(homeDir(), args)
  started.push(cli)

  return cli
}

async function startWatch(): Promise<StartedCli> {
  const watcher = start('watch')
  await vi.waitFor(() => expect(watcher.readOutput()).toContain('Watching'), SYNC_TIMEOUT)

  return watcher
}

function isRunning(child: StartedCli['process']): boolean {
  return child.exitCode === null && child.signalCode === null
}

// Every sync logs once that it read the config.
function countSyncRuns(): number {
  const logsDir = join(hubDir, '.hub', 'logs')
  const text = readdirSync(logsDir)
    .map((name) => readFileSync(join(logsDir, name), 'utf8'))
    .join('')

  return text.split('\n').filter((line) => line.includes('DEBUG config: read')).length
}

function run(...args: string[]): void {
  const result = runBuiltCli(homeDir(), args)
  expect(result.exitCode, `agents-hub ${args.join(' ')}\n${result.stdout}${result.stderr}`).toBe(0)
}

function isLink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true
}

function writeSkill(skillsDir: string, name: string): void {
  const text = `---\nname: ${name}\ndescription: Test skill\n---\n# ${name}\n`
  writeText(join(skillsDir, name, 'SKILL.md'), text)
}

function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
