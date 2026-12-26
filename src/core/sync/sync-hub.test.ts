import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { codexAdapter } from '../../adapters/codex/codex'
import { inspectPath } from '../../platform/links/inspect'
import { commitSkills, createSkillRepo, GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext, createTestLogger, type TestLogger } from '../../testing/test-context'
import { LOCAL_CONFIG_FILE, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { saveMachineSettings } from '../machine-settings'
import { BACKUPS_DIR, getBackupRunName, KEPT_BACKUP_RUNS } from '../state/backup'
import { MANIFEST_FILE, readManifest } from '../state/manifest'
import { resolveTargetHome } from '../state/target-home'
import { type SyncOptions, syncHub } from './sync-hub'

const tempDir = useTempDir('sync-hub')
let hubDir: string
let claudeHome: string
let codexHome: string
let testLogger: TestLogger
let context: HubContext
const options: SyncOptions = { dryRun: false, targetIds: [], now: new Date('2026-12-14T10:00:00Z') }

beforeEach(() => {
  hubDir = join(tempDir(), 'hub')
  claudeHome = join(tempDir(), 'claude')
  codexHome = join(tempDir(), 'codex')

  mkdirSync(join(hubDir, 'instructions'), { recursive: true })
  writeFileSync(join(hubDir, 'instructions', 'AGENTS.md'), '# base')
  mkdirSync(join(hubDir, 'skills', 'seo'), { recursive: true })
  writeFileSync(join(hubDir, 'skills', 'seo', 'SKILL.md'), '# seo')
  writeFileSync(
    join(hubDir, SHARED_CONFIG_FILE),
    `version: 1
workspaces:
  personal:
    instructions: [instructions/AGENTS.md]
targets:
  - { agent: claude-code, workspace: personal }
  - { agent: codex, workspace: personal }
`,
  )
  writeFileSync(
    join(hubDir, LOCAL_CONFIG_FILE),
    `targets:
  - { agent: claude-code, workspace: personal, home: ${JSON.stringify(claudeHome)} }
  - { agent: codex, workspace: personal, home: ${JSON.stringify(codexHome)} }
`,
  )
  mkdirSync(claudeHome)
  mkdirSync(codexHome)

  testLogger = createTestLogger()
  context = createTestContext(hubDir, testLogger)
  context.environment = { homeDir: tempDir(), env: {} }
})

describe('syncHub', () => {
  it('connects every target to the hub and records it in the manifest', async () => {
    const { targets: outcomes } = await syncHub(context, options)

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['applied', 'applied'])
    expect(readFileSync(join(claudeHome, 'CLAUDE.md'), 'utf8')).toContain('instructions/AGENTS.md')
    expect(readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')).toContain('# base')
    expect((await inspectPath(join(codexHome, 'skills', 'seo'))).kind).toBe('link')

    const manifest = await readManifest(hubDir)
    expect(Object.keys(manifest.targets)).toEqual(['claude-code', 'codex'])
  })

  it('only plans on a dry run', async () => {
    const { targets: outcomes } = await syncHub(context, { ...options, dryRun: true })

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['planned', 'planned'])
    expect(existsSync(join(claudeHome, 'CLAUDE.md'))).toBe(false)
    expect(existsSync(join(hubDir, '.hub'))).toBe(false)
  })

  it('syncs only the requested targets', async () => {
    const { targets: outcomes } = await syncHub(context, { ...options, targetIds: ['codex'] })

    expect(outcomes).toHaveLength(1)
    expect(existsSync(join(claudeHome, 'CLAUDE.md'))).toBe(false)
  })

  it('does nothing on an automatic run when auto sync is off', async () => {
    const sharedPath = join(hubDir, SHARED_CONFIG_FILE)
    writeFileSync(sharedPath, `${readFileSync(sharedPath, 'utf8')}sync: { auto: false }\n`)

    const { targets: automatic } = await syncHub(context, { ...options, isAutomatic: true })
    const { targets: manual } = await syncHub(context, options)

    expect(automatic).toEqual([])
    expect(manual).toHaveLength(2)
  })

  it('follows the choice made on this computer instead of sync.auto', async () => {
    const settingsPath = join(claudeHome, 'settings.json')
    await syncHub(context, options)
    expect(readFileSync(settingsPath, 'utf8')).toContain('sync --auto')

    await saveMachineSettings({ isDebug: false, isAutosyncOn: false }, context)
    expect((await syncHub(context, { ...options, isAutomatic: true })).targets).toEqual([])
    await syncHub(context, options)
    const hasHook =
      existsSync(settingsPath) && readFileSync(settingsPath, 'utf8').includes('--auto')
    expect(hasHook).toBe(false)

    const sharedPath = join(hubDir, SHARED_CONFIG_FILE)
    writeFileSync(sharedPath, `${readFileSync(sharedPath, 'utf8')}sync: { auto: false }\n`)
    await saveMachineSettings({ isDebug: false, isAutosyncOn: true }, context)
    expect((await syncHub(context, { ...options, isAutomatic: true })).targets).toHaveLength(2)
    expect(readFileSync(settingsPath, 'utf8')).toContain('sync --auto')
  })

  it('replaces the SessionStart hook installed by an older version', async () => {
    await syncHub(context, options)
    const settingsPath = join(claudeHome, 'settings.json')
    const manifestPath = join(hubDir, MANIFEST_FILE)
    for (const path of [settingsPath, manifestPath]) {
      writeFileSync(path, readFileSync(path, 'utf8').replaceAll(' --reload-skills', ''))
    }

    await syncHub(context, options)

    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    expect(settings.hooks.SessionStart).toEqual([
      {
        matcher: 'startup',
        hooks: [{ type: 'command', command: 'agents-hub sync --auto --quiet --reload-skills' }],
      },
    ])
  })

  it('rejects an unknown target id', async () => {
    await expect(syncHub(context, { ...options, targetIds: ['cursor'] })).rejects.toMatchObject({
      code: 'SYNC_UNKNOWN_TARGET',
    })
  })

  it('skips an agent that is not installed without creating its home', async () => {
    const missingHome = join(tempDir(), 'not-installed')
    writeFileSync(
      join(hubDir, LOCAL_CONFIG_FILE),
      `targets:\n  - { agent: codex, workspace: personal, home: ${JSON.stringify(missingHome)} }\n`,
    )

    const { targets: outcomes } = await syncHub(context, { ...options, targetIds: ['codex'] })

    expect(outcomes).toEqual([{ kind: 'home-missing', targetId: 'codex', home: missingHome }])
    expect(existsSync(missingHome)).toBe(false)
    expect(testLogger.messages('warn')).toEqual([
      `target "codex" skipped: ${missingHome} does not exist`,
    ])
  })

  it(`keeps only the last ${KEPT_BACKUP_RUNS} backup runs`, async () => {
    const backupsDir = join(hubDir, BACKUPS_DIR)
    for (let day = 1; day <= KEPT_BACKUP_RUNS + 2; day++) {
      const runName = getBackupRunName(new Date(Date.UTC(2026, 10, day)))
      mkdirSync(join(backupsDir, runName), { recursive: true })
    }

    await syncHub(context, options)

    const runNames = readdirSync(backupsDir).sort()
    expect(runNames).toHaveLength(KEPT_BACKUP_RUNS)
    expect(runNames[0]).toBe(getBackupRunName(new Date(Date.UTC(2026, 10, 3))))
  })
})

describe('resolveTargetHome', () => {
  function homeFor(targetHome: string | undefined, env: Record<string, string>): string {
    const withEnv = { ...context, environment: { homeDir: tempDir(), env } }

    return resolveTargetHome(targetHome, codexAdapter, withEnv)
  }

  it('prefers the home from the config over the environment', () => {
    expect(homeFor('~/.codex-work', { CODEX_HOME: '/env/codex' })).toBe(
      join(tempDir(), '.codex-work'),
    )
  })

  it('uses the agent variable, then the default home', () => {
    expect(homeFor(undefined, { CODEX_HOME: join(tempDir(), 'env') })).toBe(join(tempDir(), 'env'))
    expect(homeFor(undefined, {})).toBe(join(tempDir(), '.codex'))
  })
})

describe('syncHub with remote sources', { timeout: GIT_TEST_TIMEOUT }, () => {
  async function addRemoteSource(skills: Record<string, string>, filter?: string[]) {
    const repoDir = join(tempDir(), 'repo')
    await createSkillRepo(repoDir)
    await commitSkills(repoDir, skills)

    const filterLine = filter === undefined ? '' : `, skills: ${JSON.stringify(filter)}`
    writeFileSync(
      join(hubDir, SHARED_CONFIG_FILE),
      `version: 1
sources:
  remote:
    - { git: ${JSON.stringify(repoDir)}${filterLine} }
workspaces:
  personal:
    instructions: [instructions/AGENTS.md]
`,
    )
  }

  it('links filtered skills of a downloaded source, and a local skill wins a shared name', async () => {
    await addRemoteSource({ seo: '# remote seo', review: '# review', extra: '# extra' }, [
      'seo',
      'review',
    ])

    await syncHub(context, { ...options, targetIds: ['codex'] })

    const skillsDir = join(codexHome, 'skills')
    expect(readdirSync(skillsDir).sort()).toEqual(['review', 'seo'])
    expect(readFileSync(join(skillsDir, 'seo', 'SKILL.md'), 'utf8')).toBe('# seo')
    expect(readFileSync(join(skillsDir, 'review', 'SKILL.md'), 'utf8')).toBe('# review')
  })

  it('does not download a source in an automatic run, and connects the rest', async () => {
    await addRemoteSource({ review: '# review' })

    await syncHub(context, { ...options, isAutomatic: true })

    expect(existsSync(join(hubDir, '.hub', 'sources'))).toBe(false)
    expect(readdirSync(join(codexHome, 'skills'))).toEqual(['seo'])
  })
})
