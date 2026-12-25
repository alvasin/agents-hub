import { mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { installFakeAgent, readFakeCalls, readFakeState } from '../src/testing/fake-agents'
import { useTempDir } from '../src/testing/temp-dir'
import { type CliResult, runBuiltCli } from './built-cli'

const CATALOG = [{ source: 'team/tools', name: 'tools', plugins: ['figma'] }]

const homeDir = useTempDir('e2e-plugins')
let hubDir: string
let binDir: string

beforeEach(() => {
  hubDir = join(homeDir(), 'hub')
  binDir = join(homeDir(), 'bin')
  mkdirSync(join(homeDir(), '.claude'))
  mkdirSync(join(homeDir(), '.codex'))
  installFakeAgent(binDir, 'claude', CATALOG)
  installFakeAgent(binDir, 'codex', CATALOG)
  run('init', hubDir, '--no-interactive')
})

it('installs the plugins of the list into both agents once', () => {
  expect(run('plugins', 'sync').stdout).toContain('no list of plugins')
  writeConfig('figma@tools')

  const plan = run('plugins', 'sync', '--dry-run')
  expect(plan.exitCode).toBe(0)
  expect(plan.stdout).toContain('add marketplace tools')
  expect(plan.stdout).toContain('install figma@tools')

  run('sync')
  expect(readFakeCalls(binDir).filter((call) => !call.args.includes('list'))).toEqual([])

  const synced = run('plugins', 'sync')
  expect(synced.exitCode).toBe(0)
  expect(synced.stdout).toContain('installed figma@tools')
  for (const home of ['.claude', '.codex']) {
    expect(readFakeState(join(homeDir(), home)).plugins).toEqual(['figma@tools'])
  }

  const repeated = JSON.parse(run('plugins', 'sync', '--json').stdout)
  expect(repeated.targets).toMatchObject([
    { targetId: 'claude-code', plugins: [{ id: 'figma@tools', status: 'present' }] },
    { targetId: 'codex', plugins: [{ id: 'figma@tools', status: 'present' }] },
  ])
})

it('ends with code 1 when a plugin was not installed', () => {
  writeConfig('nope@tools, figma@tools')

  const result = run('plugins', 'sync')

  expect(result.exitCode).toBe(1)
  expect(result.stdout).toContain('failed nope@tools')
  expect(result.stdout).toContain('installed figma@tools')
})

function run(...args: string[]): CliResult {
  const PATH = [binDir, process.env.PATH].join(delimiter)

  return runBuiltCli(homeDir(), args, { PATH })
}

function writeConfig(install: string): void {
  writeFileSync(
    join(hubDir, 'agents-hub.yaml'),
    `version: 1
plugins:
  marketplaces: { tools: { github: team/tools } }
  install: [${install}]
workspaces:
  personal: { plugins: '*' }
targets:
  - { agent: claude-code, workspace: personal }
  - { agent: codex, workspace: personal }
`,
  )
}
