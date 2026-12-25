import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { hashDirectory } from '../../platform/hash'
import { inspectPath } from '../../platform/links/inspect'
import { createFakeAutostart, createTestOs, type FakeAutostart } from '../../testing/fake-autostart'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { LOCAL_CONFIG_FILE, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { installSyncHooks } from '../init/git-hooks'
import {
  getMachineSettingsFile,
  loadMachineSettings,
  saveMachineSettings,
} from '../machine-settings'
import { MANIFEST_FILE, readManifest, writeManifest } from '../state/manifest'
import { SYNC_LOCK_FILE } from '../state/sync-lock'
import { syncHub } from '../sync/sync-hub'
import { ejectAgents } from './eject-agents'

const temp = useTempDir('eject')
const writeOptions = { dryRun: false, targetIds: [], now: new Date('2026-12-15T10:00:00Z') }
let context: HubContext
let home: string
let hub: string
let config: string
let local: string
let source: string
let skill: string
let autostart: FakeAutostart

beforeEach(() => {
  hub = join(temp(), 'hub')
  home = join(temp(), 'claude')
  config = join(hub, SHARED_CONFIG_FILE)
  local = join(hub, LOCAL_CONFIG_FILE)
  source = join(hub, 'instructions', 'base rules.md')
  skill = join(hub, 'skills', 'review')
  autostart = createFakeAutostart()
  const configHome = join(temp(), 'config')
  context = {
    ...createTestContext(hub),
    environment: { homeDir: temp(), env: { APPDATA: configHome, XDG_CONFIG_HOME: configHome } },
    os: createTestOs(autostart),
  }

  mkdirSync(dirname(source), { recursive: true })
  mkdirSync(skill, { recursive: true })
  mkdirSync(home)
  writeFileSync(source, '# original\n')
  writeFileSync(join(skill, 'SKILL.md'), '# review')
  writeFileSync(
    config,
    'version: 1\nworkspaces:\n  personal:\n    instructions: [instructions/base rules.md]\n',
  )
  writeFileSync(
    local,
    `targets:\n  - { agent: claude-code, workspace: personal, home: ${JSON.stringify(home)} }\n`,
  )
})

describe('ejectAgents', () => {
  it('materializes current and previous entries, removes only hub hooks and forgets the target', async () => {
    const instructions = join(home, 'CLAUDE.md')
    const linkedSkill = join(home, 'skills', 'review')
    const settings = join(home, 'settings.json')
    const oldHome = join(temp(), 'old')
    const oldLink = join(oldHome, 'review')
    const existingCopy = join(oldHome, 'copy')
    const adopted = join(oldHome, 'original.md')
    const missing = join(oldHome, 'missing.md')
    const gitHooks = join(hub, '.git', 'hooks')
    const hubHook = join(gitHooks, 'post-merge')
    const userHook = join(gitHooks, 'post-checkout')
    const userSettings = {
      hooks: { SessionStart: [{ matcher: 'resume', hooks: [] }] },
      theme: 'dark',
    }

    mkdirSync(gitHooks, { recursive: true })
    await installSyncHooks(hub)
    writeFileSync(userHook, '#!/bin/sh\necho user')
    writeFileSync(settings, JSON.stringify(userSettings))
    await syncHub(context, writeOptions)
    expect((await inspectPath(linkedSkill)).kind).toBe('link')

    mkdirSync(existingCopy, { recursive: true })
    writeFileSync(join(existingCopy, 'SKILL.md'), '# copied earlier')
    writeFileSync(adopted, '# user original')
    symlinkSync(skill, oldLink, context.os.linkType)
    const manifest = await readManifest(hub)
    const current = manifest.targets['claude-code']
    expect(current).toBeDefined()
    if (current === undefined) {
      throw new Error('Expected a synced target')
    }
    current.previous = [
      {
        home: oldHome,
        entries: [
          { kind: 'link', path: oldLink, target: skill },
          {
            kind: 'copy',
            path: existingCopy,
            target: skill,
            hash: await hashDirectory(existingCopy),
          },
          { kind: 'adopted', path: adopted },
          { kind: 'file', path: missing, hash: 'unused' },
        ],
      },
    ]
    await writeManifest(hub, manifest)
    writeFileSync(source, '# live hub text\n')

    const before = [instructions, settings, local, join(hub, MANIFEST_FILE), hubHook].map((path) =>
      readFileSync(path, 'utf8'),
    )
    const preview = await ejectAgents(context, { ...writeOptions, dryRun: true })
    expect(
      [instructions, settings, local, join(hub, MANIFEST_FILE), hubHook].map((path) =>
        readFileSync(path, 'utf8'),
      ),
    ).toEqual(before)
    expect((await inspectPath(oldLink)).kind).toBe('link')

    const result = await ejectAgents(context, writeOptions)

    expect(result).toEqual(preview)
    expect(result.items.map(({ change }) => change)).toEqual(
      expect.arrayContaining([
        'copy-link',
        'rewrite-file',
        'remove-json-item',
        'keep-copy',
        'forget-adopted',
        'forget-missing',
      ]),
    )
    for (const folder of [linkedSkill, oldLink]) {
      expect((await inspectPath(folder)).kind).toBe('directory')
      expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe('# review')
    }
    expect(readFileSync(instructions, 'utf8')).toBe('# live hub text\n')
    expect(readFileSync(source, 'utf8')).toBe('# live hub text\n')
    expect(readFileSync(join(skill, 'SKILL.md'), 'utf8')).toBe('# review')
    expect(readFileSync(join(existingCopy, 'SKILL.md'), 'utf8')).toBe('# copied earlier')
    expect(readFileSync(adopted, 'utf8')).toBe('# user original')
    expect(existsSync(missing)).toBe(false)
    expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual(userSettings)
    expect(await readManifest(hub)).toEqual({ version: 1, targets: {} })
    expect(readFileSync(local, 'utf8')).toBe('targets: []\n')
    expect(existsSync(hubHook)).toBe(false)
    expect(readFileSync(userHook, 'utf8')).toBe('#!/bin/sh\necho user')
  })

  it('keeps modified entries in place while an unselected target keeps the hooks', async () => {
    writeFileSync(
      config,
      `${readFileSync(config, 'utf8')}targets:\n  - { agent: codex, workspace: personal }\n`,
    )
    const instructions = join(home, 'CLAUDE.md')
    const linkedSkill = join(home, 'skills', 'review')
    const userSkill = join(temp(), 'user-skill')
    const gitHooks = join(hub, '.git', 'hooks')
    mkdirSync(gitHooks, { recursive: true })
    await installSyncHooks(hub)
    await syncHub(context, { ...writeOptions, targetIds: ['claude-code'] })
    writeFileSync(instructions, '# edited by user')
    mkdirSync(userSkill)
    unlinkSync(linkedSkill)
    symlinkSync(userSkill, linkedSkill, context.os.linkType)

    const result = await ejectAgents(context, { ...writeOptions, targetIds: ['claude-code'] })

    expect(result.items).toContainEqual({
      targetId: 'claude-code',
      path: instructions,
      change: 'user-modified',
    })
    expect(readFileSync(instructions, 'utf8')).toBe('# edited by user')
    expect(result.items).toContainEqual({
      targetId: 'claude-code',
      path: linkedSkill,
      change: 'user-modified',
    })
    expect(await inspectPath(linkedSkill)).toMatchObject({ kind: 'link', target: userSkill })
    expect((await readManifest(hub)).targets).toEqual({})
    expect(existsSync(join(gitHooks, 'post-merge'))).toBe(true)
  })

  it('turns autosync off with the last agent, and a preview only says so', async () => {
    await turnAutosyncOnWithCodex()

    const one = await ejectAgents(context, { ...writeOptions, targetIds: ['codex'] })
    expect(one.autosync).toEqual({ isTurnedOff: false, failures: [] })
    expect(await loadMachineSettings(context)).toMatchObject({ isAutosyncOn: true })
    expect(autostart.command).toBeDefined()

    const preview = await ejectAgents(context, { ...writeOptions, dryRun: true })
    expect(preview.autosync).toEqual({ isTurnedOff: true, failures: [] })
    expect(await loadMachineSettings(context)).toMatchObject({ isAutosyncOn: true })
    expect(autostart.command).toBeDefined()

    const last = await ejectAgents(context, writeOptions)
    expect(last).toEqual(preview)
    expect(await loadMachineSettings(context)).toMatchObject({ isAutosyncOn: false })
    expect(autostart.command).toBeUndefined()
  })

  it('turns autosync off before it replaces a link', async () => {
    await turnAutosyncOnWithCodex()
    await syncHub(context, { ...writeOptions, targetIds: ['claude-code'] })
    const linkedSkill = join(home, 'skills', 'review')
    let kindAtRemoval = ''
    const remove = autostart.remove
    autostart.remove = async () => {
      kindAtRemoval = (await inspectPath(linkedSkill)).kind
      await remove()
    }

    await ejectAgents(context, writeOptions)

    expect(kindAtRemoval).toBe('link')
    expect((await inspectPath(linkedSkill)).kind).toBe('directory')
  })

  it('disconnects the last agent although autostart cannot be removed', async () => {
    await turnAutosyncOnWithCodex()
    autostart.error = new Error('access denied')

    const result = await ejectAgents(context, writeOptions)

    expect(result.autosync).toEqual({
      isTurnedOff: true,
      failures: [{ step: 'autostart', message: 'access denied' }],
    })
    expect(await loadMachineSettings(context)).toMatchObject({ isAutosyncOn: false })
    expect(readFileSync(local, 'utf8')).toBe('targets: []\n')
  })

  it('makes no choice about autosync for a user who never made one', async () => {
    const result = await ejectAgents(context, writeOptions)

    expect(result.autosync).toEqual({ isTurnedOff: false, failures: [] })
    expect(existsSync(getMachineSettingsFile(context))).toBe(false)
  })

  it('previews without the sync lock, but a real run waits for it', async () => {
    const lock = join(hub, SYNC_LOCK_FILE)

    await ejectAgents(context, { ...writeOptions, dryRun: true })
    expect(existsSync(dirname(lock))).toBe(false)

    mkdirSync(dirname(lock))
    writeFileSync(lock, String(process.pid))
    await expect(ejectAgents(context, writeOptions)).rejects.toMatchObject({ code: 'LOCK_BUSY' })
    expect(readFileSync(lock, 'utf8')).toBe(String(process.pid))
  }, 15_000)

  it('leaves an agent connected when its manifest has a path outside the recorded home', async () => {
    await writeManifest(hub, {
      version: 1,
      targets: {
        'claude-code': { home, entries: [{ kind: 'file', path: source, hash: 'unused' }] },
      },
    })

    const plan = await ejectAgents(context, writeOptions)

    expect(plan).toMatchObject({
      targetIds: [],
      failures: [{ targetId: 'claude-code', error: { code: 'SYNC_PATH_OUTSIDE_HOME' } }],
    })
    expect(readFileSync(source, 'utf8')).toBe('# original\n')
    expect(readFileSync(local, 'utf8')).toContain('claude-code')
  })
})

describe('when one of several agents cannot be disconnected', () => {
  beforeEach(async () => {
    await turnAutosyncOnWithCodex()
    mkdirSync(join(temp(), '.codex'))
    await installSyncHooks(hub)
    await syncHub(context, writeOptions)

    // A damaged manifest: this path is outside the home of Claude Code.
    const manifest = await readManifest(hub)
    const target = manifest.targets['claude-code']
    if (target === undefined) {
      throw new Error('claude-code was not synced')
    }
    const outside = { kind: 'file' as const, path: join(temp(), 'outside.md'), hash: 'unused' }
    const broken = { ...target, entries: [...target.entries, outside] }
    await writeManifest(hub, {
      ...manifest,
      targets: { ...manifest.targets, 'claude-code': broken },
    })
  })

  it('disconnects the others and keeps what the failed one still needs', async () => {
    const plan = await ejectAgents(context, writeOptions)

    expect(plan).toMatchObject({
      targetIds: ['codex'],
      failures: [{ targetId: 'claude-code', error: { code: 'SYNC_PATH_OUTSIDE_HOME' } }],
      hooks: [],
      autosync: { isTurnedOff: false },
    })
    const codexSkill = join(temp(), '.codex', 'skills', 'review')
    expect((await inspectPath(codexSkill)).kind).toBe('directory')
    expect((await inspectPath(join(home, 'skills', 'review'))).kind).toBe('link')
    expect(Object.keys((await readManifest(hub)).targets)).toEqual(['claude-code'])
    expect(readFileSync(local, 'utf8')).toContain('claude-code')
    expect(readFileSync(config, 'utf8')).not.toContain('codex')
    expect(existsSync(join(hub, '.git', 'hooks', 'post-merge'))).toBe(true)
    expect((await loadMachineSettings(context)).isAutosyncOn).toBe(true)
  })

  it('says so in a preview and changes nothing', async () => {
    const plan = await ejectAgents(context, { ...writeOptions, dryRun: true })

    expect(plan.targetIds).toEqual(['codex'])
    expect(plan.failures.map((failure) => failure.targetId)).toEqual(['claude-code'])
    expect(readFileSync(config, 'utf8')).toContain('codex')
  })
})

async function turnAutosyncOnWithCodex(): Promise<void> {
  writeFileSync(
    config,
    `${readFileSync(config, 'utf8')}targets:\n  - { agent: codex, workspace: personal }\n`,
  )
  await saveMachineSettings({ isDebug: false, isAutosyncOn: true }, context)
  await autostart.install({ program: 'node', args: ['watch'] })
}
