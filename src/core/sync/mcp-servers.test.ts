import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { ProcessError } from '../../platform/run-process'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext, createTestLogger } from '../../testing/test-context'
import { createTwoAgentHub, type TwoAgentHub } from '../../testing/two-agent-hub'
import { LOCAL_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { ejectAgents } from '../eject/eject-agents'
import type { RunProgram } from '../mcp/server-store'
import { MANIFEST_FILE, readManifest, writeManifest } from '../state/manifest'
import { syncHub } from './sync-hub'

const GITHUB = 'github: { command: npx, args: [server], env: { LEVEL: info } }'
const GITHUB_CHANGED = 'github: { command: node, args: [server] }'

const tempDir = useTempDir('mcp-servers')
const testLogger = createTestLogger()
let hub: TwoAgentHub
let context: HubContext
let targets: string
let claudeConfig: string
let codexConfig: string
let claudeCalls: string[]

beforeEach(() => {
  hub = createTwoAgentHub(tempDir())
  context = createTestContext(hub.hubDir, testLogger)
  targets = readFileSync(join(hub.hubDir, LOCAL_CONFIG_FILE), 'utf8')
  claudeConfig = join(hub.claudeHome, '.claude.json')
  codexConfig = join(hub.codexHome, 'config.toml')
  claudeCalls = []
})

function describeServers(...servers: string[]): void {
  const lines = servers.map((server) => `  ${server}\n`).join('')
  writeFileSync(join(hub.hubDir, LOCAL_CONFIG_FILE), `${targets}mcp:\n${lines}`)
}

function readJson(path: string) {
  if (!existsSync(path)) {
    return {}
  }

  return JSON.parse(readFileSync(path, 'utf8'))
}

// Acts like "claude mcp": refuses to add a name twice and to remove a missing one.
const fakeClaude: RunProgram = async (program, args, _cwd, env) => {
  const [, action = '', , , name = '', json = ''] = args
  claudeCalls.push(`${action} ${name}`)
  expect(program).toBe('claude')

  const path = join(env?.CLAUDE_CONFIG_DIR ?? tempDir(), '.claude.json')
  const config = readJson(path)
  const servers = config.mcpServers ?? {}
  const isAdding = action === 'add-json'
  if (isAdding === Object.hasOwn(servers, name)) {
    throw new ProcessError({ isNotFound: false, message: `cannot ${action} ${name}` })
  }

  if (isAdding) {
    servers[name] = JSON.parse(json)
  } else {
    delete servers[name]
  }
  writeFileSync(path, JSON.stringify({ ...config, mcpServers: servers }))

  return ''
}

async function sync(runProgram: RunProgram = fakeClaude) {
  const { targets: outcomes } = await syncHub(context, {
    dryRun: false,
    targetIds: [],
    now: new Date('2026-12-25T10:00:00Z'),
    runProgram,
  })

  return outcomes.flatMap((outcome) => (outcome.kind === 'applied' ? [outcome] : []))
}

describe('MCP servers', () => {
  it('gives a server to every agent once, then changes nothing', async () => {
    writeFileSync(claudeConfig, '{ "userID": "me" }')
    writeFileSync(codexConfig, 'model = "gpt"\n')
    describeServers(GITHUB)

    await sync()

    expect(readJson(claudeConfig)).toEqual({
      userID: 'me',
      mcpServers: {
        github: { type: 'stdio', command: 'npx', args: ['server'], env: { LEVEL: 'info' } },
      },
    })
    expect(readFileSync(codexConfig, 'utf8')).toBe(
      'model = "gpt"\n\n[mcp_servers.github]\ncommand = "npx"\nargs = [ "server" ]\n\n[mcp_servers.github.env]\nLEVEL = "info"\n',
    )

    claudeCalls = []
    const second = await sync()

    expect(claudeCalls).toEqual([])
    expect(second.flatMap((outcome) => outcome.result.done)).toEqual([])
  })

  it('does not start the agent command when no servers are described', async () => {
    await sync()

    expect(claudeCalls).toEqual([])
    expect(existsSync(codexConfig)).toBe(false)
  })

  it('updates and removes a server without losing the others', async () => {
    const second = 'second: { command: two }'
    describeServers(GITHUB, second)
    await sync()

    describeServers(GITHUB_CHANGED, second)
    await sync()

    expect(readJson(claudeConfig).mcpServers.github.command).toBe('node')
    expect(readFileSync(codexConfig, 'utf8')).toContain('command = "node"')

    describeServers(second)
    await sync()

    expect(Object.keys(readJson(claudeConfig).mcpServers)).toEqual(['second'])
    expect(readFileSync(codexConfig, 'utf8')).not.toContain('github')
    const manifest = await readManifest(hub.hubDir)
    const recorded = Object.values(manifest.targets).flatMap((target) =>
      target.entries.flatMap((entry) => (entry.kind === 'mcp-server' ? [entry.name] : [])),
    )
    expect(recorded).toEqual(['second', 'second'])
  })

  it("leaves the user's own server with the same name", async () => {
    const own = '[mcp_servers.github]\ncommand = "mine"\n'
    writeFileSync(codexConfig, own)
    describeServers(GITHUB)

    const outcomes = await sync()

    expect(readFileSync(codexConfig, 'utf8')).toBe(own)
    expect(outcomes.flatMap((outcome) => outcome.result.skipped)).toEqual([
      { path: codexConfig, server: 'github', reason: 'foreign-server' },
    ])

    describeServers('second: { command: two }')
    await sync()

    expect(readFileSync(codexConfig, 'utf8')).toContain(own)
  })

  it('leaves a server the agent had before the hub, even after updating it', async () => {
    writeFileSync(codexConfig, '[mcp_servers.github]\ncommand = "node"\nargs = ["server"]\n')
    describeServers(GITHUB_CHANGED)
    await sync()

    describeServers(GITHUB)
    await sync()
    expect(readFileSync(codexConfig, 'utf8')).toContain('command = "npx"')

    describeServers('second: { command: two }')
    await sync()

    expect(readFileSync(codexConfig, 'utf8')).toContain('[mcp_servers.github]')
    expect(Object.keys(readJson(claudeConfig).mcpServers)).toEqual(['second'])
    const { targets: recorded } = await readManifest(hub.hubDir)
    expect(JSON.stringify(recorded)).not.toContain('github')
  })

  it('leaves a server the user changed, both on update and on removal', async () => {
    describeServers(GITHUB)
    await sync()
    const changed = readFileSync(codexConfig, 'utf8').replace('"npx"', '"mine"')
    writeFileSync(codexConfig, changed)

    describeServers(GITHUB_CHANGED)
    await sync()
    describeServers('second: { command: two }')
    const outcomes = await sync()

    expect(readFileSync(codexConfig, 'utf8')).toContain('command = "mine"')
    expect(outcomes.flatMap((outcome) => outcome.result.skipped)).toEqual([
      { path: codexConfig, server: 'github', reason: 'user-modified' },
    ])
  })

  it('does not touch a config it cannot read', async () => {
    writeFileSync(codexConfig, 'model = \n')
    writeFileSync(claudeConfig, '{ broken')
    describeServers(GITHUB)

    const outcomes = await sync()

    expect(readFileSync(codexConfig, 'utf8')).toBe('model = \n')
    expect(claudeCalls).toEqual([])
    expect(
      outcomes.flatMap((outcome) => outcome.result.skipped.map((skip) => skip.reason)),
    ).toEqual(['unreadable-config', 'unreadable-config'])
  })

  it('tells why an agent does not get a server', async () => {
    describeServers('events: { url: "https://x.test", type: sse }')

    const [claude, codex] = await sync()

    expect(claude?.notices).toEqual([])
    expect(codex?.notices).toContainEqual({
      code: 'MCP_SERVER_UNSUPPORTED',
      message: 'MCP server "events" is not added: Codex does not support sse servers',
    })
  })

  it('reports a failed command and keeps the token out of messages, plan and manifest', async () => {
    describeServers('github: { command: npx, env: { TOKEN: s3cret } }')

    const failed = await sync(async (program, args) => {
      throw new ProcessError({
        isNotFound: false,
        message: `Command failed: ${program} ${args.join(' ')}`,
      })
    })
    const [claude] = failed

    expect(claude?.result.failures).toMatchObject([{ server: 'github' }])
    expect(JSON.stringify(failed)).not.toContain('s3cret')
    expect(JSON.stringify(testLogger.records)).not.toContain('s3cret')
    expect(readFileSync(join(hub.hubDir, MANIFEST_FILE), 'utf8')).not.toContain('s3cret')
  })

  it('says what is missing when the agent command is not installed', async () => {
    describeServers(GITHUB)

    const [claude] = await sync(async () => {
      throw new ProcessError({ isNotFound: true, message: 'spawn claude ENOENT' })
    })

    expect(claude?.result.failures[0]?.error).toContain('"claude" is not found in PATH')
  })

  it('reports a server the agent saved in another form', async () => {
    describeServers(GITHUB)

    const [claude] = await sync(async () => '')

    expect(claude?.result.failures[0]?.error).toContain('did not save the server as described')
  })

  it('only forgets a server recorded in a file the agent no longer uses', async () => {
    describeServers(GITHUB)
    await sync()
    const manifest = await readManifest(hub.hubDir)
    for (const entry of manifest.targets.codex?.entries ?? []) {
      if (entry.kind === 'mcp-server') {
        entry.path = join(hub.codexHome, 'old.toml')
      }
    }
    await writeManifest(hub.hubDir, manifest)
    const before = readFileSync(codexConfig, 'utf8')

    writeFileSync(join(hub.hubDir, LOCAL_CONFIG_FILE), targets)
    await sync()

    expect(readFileSync(codexConfig, 'utf8')).toBe(before)
    expect(JSON.stringify(await readManifest(hub.hubDir))).not.toContain('old.toml')
  })

  // Windows has no such permissions.
  it.skipIf(process.platform === 'win32')('keeps a private config private', async () => {
    writeFileSync(codexConfig, 'model = "gpt"\n')
    chmodSync(codexConfig, 0o600)
    describeServers(GITHUB)

    await sync()

    expect(statSync(codexConfig).mode & 0o777).toBe(0o600)
  })

  it('works with the default home, where the file lies next to it', async () => {
    mkdirSync(join(tempDir(), '.claude'))
    context = { ...context, environment: { homeDir: tempDir(), env: {} } }
    targets = 'targets: [{ agent: claude-code, workspace: personal }]\n'
    describeServers(GITHUB)

    await sync()
    const plan = await ejectAgents(context, { dryRun: false, targetIds: [] })

    expect(readJson(join(tempDir(), '.claude.json')).mcpServers).toHaveProperty('github')
    expect(plan.items.map((item) => item.change)).toContain('keep-mcp-server')
  })

  it('stays with the agents after eject', async () => {
    describeServers(GITHUB)
    await sync()

    const plan = await ejectAgents(context, { dryRun: false, targetIds: [] })

    expect(plan.items.filter((item) => item.change === 'keep-mcp-server')).toHaveLength(2)
    expect(readJson(claudeConfig).mcpServers.github.command).toBe('npx')
    expect(readFileSync(codexConfig, 'utf8')).toContain('[mcp_servers.github]')
    expect((await readManifest(hub.hubDir)).targets).toEqual({})
  })
})
