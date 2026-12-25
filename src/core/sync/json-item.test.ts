import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DesiredEntry } from '../../adapters/agent-adapter'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import type { HubContext } from '../context'
import { BACKUPS_DIR, getBackupRunName } from '../state/backup'
import { readManifest } from '../state/manifest'
import { type ApplyOptions, applyPlan } from './apply-plan'
import { planTarget } from './plan-target'

const tempDir = useTempDir('sync-json-item')
const options: ApplyOptions = { now: new Date('2026-12-15T10:20:30Z') }
const MARKER = 'agents-hub sync --auto --quiet'
const OUR_HOOK = { matcher: 'startup', hooks: [{ type: 'command', command: MARKER }] }
const USER_HOOK = { matcher: 'resume', hooks: [{ type: 'command', command: 'echo hi' }] }

let hubDir: string
let home: string
let settingsPath: string
let context: HubContext

beforeEach(() => {
  hubDir = join(tempDir(), 'hub')
  home = join(tempDir(), 'home')
  settingsPath = join(home, 'settings.json')
  mkdirSync(hubDir)
  mkdirSync(home)
  context = createTestContext(hubDir)
})

function hookEntry(item: unknown = OUR_HOOK): DesiredEntry[] {
  return [
    {
      kind: 'json-item',
      path: settingsPath,
      listPath: ['hooks', 'SessionStart'],
      marker: MARKER,
      item,
    },
  ]
}

async function sync(desired: DesiredEntry[]) {
  const manifest = await readManifest(hubDir)
  const plan = await planTarget('agent', home, desired, manifest, context)

  return applyPlan(plan, manifest, context, options)
}

function readSettings(): unknown {
  return JSON.parse(readFileSync(settingsPath, 'utf8'))
}

describe('JSON item in a user file', () => {
  it('creates the file when it is missing, and the next sync only keeps it', async () => {
    await sync(hookEntry())

    expect(readSettings()).toEqual({ hooks: { SessionStart: [OUR_HOOK] } })

    const { result } = await sync(hookEntry())
    expect(result.done).toEqual([])
  })

  it('adds the item next to the user settings and backs up the file first', async () => {
    const original = { model: 'opus', hooks: { SessionStart: [USER_HOOK] } }
    writeFileSync(settingsPath, JSON.stringify(original))

    await sync(hookEntry())

    expect(readSettings()).toEqual({
      model: 'opus',
      hooks: { SessionStart: [USER_HOOK, OUR_HOOK] },
    })
    const backupPath = join(
      hubDir,
      BACKUPS_DIR,
      getBackupRunName(options.now),
      'agent',
      'settings.json',
    )
    expect(JSON.parse(readFileSync(backupPath, 'utf8'))).toEqual(original)
  })

  it('replaces an outdated item of ours instead of adding a second one', async () => {
    await sync(hookEntry({ matcher: 'old', hooks: [{ type: 'command', command: MARKER }] }))

    await sync(hookEntry())

    expect(readSettings()).toEqual({ hooks: { SessionStart: [OUR_HOOK] } })
  })

  it('removes only its item when it is no longer desired', async () => {
    writeFileSync(settingsPath, JSON.stringify({ hooks: { SessionStart: [USER_HOOK] } }))
    await sync(hookEntry())

    await sync([])

    expect(readSettings()).toEqual({ hooks: { SessionStart: [USER_HOOK] } })
    expect((await readManifest(hubDir)).targets.agent?.entries).toEqual([])
  })

  it('drops the containers it emptied, but keeps the file', async () => {
    writeFileSync(settingsPath, JSON.stringify({ model: 'opus' }))
    await sync(hookEntry())

    await sync([])

    expect(readSettings()).toEqual({ model: 'opus' })
  })

  it('skips a file that is not valid JSON and leaves it as is', async () => {
    writeFileSync(settingsPath, '{ broken')

    const { result } = await sync(hookEntry())

    expect(result.skipped).toEqual([{ path: settingsPath, reason: 'unreadable-json' }])
    expect(readFileSync(settingsPath, 'utf8')).toBe('{ broken')
    expect(existsSync(join(hubDir, BACKUPS_DIR))).toBe(false)
  })
})
