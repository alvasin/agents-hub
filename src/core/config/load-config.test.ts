import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { HubError } from '../../platform/errors'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext, createTestLogger, type TestLogger } from '../../testing/test-context'
import type { HubContext } from '../context'
import { LOCAL_CONFIG_FILE, loadHubConfig, SHARED_CONFIG_FILE } from './load-config'

const hubDir = useTempDir('config')
let testLogger: TestLogger
let context: HubContext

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
  writeFileSync(join(hubDir(), name), content)
}

async function expectHubError(code: string): Promise<HubError> {
  const error = await loadHubConfig(context).catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(HubError)
  expect((error as HubError).code).toBe(code)

  return error as HubError
}

beforeEach(() => {
  testLogger = createTestLogger()
  context = createTestContext(hubDir(), testLogger)
})

describe('loadHubConfig', () => {
  it('reads the shared config and fills in defaults', async () => {
    writeHubFile(SHARED_CONFIG_FILE, sharedConfig)

    const config = await loadHubConfig(context)

    expect(config.sources).toEqual({ local: ['skills'], remote: [], builtin: [] })
    expect(config.sync).toEqual({ auto: true, collect: true })
    expect(config.workspaces.personal?.skills).toBe('*')
    expect(config.workspaces.work?.skills).toEqual({ exclude: ['humanizer-ru'] })
    expect(config.targets.map((target) => target.id)).toEqual(['claude-code', 'codex'])
  })

  it('keeps a target without a home out of the home another target declares', async () => {
    writeHubFile(SHARED_CONFIG_FILE, sharedConfig)
    writeHubFile(
      LOCAL_CONFIG_FILE,
      `
targets:
  - { id: codex-work, agent: codex, home: ~/.codex-work, workspace: work }
`,
    )
    context.environment.env.CODEX_HOME = join(context.environment.homeDir, '.codex-work')

    const config = await loadHubConfig(context)

    const codex = config.targets.find((target) => target.id === 'codex')
    expect(codex?.home).toBe('~/.codex')
  })

  it('leaves the home to the variable when no other target declares it', async () => {
    writeHubFile(SHARED_CONFIG_FILE, sharedConfig)
    writeHubFile(
      LOCAL_CONFIG_FILE,
      `
targets:
  - { id: codex-work, agent: codex, home: ~/.codex-work, workspace: work }
`,
    )
    context.environment.env.CODEX_HOME = join(context.environment.homeDir, 'elsewhere')

    const config = await loadHubConfig(context)

    const codex = config.targets.find((target) => target.id === 'codex')
    expect(codex?.home).toBeUndefined()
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

    const config = await loadHubConfig(context)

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
    expect(testLogger.messages('info')).toEqual([
      'target "codex" from agents-hub.local.yaml replaces the shared one',
    ])
  })

  it('treats an empty local file as no local settings', async () => {
    writeHubFile(SHARED_CONFIG_FILE, sharedConfig)
    writeHubFile(LOCAL_CONFIG_FILE, '')

    const config = await loadHubConfig(context)

    expect(config.targets).toHaveLength(2)
  })

  it('reports a missing config file', async () => {
    const error = await expectHubError('CONFIG_NOT_FOUND')

    expect(error.details.path).toBe(join(hubDir(), SHARED_CONFIG_FILE))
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
