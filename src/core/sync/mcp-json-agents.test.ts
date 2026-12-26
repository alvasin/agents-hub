import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext, createTestLogger } from '../../testing/test-context'
import { writeHubConfig } from '../../testing/two-agent-hub'
import { LOCAL_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { syncHub } from './sync-hub'

const tempDir = useTempDir('mcp-json-agents')
let hubDir: string
let context: HubContext
let geminiConfig: string
let opencodeConfig: string

beforeEach(() => {
  hubDir = join(tempDir(), 'hub')
  mkdirSync(join(hubDir, 'skills'), { recursive: true })
  for (const agent of ['gemini', 'opencode']) {
    mkdirSync(join(tempDir(), agent))
  }
  writeHubConfig(hubDir, 'personal: {}')
  context = createTestContext(hubDir, createTestLogger())
  geminiConfig = join(tempDir(), 'gemini', 'settings.json')
  opencodeConfig = join(tempDir(), 'opencode', 'opencode.json')
  describeServers('github: { command: npx, args: [server] }')
})

function describeServers(server: string): void {
  const target = (agent: string, home: string) =>
    `  - { agent: ${agent}, workspace: personal, home: ${JSON.stringify(join(tempDir(), home))} }\n`
  const targets = `targets:\n${target('gemini-cli', 'gemini')}${target('opencode', 'opencode')}`
  writeFileSync(join(hubDir, LOCAL_CONFIG_FILE), `${targets}mcp:\n  ${server}\n`)
}

async function sync() {
  const { targets: outcomes } = await syncHub(context, {
    dryRun: false,
    targetIds: [],
    now: new Date(),
  })

  return outcomes.flatMap((outcome) => (outcome.kind === 'applied' ? [outcome.result] : []))
}

function readJson(path: string) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

describe('MCP servers in JSON configs', () => {
  it('adds, updates and removes a server next to the settings of the user', async () => {
    writeFileSync(geminiConfig, '{ "ui": { "theme": "dark" } }')
    await sync()

    expect(readJson(geminiConfig)).toEqual({
      ui: { theme: 'dark' },
      mcpServers: { github: { command: 'npx', args: ['server'], env: {} } },
    })
    expect(readJson(opencodeConfig)).toEqual({
      mcp: { github: { type: 'local', command: ['npx', 'server'], environment: {} } },
    })
    expect((await sync()).flatMap((result) => result.done)).toEqual([])

    describeServers('github: { command: node }')
    await sync()
    expect(readJson(opencodeConfig).mcp.github.command).toEqual(['node'])

    describeServers('second: { command: two }')
    await sync()
    expect(Object.keys(readJson(geminiConfig).mcpServers)).toEqual(['second'])
    expect(Object.keys(readJson(opencodeConfig).mcp)).toEqual(['second'])
  })

  it.each([
    ['the new form of version 2', 'opencode.json', { mcp: { servers: { github: {} } } }],
    ['the commented config', 'opencode.jsonc', { mcp: { github: {} } }],
    ['both', 'opencode.jsonc', { mcp: { servers: { github: {} } } }],
    [
      'the commented config, with the same content',
      'opencode.jsonc',
      { mcp: { github: { type: 'local', command: ['npx', 'server'], environment: {} } } },
    ],
  ])('does not add a server that OpenCode already has in %s', async (_case, file, config) => {
    const path = join(tempDir(), 'opencode', file)
    writeFileSync(path, JSON.stringify(config))

    const results = await sync()

    expect(results.flatMap((result) => result.skipped)).toEqual([
      { path: opencodeConfig, server: 'github', reason: 'foreign-server' },
    ])
    expect(readJson(path)).toEqual(config)
  })

  it('does not touch a config whose servers it cannot read', async () => {
    writeFileSync(geminiConfig, '{ "mcpServers": [] }')
    writeFileSync(join(tempDir(), 'opencode', 'opencode.jsonc'), '{ broken')

    const results = await sync()

    expect(results.flatMap((result) => result.skipped.map((skip) => skip.reason))).toEqual([
      'unreadable-config',
      'unreadable-config',
    ])
  })
})
