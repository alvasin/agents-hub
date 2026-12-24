import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspectPath } from '../../platform/links/inspect'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { LOCAL_CONFIG_FILE, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { readManifest } from '../sync/manifest'
import { syncHub } from '../sync/sync-hub'
import { importAgents } from './import-agents'

const tempDir = useTempDir('import')
let hubDir: string
let codexHome: string
let claudeHome: string
let oldHubDir: string
let context: HubContext

function writeSkill(dir: string, text: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), text)
}

beforeEach(() => {
  hubDir = join(tempDir(), 'hub')
  codexHome = join(tempDir(), 'codex')
  claudeHome = join(tempDir(), 'claude')
  oldHubDir = join(tempDir(), 'old-hub')

  mkdirSync(join(hubDir, 'skills'), { recursive: true })
  writeFileSync(
    join(hubDir, SHARED_CONFIG_FILE),
    'version: 1\nworkspaces:\n  personal: {} # main\n',
  )
  writeFileSync(
    join(hubDir, LOCAL_CONFIG_FILE),
    `targets:
  - { agent: codex, workspace: personal, home: ${JSON.stringify(codexHome)} }
  - { agent: claude-code, workspace: personal, home: ${JSON.stringify(claudeHome)} }
`,
  )

  // Codex: a plain instructions file, an own skill, a link into an old hub, a system folder.
  mkdirSync(codexHome)
  writeFileSync(join(codexHome, 'AGENTS.md'), '# my rules\n')
  writeSkill(join(codexHome, 'skills', 'notes'), '# notes')
  writeSkill(join(oldHubDir, 'skills', 'seo'), '# seo')
  symlinkSync(join(oldHubDir, 'skills', 'seo'), join(codexHome, 'skills', 'seo'), 'junction')
  writeSkill(join(codexHome, 'skills', '.system'), '# builtin')

  // Claude Code: the same rules through an import, and a different skill with a taken name.
  writeFileSync(join(oldHubDir, 'rules.md'), '# my rules\n')
  mkdirSync(claudeHome)
  writeFileSync(join(claudeHome, 'CLAUDE.md'), `@${join(oldHubDir, 'rules.md')}\n`)
  writeSkill(join(claudeHome, 'skills', 'notes'), '# other notes')

  context = createTestContext(hubDir)
})

describe('importAgents', () => {
  it('copies instructions and skills into the hub and adopts the originals', async () => {
    const plan = await importAgents(context, { dryRun: false, targetIds: [] })

    expect(readFileSync(join(hubDir, 'instructions', 'codex.md'), 'utf8')).toBe('# my rules\n')
    expect(readFileSync(join(hubDir, 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe('# seo')
    expect(await inspectPath(join(hubDir, 'skills', 'seo'))).toEqual({ kind: 'directory' })
    expect(readFileSync(join(hubDir, 'skills', 'notes', 'SKILL.md'), 'utf8')).toBe('# notes')
    expect(readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')).toBe(
      'version: 1\nworkspaces:\n  personal: { instructions: [ instructions/codex.md ] } # main\n',
    )
    expect(plan.skipped).toEqual([
      {
        targetId: 'claude-code',
        path: join(claudeHome, 'skills', 'notes'),
        reason: 'name-conflict',
      },
    ])

    const manifest = await readManifest(hubDir)
    expect(manifest.targets.codex?.entries.map((entry) => entry.kind)).toEqual([
      'adopted',
      'adopted',
      'adopted',
    ])
  })

  it('lets the next sync replace adopted originals with links after a backup', async () => {
    await importAgents(context, { dryRun: false, targetIds: ['codex'] })

    await syncHub(context, { dryRun: false, targetIds: ['codex'], now: new Date() })

    expect(await inspectPath(join(codexHome, 'skills', 'notes'))).toMatchObject({ kind: 'link' })
    expect(readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')).toContain('# my rules')
    expect(readFileSync(join(oldHubDir, 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe('# seo')
  })

  it('takes content only from the reference agent and lets the others give way to it', async () => {
    const mode = { kind: 'reference', targetId: 'claude-code' } as const
    const plan = await importAgents(context, { dryRun: false, targetIds: [], mode })

    expect(readFileSync(join(hubDir, 'skills', 'notes', 'SKILL.md'), 'utf8')).toBe('# other notes')
    expect(await inspectPath(join(hubDir, 'skills', 'seo'))).toEqual({ kind: 'missing' })
    expect(plan.skipped).toEqual([])
    expect(plan.items.map((item) => [item.targetId, item.kind, item.isNew])).toEqual([
      ['claude-code', 'instructions', true],
      ['claude-code', 'skill', true],
      ['codex', 'instructions', false],
      ['codex', 'skill', false],
    ])

    await syncHub(context, { dryRun: false, targetIds: [], now: new Date() })

    const codexNotes = await inspectPath(join(codexHome, 'skills', 'notes'))
    expect(codexNotes).toMatchObject({ kind: 'link' })
    expect(readFileSync(join(codexHome, 'skills', 'notes', 'SKILL.md'), 'utf8')).toBe(
      '# other notes',
    )
    // A skill the reference agent lacks stays the agent's own.
    expect(await inspectPath(join(codexHome, 'skills', 'seo'))).toMatchObject({
      kind: 'link',
      target: join(oldHubDir, 'skills', 'seo'),
    })
  })

  it('changes nothing on a dry run', async () => {
    const plan = await importAgents(context, { dryRun: true, targetIds: [] })

    expect(plan.items.filter((item) => item.isNew).length).toBe(3)
    expect(await inspectPath(join(hubDir, 'skills', 'notes'))).toEqual({ kind: 'missing' })
    expect((await readManifest(hubDir)).targets).toEqual({})
  })

  it('does not adopt hub folders when the agent reads skills straight from the hub', async () => {
    const home = join(tempDir(), 'linked-codex')
    mkdirSync(home)
    writeSkill(join(hubDir, 'skills', 'seo'), '# hub seo')
    symlinkSync(join(hubDir, 'skills'), join(home, 'skills'), 'junction')
    writeFileSync(
      join(hubDir, LOCAL_CONFIG_FILE),
      `targets:\n  - { agent: codex, workspace: personal, home: ${JSON.stringify(home)} }\n`,
    )

    const plan = await importAgents(context, { dryRun: false, targetIds: [] })
    await syncHub(context, { dryRun: false, targetIds: [], now: new Date() })

    expect(plan.items).toEqual([])
    expect(await inspectPath(join(hubDir, 'skills', 'seo'))).toEqual({ kind: 'directory' })
    expect(readFileSync(join(hubDir, 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe('# hub seo')
  })

  it('imports nothing twice', async () => {
    await importAgents(context, { dryRun: false, targetIds: ['codex'] })

    const plan = await importAgents(context, { dryRun: false, targetIds: ['codex'] })

    expect(plan.items).toEqual([])
  })
})

describe.each([
  ['gemini-cli', 'GEMINI.md'],
  ['copilot-cli', 'copilot-instructions.md'],
  ['opencode', 'AGENTS.md'],
])('%s import and sync', (agent, instructionsFile) => {
  it('imports existing files and connects them to the hub', async () => {
    const home = join(tempDir(), agent)
    mkdirSync(home)
    writeFileSync(join(home, instructionsFile), '# new rules\n')
    writeSkill(join(home, 'skills', 'review'), '# review')
    writeFileSync(
      join(hubDir, LOCAL_CONFIG_FILE),
      `targets:\n  - { agent: ${agent}, workspace: personal, home: ${JSON.stringify(home)} }\n`,
    )
    await importAgents(context, { dryRun: false, targetIds: [] })
    expect(readFileSync(join(hubDir, 'instructions', `${agent}.md`), 'utf8')).toBe('# new rules\n')
    expect(readFileSync(join(hubDir, 'skills', 'review', 'SKILL.md'), 'utf8')).toBe('# review')

    const outcomes = await syncHub(context, { dryRun: false, targetIds: [], now: new Date() })
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['applied'])
    expect(readFileSync(join(home, instructionsFile), 'utf8')).toContain('# new rules')
    expect((await inspectPath(join(home, 'skills', 'review'))).kind).toBe('link')
  })
})
