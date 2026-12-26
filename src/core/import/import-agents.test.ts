import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspectPath } from '../../platform/links/inspect'
import { commitSkills, createSkillRepo, GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { LOCAL_CONFIG_FILE, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { readManifest } from '../state/manifest'
import { syncHub } from '../sync/sync-hub'
import { downloadHubSkills, importAgents } from './import-agents'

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

// The text of SKILL.md in every backup of this folder.
function findBackups(owner: string, ...path: string[]): string[] {
  const backupsDir = join(hubDir, '.hub', 'backups')
  const files = readdirSync(backupsDir).map((run) =>
    join(backupsDir, run, owner, ...path, 'SKILL.md'),
  )

  return files.filter((file) => existsSync(file)).map((file) => readFileSync(file, 'utf8'))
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
    writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf')

    const plan = await importAgents(context, { dryRun: false, targetIds: [], now: new Date() })

    expect(readFileSync(join(hubDir, 'instructions', 'codex.md'), 'utf8')).toBe('# my rules\n')
    expect(existsSync(join(hubDir, 'skills', 'seo'))).toBe(false)
    expect(readFileSync(join(hubDir, 'skills', 'pdf', 'SKILL.md'), 'utf8')).toBe('# pdf')
    expect(readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')).toBe(
      'version: 1\nworkspaces:\n  personal: { instructions: [ instructions/codex.md ] } # main\n',
    )
    expect(plan.skipped).toContainEqual({
      targetId: 'codex',
      path: join(codexHome, 'skills', 'seo'),
      reason: 'link',
    })

    const manifest = await readManifest(hubDir)
    expect(manifest.targets.codex?.entries.map((entry) => entry.kind)).toEqual([
      'adopted',
      'adopted',
    ])
  })

  it('takes neither copy when agents have different skills with one name', async () => {
    const options = { dryRun: false, targetIds: [], now: new Date() }
    const plan = await importAgents(context, options)
    await syncHub(context, options)

    expect(plan.skipped.filter((skip) => skip.reason === 'agents-differ')).toEqual([
      { targetId: 'codex', path: join(codexHome, 'skills', 'notes'), reason: 'agents-differ' },
      {
        targetId: 'claude-code',
        path: join(claudeHome, 'skills', 'notes'),
        reason: 'agents-differ',
      },
    ])
    expect(existsSync(join(hubDir, 'skills', 'notes'))).toBe(false)
    for (const [home, text] of [
      [codexHome, '# notes'],
      [claudeHome, '# other notes'],
    ] as const) {
      expect(readFileSync(join(home, 'skills', 'notes', 'SKILL.md'), 'utf8')).toBe(text)
    }
  })

  it('lets the next sync replace adopted originals with links after a backup', async () => {
    await importAgents(context, { dryRun: false, targetIds: ['codex'], now: new Date() })

    await syncHub(context, { dryRun: false, targetIds: ['codex'], now: new Date() })

    expect(await inspectPath(join(codexHome, 'skills', 'notes'))).toMatchObject({ kind: 'link' })
    expect(readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')).toContain('# my rules')
    expect(readFileSync(join(codexHome, 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe('# seo')
  })

  it('reports different versions of a skill and lets every agent take the chosen one', async () => {
    const options = { targetIds: [], now: new Date() }
    const preview = await importAgents(context, { ...options, dryRun: true })
    expect(preview.conflicts).toEqual([
      {
        name: 'notes',
        versions: [
          {
            kept: { kind: 'agent', targetId: 'codex' },
            path: join(codexHome, 'skills', 'notes'),
            targetIds: ['codex'],
          },
          {
            kept: { kind: 'agent', targetId: 'claude-code' },
            path: join(claudeHome, 'skills', 'notes'),
            targetIds: ['claude-code'],
          },
        ],
      },
    ])

    const keptVersions = new Map([['notes', { kind: 'agent', targetId: 'claude-code' } as const]])
    const plan = await importAgents(context, { ...options, dryRun: false, keptVersions })
    await syncHub(context, { dryRun: false, targetIds: [], now: new Date() })

    expect(plan.skipped.map((skip) => skip.reason)).toEqual(['link'])
    expect(plan.conflicts).toEqual([])
    expect(readFileSync(join(hubDir, 'skills', 'notes', 'SKILL.md'), 'utf8')).toBe('# other notes')
    for (const home of [codexHome, claudeHome]) {
      expect(await inspectPath(join(home, 'skills', 'notes'))).toMatchObject({ kind: 'link' })
    }
    expect(findBackups('codex', 'skills', 'notes')).toEqual(['# notes'])
  })

  it('replaces the hub version with the chosen one after a backup', async () => {
    const hubSkill = join(hubDir, 'skills', 'notes')
    writeSkill(hubSkill, '# hub notes')
    writeFileSync(join(hubSkill, 'old.md'), 'only in the hub version')
    const keptVersions = new Map([['notes', { kind: 'agent', targetId: 'codex' } as const]])

    const options = { dryRun: false, targetIds: [], now: new Date(), keptVersions }
    await importAgents(context, options)

    expect(readFileSync(join(hubSkill, 'SKILL.md'), 'utf8')).toBe('# notes')
    expect(existsSync(join(hubSkill, 'old.md'))).toBe(false)
    expect(findBackups('hub', 'skills', 'notes')).toEqual(['# hub notes'])
  })

  it('replaces a hub skill kept in a subfolder where it is', async () => {
    const hubSkill = join(hubDir, 'skills', 'writing', 'notes')
    writeSkill(hubSkill, '# hub notes')
    const keptVersions = new Map([['notes', { kind: 'agent', targetId: 'codex' } as const]])

    await importAgents(context, { dryRun: false, targetIds: [], now: new Date(), keptVersions })

    expect(readFileSync(join(hubSkill, 'SKILL.md'), 'utf8')).toBe('# notes')
    expect(existsSync(join(hubDir, 'skills', 'notes'))).toBe(false)
  })

  it('keeps the hub version when it is chosen', async () => {
    writeSkill(join(hubDir, 'skills', 'notes'), '# hub notes')
    const options = { targetIds: [], now: new Date() }
    const preview = await importAgents(context, { ...options, dryRun: true })
    expect(preview.conflicts[0]?.versions[0]).toMatchObject({ kept: { kind: 'hub' } })

    const keptVersions = new Map([['notes', { kind: 'hub' } as const]])
    await importAgents(context, { ...options, dryRun: false, keptVersions })
    await syncHub(context, { dryRun: false, targetIds: [], now: new Date() })

    for (const home of [codexHome, claudeHome]) {
      expect(readFileSync(join(home, 'skills', 'notes', 'SKILL.md'), 'utf8')).toBe('# hub notes')
    }
  })

  it('changes nothing on a dry run', async () => {
    const plan = await importAgents(context, {
      dryRun: true,
      targetIds: ['codex'],
      now: new Date(),
    })

    expect(plan.items.filter((item) => item.isNew).length).toBe(2)
    expect(await inspectPath(join(hubDir, 'skills', 'notes'))).toEqual({ kind: 'missing' })
    expect((await readManifest(hubDir)).targets).toEqual({})
  })

  it('leaves git clones and folders with secrets where they are', async () => {
    const cloned = join(codexHome, 'skills', 'cloned')
    writeSkill(cloned, '# cloned')
    mkdirSync(join(cloned, '.git'))
    const secret = join(codexHome, 'skills', 'secret')
    writeSkill(secret, '# secret')
    writeFileSync(join(secret, '.env'), 'TOKEN=test')

    const options = { dryRun: false, targetIds: ['codex'], now: new Date() }
    const plan = await importAgents(context, options)
    await syncHub(context, options)

    expect(plan.skipped).toEqual([
      { targetId: 'codex', path: cloned, reason: 'git-clone' },
      { targetId: 'codex', path: secret, reason: 'secrets' },
      { targetId: 'codex', path: join(codexHome, 'skills', 'seo'), reason: 'link' },
    ])
    expect(readdirSync(join(hubDir, 'skills'))).toEqual(['notes'])
    expect(await inspectPath(secret)).toEqual({ kind: 'directory' })
  })

  it('adds only the sections the hub does not have yet', async () => {
    writeFileSync(join(codexHome, 'AGENTS.md'), '# Codex\n\n## Style\n\nShort.\n\n## Git\n\nAsk.\n')
    writeFileSync(
      join(claudeHome, 'CLAUDE.md'),
      '# Claude\n\n## Style\n\nShort.\n\n## Git\n\nNever push.\n',
    )

    const options = { dryRun: false, targetIds: [], now: new Date() }
    const plan = await importAgents(context, options)

    expect(readFileSync(join(hubDir, 'instructions', 'claude-code.md'), 'utf8')).toBe(
      '# Claude\n\n## Git\n\nNever push.\n',
    )
    expect(plan.items.find((item) => item.targetId === 'claude-code')).toMatchObject({
      repeatedSections: 1,
      sectionConflicts: [{ heading: 'Git', file: 'instructions/codex.md' }],
    })

    await syncHub(context, options)
    const synced = readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')
    expect(synced.split('Short.').length).toBe(2)
    expect(synced).toContain('Never push.')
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

    const plan = await importAgents(context, { dryRun: false, targetIds: [], now: new Date() })
    await syncHub(context, { dryRun: false, targetIds: [], now: new Date() })

    expect(plan.items).toEqual([])
    expect(await inspectPath(join(hubDir, 'skills', 'seo'))).toEqual({ kind: 'directory' })
    expect(readFileSync(join(hubDir, 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe('# hub seo')
  })

  it('imports nothing twice', async () => {
    await importAgents(context, { dryRun: false, targetIds: ['codex'], now: new Date() })

    const plan = await importAgents(context, {
      dryRun: false,
      targetIds: ['codex'],
      now: new Date(),
    })

    expect(plan.items).toEqual([])
  })
})

describe('importAgents with a connected repository', { timeout: GIT_TEST_TIMEOUT }, () => {
  const options = { targetIds: ['codex'], now: new Date() }

  async function connectRepository(text: string): Promise<void> {
    const repoDir = join(tempDir(), 'repo')
    await createSkillRepo(repoDir)
    await commitSkills(repoDir, { notes: text })
    writeFileSync(
      join(hubDir, SHARED_CONFIG_FILE),
      `version: 1
sources:
  remote:
    - { git: ${JSON.stringify(repoDir)} }
workspaces:
  personal: {}
`,
    )
  }

  it('does not let an agent copy take over the skill without a choice', async () => {
    await connectRepository('# remote notes')

    const plan = await importAgents(context, { ...options, dryRun: false })

    expect(existsSync(join(hubDir, 'skills', 'notes'))).toBe(false)
    expect(plan.conflicts.map(({ name }) => name)).toEqual(['notes'])
    expect(plan.conflicts[0]?.versions[0]).toMatchObject({ kept: { kind: 'hub' } })
    expect(plan.skipped).toContainEqual({
      targetId: 'codex',
      path: join(codexHome, 'skills', 'notes'),
      reason: 'name-conflict',
    })
  })

  it('goes on without a repository that cannot be reached', async () => {
    await connectRepository('# remote notes')
    renameSync(join(tempDir(), 'repo'), join(tempDir(), 'repo-gone'))
    writeSkill(join(codexHome, 'skills', 'draft'), '# draft')

    await downloadHubSkills(context)
    const result = await importAgents(context, { ...options, dryRun: false })

    expect(result.unavailableSources).toMatchObject([
      { hasCopy: false, error: { code: 'SOURCE_UNAVAILABLE' } },
    ])
    expect(readFileSync(join(hubDir, 'skills', 'draft', 'SKILL.md'), 'utf8')).toBe('# draft')
  })

  it('puts the chosen agent version next to the repository, which stays as it is', async () => {
    await connectRepository('# remote notes')
    const keptVersions = new Map([['notes', { kind: 'agent', targetId: 'codex' } as const]])

    const plan = await importAgents(context, { ...options, dryRun: false, keptVersions })
    await syncHub(context, { ...options, dryRun: false })

    expect(plan.items.find((item) => item.kind === 'skill')).toMatchObject({
      isNew: true,
      replacesHubVersion: false,
    })
    const skillFile = join(codexHome, 'skills', 'notes', 'SKILL.md')
    expect(readFileSync(skillFile, 'utf8')).toBe('# notes')
  })

  it('links the repository skill when the agent has the same content', async () => {
    await connectRepository('# notes')

    await importAgents(context, { ...options, dryRun: false })
    await syncHub(context, { ...options, dryRun: false })

    expect(existsSync(join(hubDir, 'skills', 'notes'))).toBe(false)
    expect(await inspectPath(join(codexHome, 'skills', 'notes'))).toMatchObject({ kind: 'link' })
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
    await importAgents(context, { dryRun: false, targetIds: [], now: new Date() })
    expect(readFileSync(join(hubDir, 'instructions', `${agent}.md`), 'utf8')).toBe('# new rules\n')
    expect(readFileSync(join(hubDir, 'skills', 'review', 'SKILL.md'), 'utf8')).toBe('# review')

    const { targets: outcomes } = await syncHub(context, {
      dryRun: false,
      targetIds: [],
      now: new Date(),
    })
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['applied'])
    expect(readFileSync(join(home, instructionsFile), 'utf8')).toContain('# new rules')
    expect((await inspectPath(join(home, 'skills', 'review'))).kind).toBe('link')
  })
})
