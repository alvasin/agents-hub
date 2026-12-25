import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  type FakeCall,
  installFakeAgent,
  readFakeCalls,
  readFakeState,
  writeFakeState,
} from '../../testing/fake-agents'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { LOCAL_CONFIG_FILE, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { syncHub } from '../sync/sync-hub'
import { hasPluginFailures, type PluginTargetOutcome, syncPlugins } from './sync-plugins'

const CATALOG = [
  { source: 'team/tools', name: 'tools', plugins: ['figma', 'hookify', 'ghost'] },
  { source: 'team/other', name: 'other', plugins: ['lint'] },
]

const tempDir = useTempDir('plugins')
let binDir: string
let hubDir: string
let claudeHome: string
let codexHome: string
let context: HubContext

beforeEach(() => {
  binDir = join(tempDir(), 'bin')
  hubDir = join(tempDir(), 'hub')
  claudeHome = join(tempDir(), 'claude')
  codexHome = join(tempDir(), 'codex')
  for (const dir of [hubDir, claudeHome, codexHome]) {
    mkdirSync(dir)
  }
  installFakeAgent(binDir, 'claude', CATALOG)
  installFakeAgent(binDir, 'codex', CATALOG)
  context = {
    ...createTestContext(hubDir),
    environment: {
      homeDir: tempDir(),
      env: {
        PATH: ['relative', binDir].join(delimiter),
        SystemRoot: process.env.SystemRoot,
        HOME: tempDir(),
        USERPROFILE: tempDir(),
      },
    },
  }

  writeConfig('{ marketplaces: { tools: { github: team/tools } }, install: [figma@tools] }')
  writeTargets(
    `{ agent: claude-code, workspace: personal, home: ${JSON.stringify(claudeHome)} }`,
    `{ agent: codex, workspace: personal, home: ${JSON.stringify(codexHome)} }`,
  )
})

// Every step starts several processes, which is slow on Windows CI runners.
describe('plugins sync', { timeout: 30_000 }, () => {
  it('adds the marketplace and installs the plugin into both agents, then changes nothing', async () => {
    const first = await sync()

    const installed = { marketplaces: { tools: 'team/tools' }, plugins: ['figma@tools'] }
    expect(readFakeState(claudeHome)).toEqual(installed)
    expect(readFakeState(codexHome)).toEqual(installed)
    for (const target of first) {
      expect(target).toMatchObject({
        kind: 'checked',
        marketplaces: [{ name: 'tools', action: 'add', status: 'done' }],
        plugins: [{ id: 'figma@tools', status: 'done' }],
        notInList: [],
      })
    }

    const callCount = readFakeCalls(binDir).length
    const second = await sync()

    for (const target of second) {
      expect(target).toMatchObject({
        marketplaces: [],
        plugins: [{ id: 'figma@tools', status: 'present' }],
      })
    }
    expect(readFakeCalls(binDir).slice(callCount).filter(isChange)).toEqual([])
  })

  it('shows the plan on a dry run and changes nothing', async () => {
    const targets = await sync(true)

    expect(targets[0]).toMatchObject({
      marketplaces: [{ name: 'tools', action: 'add', status: 'planned' }],
      plugins: [{ id: 'figma@tools', status: 'planned' }],
    })
    expect(readFakeCalls(binDir).filter(isChange)).toEqual([])
  })

  it('tells every program its own home, and removes the variable for the default one', async () => {
    mkdirSync(join(tempDir(), '.claude'))
    context.environment.env.CLAUDE_CONFIG_DIR = codexHome
    writeTargets(
      '{ agent: claude-code, workspace: personal, home: ~/.claude }',
      `{ id: codex-work, agent: codex, workspace: personal, home: ${JSON.stringify(codexHome)} }`,
    )

    await sync()

    const calls = readFakeCalls(binDir)
    const claudeCalls = calls.filter((call) => call.agent === 'claude')
    const codexCalls = calls.filter((call) => call.agent === 'codex')
    expect(new Set(claudeCalls.map((call) => call.claudeHome))).toEqual(new Set([undefined]))
    expect(new Set(codexCalls.map((call) => call.codexHome))).toEqual(new Set([codexHome]))
    expect(readFakeState(join(tempDir(), '.claude')).plugins).toEqual(['figma@tools'])
  })

  it('gives a workspace only the plugins it selects', async () => {
    writeConfig(
      '{ marketplaces: { tools: { github: team/tools } }, install: [figma@tools, hookify@tools] }',
      '{ plugins: { exclude: [figma@tools] } }',
    )
    writeTargets(
      `{ agent: claude-code, workspace: personal, home: ${JSON.stringify(claudeHome)} }`,
      `{ agent: codex, workspace: work, home: ${JSON.stringify(codexHome)} }`,
    )

    await sync()

    expect(readFakeState(claudeHome).plugins).toEqual(['figma@tools', 'hookify@tools'])
    expect(readFakeState(codexHome).plugins).toEqual(['hookify@tools'])
  })

  it('gives nothing to a workspace without the plugins field', async () => {
    writeTargets(
      `{ agent: claude-code, workspace: personal, home: ${JSON.stringify(claudeHome)} }`,
      `{ agent: codex, workspace: work, home: ${JSON.stringify(codexHome)} }`,
    )

    const targets = await sync()

    expect(targets[0]).toMatchObject({ plugins: [{ id: 'figma@tools', status: 'done' }] })
    expect(targets[1]).toMatchObject({ kind: 'checked', marketplaces: [], plugins: [] })
    expect(hasPluginFailures(targets)).toBe(false)
  })

  it('refuses a list that no workspace selects from', async () => {
    writeFileSync(
      join(hubDir, SHARED_CONFIG_FILE),
      'version: 1\nplugins: { marketplaces: { tools: { github: team/tools } }, install: [figma@tools] }\nworkspaces: { personal: {} }\n',
    )

    await expect(sync()).rejects.toMatchObject({ code: 'PLUGINS_NOT_SELECTED' })
    expect(readFakeCalls(binDir)).toEqual([])
  })

  it('only reports a plugin that is not in the list, without the ones agents ship', async () => {
    writeFakeState(codexHome, { marketplaces: { other: 'team/other' }, plugins: ['lint@other'] })

    const targets = await sync()

    expect(targets[1]).toMatchObject({ notInList: ['lint@other'] })
    expect(readFakeState(codexHome).plugins).toEqual(['lint@other', 'figma@tools'])
    expect(hasPluginFailures(targets)).toBe(false)
  })

  it('downloads marketplaces again when Codex got only its settings from another computer', async () => {
    const moved = { marketplaces: { tools: 'team/tools' }, plugins: [], isIncomplete: true }
    writeFakeState(codexHome, moved)

    const [, planned] = await sync(true)

    expect(planned).toMatchObject({
      marketplaces: [{ name: 'tools', action: 'restore', status: 'planned' }],
      plugins: [{ id: 'figma@tools', status: 'unknown' }],
    })
    expect(readFakeState(codexHome)).toEqual(moved)

    const [, synced] = await sync()

    expect(synced).toMatchObject({
      marketplaces: [{ name: 'tools', action: 'restore', status: 'done' }],
      plugins: [{ id: 'figma@tools', status: 'done' }],
    })
  })

  it('goes on after a plugin that cannot be installed', async () => {
    writeConfig(
      '{ marketplaces: { tools: { github: team/tools }, gone: { github: team/gone } }, install: [nope@tools, ghost@tools, x@gone, figma@tools] }',
    )

    const targets = await sync()

    expect(hasPluginFailures(targets)).toBe(true)
    expect(targets[1]).toMatchObject({
      marketplaces: [
        { name: 'tools', status: 'done' },
        { name: 'gone', status: 'failed', error: { code: 'AGENT_COMMAND_FAILED' } },
      ],
      plugins: [
        { id: 'nope@tools', status: 'failed', error: { code: 'AGENT_COMMAND_FAILED' } },
        { id: 'ghost@tools', status: 'failed', error: { code: 'PLUGIN_NOT_LISTED' } },
        { id: 'x@gone', status: 'failed', error: { code: 'PLUGIN_MARKETPLACE_FAILED' } },
        { id: 'figma@tools', status: 'done' },
      ],
    })
  })

  it('does not take a marketplace with the same name from another repository', async () => {
    const own = { marketplaces: { tools: 'team/other' }, plugins: ['figma@tools'] }
    writeFakeState(codexHome, own)

    const targets = await sync()

    expect(targets[1]).toMatchObject({
      marketplaces: [{ status: 'failed', error: { code: 'PLUGIN_MARKETPLACE_CONFLICT' } }],
      plugins: [{ id: 'figma@tools', status: 'failed' }],
    })
    expect(readFakeState(codexHome)).toEqual(own)
    expect(targets[0]).toMatchObject({ plugins: [{ status: 'done' }] })
  })

  it('names the marketplace when the config calls it differently', async () => {
    writeConfig('{ marketplaces: { mine: { github: team/tools } }, install: [figma@mine] }')

    const [target] = await sync()

    expect(target).toMatchObject({
      marketplaces: [
        {
          name: 'mine',
          error: {
            code: 'PLUGIN_MARKETPLACE_RENAMED',
            message: expect.stringContaining('calls itself "tools"'),
          },
        },
      ],
    })
  })

  it('reports a missing program and goes on with the other agent', async () => {
    rmSync(join(binDir, process.platform === 'win32' ? 'claude.cmd' : 'claude'))

    const targets = await sync()

    expect(targets[0]).toMatchObject({ kind: 'failed', error: { code: 'AGENT_PROGRAM_NOT_FOUND' } })
    expect(targets[1]).toMatchObject({ kind: 'checked', plugins: [{ status: 'done' }] })
    expect(hasPluginFailures(targets)).toBe(true)
  })

  it('skips an agent without plugin support and one that is not installed', async () => {
    writeTargets(
      '{ agent: gemini-cli, workspace: personal }',
      '{ agent: codex, workspace: personal, home: ~/missing }',
    )

    const targets = await sync()

    expect(targets.map((target) => target.kind)).toEqual(['unsupported', 'home-missing'])
    expect(hasPluginFailures(targets)).toBe(false)
  })

  it('stops before any change when the config names something it does not declare', async () => {
    writeConfig('{ install: [figma@tools] }')
    await expect(sync()).rejects.toMatchObject({ code: 'PLUGIN_MARKETPLACE_UNKNOWN' })

    writeConfig('{ marketplaces: { tools: { github: team/tools } } }', '{ plugins: [figma@tools] }')
    writeTargets('{ agent: codex, workspace: work }')
    await expect(sync()).rejects.toMatchObject({ code: 'PLUGIN_NOT_FOUND' })

    expect(readFakeCalls(binDir)).toEqual([])
  })

  it('says so when the config has no list', async () => {
    writeFileSync(join(hubDir, SHARED_CONFIG_FILE), 'version: 1\nworkspaces: { personal: {} }\n')

    expect(await syncPlugins(context, { dryRun: false })).toEqual({ kind: 'no-list' })
    expect(readFakeCalls(binDir)).toEqual([])
  })

  it('leaves plugins out of the ordinary sync', async () => {
    mkdirSync(join(hubDir, 'skills'))

    await syncHub(context, { dryRun: false, targetIds: [], now: new Date() })

    expect(readFakeCalls(binDir)).toEqual([])
  })
})

async function sync(dryRun = false): Promise<PluginTargetOutcome[]> {
  const result = await syncPlugins(context, { dryRun })
  if (result.kind !== 'finished') {
    throw new Error('the config has no list of plugins')
  }

  return result.targets
}

function isChange(call: FakeCall): boolean {
  return !call.args.includes('list')
}

function writeConfig(plugins: string, work = '{}'): void {
  writeFileSync(
    join(hubDir, SHARED_CONFIG_FILE),
    `version: 1\nplugins: ${plugins}\nworkspaces:\n  personal: { plugins: '*' }\n  work: ${work}\n`,
  )
}

function writeTargets(...targets: string[]): void {
  const lines = targets.map((target) => `  - ${target}`)
  writeFileSync(join(hubDir, LOCAL_CONFIG_FILE), `targets:\n${lines.join('\n')}\n`)
}
