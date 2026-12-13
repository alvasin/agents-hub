import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLogger, createMemorySink } from '../../platform/log/logger'
import { HubError } from '../errors'
import { LOCAL_CONFIG_FILE, loadHubConfig, SHARED_CONFIG_FILE } from './load-config'

let hubDir: string
const memory = createMemorySink()
const logger = createLogger({ scope: 'test', sinks: [memory.sink] })

const sharedConfig = `
version: 1
workspaces:
  personal:
    instructions: [instructions/AGENTS.md]
  work:
    instructions: [instructions/AGENTS.md, instructions/work.md]
    skills: { exclude: [humanizer-ru] }
targets:
  - agent: claude-code
    workspace: personal
  - agent: codex
    workspace: personal
`

function writeHubFile(name: string, content: string): void {
  writeFileSync(join(hubDir, name), content)
}

async function expectHubError(code: string): Promise<HubError> {
  const error = await loadHubConfig(hubDir, logger).catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(HubError)
  expect((error as HubError).code).toBe(code)

  return error as HubError
}

beforeEach(() => {
  hubDir = mkdtempSync(join(tmpdir(), 'agents-hub-config-'))
  memory.records.length = 0
})

afterEach(() => {
  rmSync(hubDir, { recursive: true, force: true })
})

describe('loadHubConfig', () => {
  it('reads the shared config and fills in defaults', async () => {
    writeHubFile(SHARED_CONFIG_FILE, sharedConfig)

    const config = await loadHubConfig(hubDir, logger)

    expect(config.sources).toEqual({ local: ['skills'], remote: [] })
    expect(config.workspaces.personal?.skills).toBe('*')
    expect(config.workspaces.work?.skills).toEqual({ exclude: ['humanizer-ru'] })
    expect(config.targets.map((target) => target.id)).toEqual(['claude-code', 'codex'])
  })

  it('adds local targets and lets them replace shared targets with the same id', async () => {
    writeHubFile(SHARED_CONFIG_FILE, sharedConfig)
    writeHubFile(
      LOCAL_CONFIG_FILE,
      `
targets:
  - agent: codex
    workspace: work
  - id: codex-work
    agent: codex
    home: ~/.codex-work
    workspace: work
`,
    )

    const config = await loadHubConfig(hubDir, logger)

    expect(config.targets).toEqual([
      {
        id: 'claude-code',
        agent: 'claude-code',
        workspace: 'personal',
        options: {},
        layer: 'shared',
      },
      { id: 'codex', agent: 'codex', workspace: 'work', options: {}, layer: 'local' },
      {
        id: 'codex-work',
        agent: 'codex',
        workspace: 'work',
        home: '~/.codex-work',
        options: {},
        layer: 'local',
      },
    ])
    expect(
      memory.records.some((record) => record.message.includes('replaces the shared one')),
    ).toBe(true)
  })

  it('treats an empty local file as no local settings', async () => {
    writeHubFile(SHARED_CONFIG_FILE, sharedConfig)
    writeHubFile(LOCAL_CONFIG_FILE, '')

    const config = await loadHubConfig(hubDir, logger)

    expect(config.targets).toHaveLength(2)
  })

  it('reports a missing config file', async () => {
    const error = await expectHubError('CONFIG_NOT_FOUND')

    expect(error.details.path).toBe(join(hubDir, SHARED_CONFIG_FILE))
  })

  it('reports broken YAML', async () => {
    writeHubFile(SHARED_CONFIG_FILE, 'version: 1\nworkspaces: [unclosed\n')

    await expectHubError('CONFIG_INVALID_YAML')
  })

  it('lists every invalid field', async () => {
    writeHubFile(
      SHARED_CONFIG_FILE,
      `
version: 2
workspaces:
  personal:
    skills: 42
sources:
  remote:
    - github: not-a-repo
`,
    )

    const error = await expectHubError('CONFIG_INVALID')

    const invalidPaths = (error.details.issues as { path: string }[]).map((issue) => issue.path)
    expect(invalidPaths).toEqual(
      expect.arrayContaining(['version', 'workspaces.personal.skills', 'sources.remote.0.github']),
    )
  })

  it('keeps machine-specific home out of the shared config', async () => {
    writeHubFile(
      SHARED_CONFIG_FILE,
      `
version: 1
workspaces: { personal: {} }
targets:
  - agent: codex
    workspace: personal
    home: ~/.codex
`,
    )

    const error = await expectHubError('CONFIG_INVALID')

    expect(error.message).toContain('home')
  })

  it('rejects two targets with the same id in one file', async () => {
    writeHubFile(
      SHARED_CONFIG_FILE,
      `
version: 1
workspaces: { personal: {} }
targets:
  - agent: codex
    workspace: personal
  - agent: codex
    workspace: personal
`,
    )

    const error = await expectHubError('CONFIG_DUPLICATE_TARGET')

    expect(error.message).toContain('unique "id"')
  })

  it('rejects a target that points to an unknown workspace', async () => {
    writeHubFile(SHARED_CONFIG_FILE, sharedConfig)
    writeHubFile(LOCAL_CONFIG_FILE, 'targets:\n  - { agent: codex, workspace: missing }\n')

    const error = await expectHubError('CONFIG_UNKNOWN_WORKSPACE')

    expect(error.details).toEqual({ targetId: 'codex', workspace: 'missing' })
  })
})
