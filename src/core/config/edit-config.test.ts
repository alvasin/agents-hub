import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import type { HubContext } from '../context'
import { addToWorkspace, removeTargets } from './edit-config'
import { LOCAL_CONFIG_FILE, SHARED_CONFIG_FILE } from './load-config'

const tempDir = useTempDir('edit-config')
let context: HubContext
let configPath: string

beforeEach(() => {
  const hubDir = join(tempDir(), 'hub')
  mkdirSync(hubDir)
  configPath = join(hubDir, SHARED_CONFIG_FILE)
  context = createTestContext(hubDir)
})

describe('addToWorkspace', () => {
  it('adds instructions and listed skills and keeps comments', async () => {
    writeFileSync(
      configPath,
      `version: 1
# my workspaces
workspaces:
  personal:
    instructions: [instructions/AGENTS.md] # base rules
    skills: [seo]
`,
    )

    const hasChanged = await addToWorkspace(context, {
      workspace: 'personal',
      instructions: ['instructions/AGENTS.md', 'instructions/codex.md'],
      skills: ['seo', 'review'],
    })

    expect(hasChanged).toBe(true)
    expect(readFileSync(configPath, 'utf8')).toBe(`version: 1
# my workspaces
workspaces:
  personal:
    instructions: [ instructions/AGENTS.md, instructions/codex.md ] # base rules
    skills: [ seo, review ]
`)
  })

  it('leaves the file alone when the workspace already picks everything up', async () => {
    const text = 'version: 1\nworkspaces:\n  personal:\n    instructions: [a.md]\n'
    writeFileSync(configPath, text)

    const hasChanged = await addToWorkspace(context, {
      workspace: 'personal',
      instructions: ['a.md'],
      skills: ['seo'],
    })

    expect(hasChanged).toBe(false)
    expect(readFileSync(configPath, 'utf8')).toBe(text)
  })
})

describe('removeTargets', () => {
  it('removes IDs from both layers while preserving the surrounding YAML', async () => {
    const localPath = join(context.hubDir, LOCAL_CONFIG_FILE)
    const shared = `version: 1
workspaces: { personal: {} }

# agent targets
targets:
  - agent: codex
    workspace: personal

  # keep this profile
  - id: work
    agent: codex
    workspace: personal # workspace choice

sync: { auto: true }
`
    writeFileSync(configPath, shared)
    writeFileSync(
      localPath,
      `# machine settings
targets:
  - agent: codex
    workspace: personal
  - agent: claude-code # keep Claude
    workspace: personal
`,
    )

    await removeTargets(context, ['codex'])

    expect(readFileSync(configPath, 'utf8').replace(/^ +$/gm, '')).toBe(`version: 1
workspaces: { personal: {} }

# agent targets
targets:

  # keep this profile
  - id: work
    agent: codex
    workspace: personal # workspace choice

sync: { auto: true }
`)
    expect(readFileSync(localPath, 'utf8')).toBe(`# machine settings
targets:
  - agent: claude-code # keep Claude
    workspace: personal
`)
  })

  it('leaves a config layer byte for byte when it has no matching target', async () => {
    const localPath = join(context.hubDir, LOCAL_CONFIG_FILE)
    const untouched = 'targets: [{agent: claude-code,workspace: personal}] # keep spacing\n'
    writeFileSync(configPath, 'version: 1\nworkspaces: {}\n')
    writeFileSync(localPath, untouched)

    await removeTargets(context, ['codex'])

    expect(readFileSync(localPath, 'utf8')).toBe(untouched)
  })
})
