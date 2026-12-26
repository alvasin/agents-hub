import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { LOCAL_CONFIG_FILE, SHARED_CONFIG_FILE } from '../../core/config/load-config'
import { MANIFEST_FILE } from '../../core/state/manifest'
import { GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTwoAgentHub, type TwoAgentHub, writeHubConfig } from '../../testing/two-agent-hub'
import { createTheme } from '../output/theme'
import { createProgram } from '../program'
import type { CliIo } from '../runtime/cli-io'
import { prompts } from '../runtime/prompts'

const tempDir = useTempDir('failed-sync')
let hub: TwoAgentHub

beforeEach(() => {
  hub = createTwoAgentHub(tempDir())
})

it('shows both the change and the failed sync', async () => {
  breakManifest()

  const { exitCode, stdout, stderr } = await run('skills', 'disable', 'seo')

  expect(exitCode).toBe(1)
  expect(stdout).toContain('disabled seo')
  expect(stderr).toContain('The hub is changed, but the agents are not synced')
  expect(readFileSync(join(hub.hubDir, SHARED_CONFIG_FILE), 'utf8')).toContain('seo')
})

it('puts the error next to the change in JSON', async () => {
  breakManifest()

  const { exitCode, stdout } = await run('--json', 'skills', 'disable', 'seo')

  expect(exitCode).toBe(1)
  expect(JSON.parse(stdout)).toEqual({
    changed: ['seo'],
    outcomes: [],
    unavailableSources: [],
    error: {
      code: 'SYNC_MANIFEST_INVALID',
      message: expect.stringContaining(MANIFEST_FILE),
      details: expect.any(Object),
    },
  })
})

it('names the agent that was not synced, and syncs the other one', async () => {
  breakClaudeWorkspace()

  const status = await run('status')
  const sync = await run('sync')
  const quiet = await run('sync', '--quiet')

  expect(status.exitCode).toBe(1)
  expect(status.stdout).toContain('claude-code: not synced: ')
  expect(sync.exitCode).toBe(1)
  expect(sync.stdout).toContain('claude-code: not synced: ')
  expect(sync.stdout).toContain('codex: 1 created')
  expect(quiet).toMatchObject({ exitCode: 1, stdout: '' })
  expect(quiet.stderr).toContain('target "claude-code" was not synced')
})

it(
  'names the source that cannot be downloaded, and syncs the agents',
  async () => {
    const missing = JSON.stringify(join(tempDir(), 'nowhere'))
    writeHubConfig(hub.hubDir, 'personal: {}', `sources: { remote: [{ git: ${missing} }] }`)

    const sync = await run('sync')
    const json = await run('--json', 'sync')
    const status = await run('status')

    expect(sync.exitCode).toBe(1)
    expect(sync.stdout).toContain('error: Cannot download source')
    expect(sync.stdout).toContain('Links to its skills are left as they are.')
    expect(sync.stdout).toContain('codex: 1 created')
    expect(json.exitCode).toBe(1)
    expect(JSON.parse(json.stdout).unavailableSources).toMatchObject([
      { hasCopy: false, error: { code: 'SOURCE_UNAVAILABLE' } },
    ])
    expect(status.exitCode).toBe(1)
    expect(status.stdout).toContain('is not downloaded yet')
  },
  GIT_TEST_TIMEOUT,
)

it('names the agent that stays connected, and disconnects the other one', async () => {
  await run('sync')
  pointManifestOutsideClaudeHome()

  const preview = await run('eject', '--dry-run')
  const eject = await run('eject')

  expect(preview.exitCode).toBe(1)
  expect(preview.stderr).toContain('claude-code stays connected: ')
  expect(eject.exitCode).toBe(1)
  expect(eject.stderr).toContain('claude-code stays connected: ')
  const localConfig = readFileSync(join(hub.hubDir, LOCAL_CONFIG_FILE), 'utf8')
  expect(localConfig).toContain('claude-code')
  expect(localConfig).not.toContain('codex')
})

async function run(...args: string[]) {
  const stdout: string[] = []
  const stderr: string[] = []
  let exitCode = 0
  const io: CliIo = {
    cwd: hub.hubDir,
    homeDir: tempDir(),
    env: {},
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    now: () => new Date('2026-12-25T10:00:00Z'),
    prompts,
    isInteractive: false,
    theme: createTheme(false),
  }

  await createProgram(io, (code) => {
    exitCode = code
  }).parseAsync(['node', 'agents-hub', '--hub', hub.hubDir, ...args])

  return { exitCode, stdout: stdout.join('\n'), stderr: stderr.join('\n') }
}

function breakManifest(): void {
  mkdirSync(join(hub.hubDir, '.hub'), { recursive: true })
  writeFileSync(join(hub.hubDir, MANIFEST_FILE), 'not json')
}

function pointManifestOutsideClaudeHome(): void {
  const path = join(hub.hubDir, MANIFEST_FILE)
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  const outside = { kind: 'file', path: join(tempDir(), 'outside.md'), hash: 'unused' }
  manifest.targets['claude-code'].entries.push(outside)
  writeFileSync(path, JSON.stringify(manifest))
}

// Claude Code moves to a workspace whose instruction file does not exist.
function breakClaudeWorkspace(): void {
  writeHubConfig(hub.hubDir, 'personal: {}\n  broken: { instructions: [missing.md] }')
  const path = join(hub.hubDir, LOCAL_CONFIG_FILE)
  const text = readFileSync(path, 'utf8')
  writeFileSync(path, text.replace('workspace: personal', 'workspace: broken'))
}
