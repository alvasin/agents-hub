import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspectPath } from '../../platform/links/inspect'
import { commitSkills, createSkillRepo, GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext, createTestLogger, type TestLogger } from '../../testing/test-context'
import {
  createTwoAgentHub,
  type TwoAgentHub,
  writeHubConfig,
  writeSkill,
} from '../../testing/two-agent-hub'
import { addSource, removeSource, updateSources } from '../changes/manage-sources'
import { SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { diagnoseHub } from '../diagnose-hub'
import { getCacheDir } from '../sources/git'
import { readSourceLock, writeSourceLock } from '../sources/lock-file'
import { describeSource } from '../sources/restore-sources'
import { readSourceFailures } from '../sources/source-failures'
import { readManifest } from '../state/manifest'
import { syncHub } from './sync-hub'

const tempDir = useTempDir('unavailable-source')
const now = new Date('2026-12-26T10:00:00Z')
const options = { dryRun: false, targetIds: [], now }
let hub: TwoAgentHub
let context: HubContext
let testLogger: TestLogger
let reviewRepo: string
let testsRepo: string
let reviewId: string
let testsId: string

beforeEach(async () => {
  hub = createTwoAgentHub(tempDir())
  testLogger = createTestLogger()
  const base = createTestContext(hub.hubDir, testLogger)
  context = { ...base, environment: { homeDir: tempDir(), env: {} } }

  reviewRepo = join(tempDir(), 'review-repo')
  testsRepo = join(tempDir(), 'tests-repo')
  await createSkillRepo(reviewRepo)
  await createSkillRepo(testsRepo)
  await commitSkills(reviewRepo, { review: '# review' })
  await commitSkills(testsRepo, { tests: '# tests' })
  reviewId = describeSource({ git: reviewRepo }).id
  testsId = describeSource({ git: testsRepo }).id
  writeSources('personal: {}')
}, GIT_TEST_TIMEOUT)

describe('a source that cannot be downloaded', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('does not stop the other sources and agents', async () => {
    takeOffline(reviewRepo)

    const result = await syncHub(context, options)

    expect(result.unavailableSources).toMatchObject([
      { id: reviewId, hasCopy: false, error: { code: 'SOURCE_UNAVAILABLE' } },
    ])
    expect(result.targets.map((target) => target.kind)).toEqual(['applied', 'applied'])
    for (const home of [hub.claudeHome, hub.codexHome]) {
      expect(readAgentSkill(home, 'tests')).toBe('# tests')
      expect(readAgentSkill(home, 'seo')).toBe('# seo')
    }
  })

  it('leaves the links and the locked version alone, and the next sync repairs them', async () => {
    await syncHub(context, options)
    const lock = await readSourceLock(hub.hubDir)
    const { targets } = await readManifest(hub.hubDir)
    rmSync(getCacheDir(hub.hubDir, reviewId), { recursive: true })
    takeOffline(reviewRepo)

    await syncHub(context, options)

    const link = join(hub.codexHome, 'skills', 'review')
    expect((await inspectPath(link)).kind).toBe('link')
    expect((await readSourceLock(hub.hubDir)).sources).toEqual(lock.sources)
    expect((await readManifest(hub.hubDir)).targets.codex?.entries).toHaveLength(
      targets.codex?.entries.length ?? 0,
    )

    bringOnline(reviewRepo)
    const repaired = await syncHub(context, options)

    expect(repaired.unavailableSources).toEqual([])
    expect(readAgentSkill(hub.codexHome, 'review')).toBe('# review')
  })

  it('keeps the version downloaded earlier in use', async () => {
    await syncHub(context, options)
    await lockUnknownCommit(reviewId)

    const result = await syncHub(context, options)

    expect(result.unavailableSources).toMatchObject([{ id: reviewId, hasCopy: true }])
    expect(readAgentSkill(hub.codexHome, 'review')).toBe('# review')
  })

  it('does not fail a workspace that names its skill', async () => {
    writeSources('personal: { skills: [seo, review] }')
    takeOffline(reviewRepo)

    const { targets } = await syncHub(context, options)

    expect(targets.map((target) => target.kind)).toEqual(['applied', 'applied'])
    expect(readAgentSkill(hub.codexHome, 'seo')).toBe('# seo')
  })

  it('does not stop collecting new skills, and a skill of the same name is reported later', async () => {
    writeSkill(join(hub.codexHome, 'skills', 'review'), '# my review')
    takeOffline(reviewRepo)

    await syncHub(context, options)

    expect(readAgentSkill(hub.claudeHome, 'review')).toBe('# my review')

    bringOnline(reviewRepo)
    await syncHub(context, options)

    expect(readAgentSkill(hub.claudeHome, 'review')).toBe('# my review')
    expect(testLogger.messages('warn')).toContainEqual(
      expect.stringMatching(/^skill "review" in .* ignored: /),
    )
  })

  it('is not a failure of an automatic sync, which never goes online', async () => {
    const result = await syncHub(context, { ...options, isAutomatic: true })

    expect(result.unavailableSources).toEqual([])
    expect(readAgentSkill(hub.codexHome, 'seo')).toBe('# seo')
  })

  it('is a warning for doctor, which still checks the agents', async () => {
    const diagnostics = await diagnoseHub(context, now)

    expect(diagnostics).toContainEqual(
      expect.objectContaining({ level: 'warn', code: 'SOURCE_NOT_RESTORED' }),
    )
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: 'TARGET_OUT_OF_SYNC', targetId: 'codex' }),
    )
  })
})

describe('commands for sources', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('update the others and report the one that cannot be reached', async () => {
    await syncHub(context, options)
    await commitSkills(testsRepo, { tests: '# tests v2' })
    takeOffline(reviewRepo)

    const { updates, hasFailedSources, sync } = await updateSources(context, { dryRun: false, now })

    expect(hasFailedSources).toBe(true)
    expect(updates).toMatchObject([{ id: testsId, changes: { changed: ['tests'] } }])
    expect(sync).toMatchObject({
      kind: 'synced',
      unavailableSources: [{ id: reviewId, hasCopy: true, error: { code: 'SOURCE_UNAVAILABLE' } }],
    })
    expect(readAgentSkill(hub.codexHome, 'tests')).toBe('# tests v2')
    expect(readAgentSkill(hub.codexHome, 'review')).toBe('# review')
  })

  it('update only the named source and keep the versions of the others', async () => {
    await syncHub(context, options)
    await commitSkills(reviewRepo, { review: '# review v2' })
    await commitSkills(testsRepo, { tests: '# tests v2' })

    await updateSources(context, { query: testsId, dryRun: false, now })

    expect(readAgentSkill(hub.codexHome, 'tests')).toBe('# tests v2')
    expect(readAgentSkill(hub.codexHome, 'review')).toBe('# review')
  })

  it('leave no trace of a new source that cannot be reached', async () => {
    const configPath = join(hub.hubDir, SHARED_CONFIG_FILE)
    const before = readFileSync(configPath, 'utf8')

    const adding = addSource(context, { git: join(tempDir(), 'typo') }, now)

    await expect(adding).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' })
    expect(readFileSync(configPath, 'utf8')).toBe(before)
    expect((await readSourceFailures(hub.hubDir)).size).toBe(0)
  })

  it('update one source while another is known to be gone', async () => {
    await syncHub(context, options)
    takeOffline(reviewRepo)
    await updateSources(context, { dryRun: false, now })
    await commitSkills(testsRepo, { tests: '# tests v2' })

    const result = await updateSources(context, { query: testsId, dryRun: false, now })

    expect(result.hasFailedSources).toBe(false)
    expect(result.sync).toMatchObject({ unavailableSources: [{ id: reviewId, hasCopy: true }] })
  })

  it('forget the failure of a source together with the source', async () => {
    await syncHub(context, options)
    takeOffline(reviewRepo)
    await updateSources(context, { dryRun: false, now })
    expect([...(await readSourceFailures(hub.hubDir)).keys()]).toEqual([reviewId])

    await removeSource(context, reviewId, now)

    expect((await readSourceFailures(hub.hubDir)).size).toBe(0)
  })

  it('remove one source while another cannot be reached', async () => {
    await syncHub(context, options)
    await lockUnknownCommit(reviewId)

    await removeSource(context, testsId, now)

    expect(existsSync(join(hub.codexHome, 'skills', 'tests'))).toBe(false)
    expect(existsSync(getCacheDir(hub.hubDir, testsId))).toBe(false)
    expect(readAgentSkill(hub.codexHome, 'review')).toBe('# review')
  })
})

function writeSources(workspace: string): void {
  const remote = [reviewRepo, testsRepo].map((repo) => `    - { git: ${JSON.stringify(repo)} }`)
  writeHubConfig(hub.hubDir, workspace, `sources:\n  remote:\n${remote.join('\n')}`)
}

function takeOffline(repo: string): void {
  renameSync(repo, `${repo}-offline`)
}

function bringOnline(repo: string): void {
  renameSync(`${repo}-offline`, repo)
}

// As after a pull from a computer that has already updated the source.
async function lockUnknownCommit(id: string): Promise<void> {
  const lock = await readSourceLock(hub.hubDir)
  const locked = lock.sources[id]
  if (locked === undefined) {
    throw new Error(`"${id}" is not in the lock`)
  }

  const sources = { ...lock.sources, [id]: { ...locked, commit: 'f'.repeat(40) } }
  await writeSourceLock(hub.hubDir, { version: 1, sources })
}

function readAgentSkill(home: string, name: string): string {
  return readFileSync(join(home, 'skills', name, 'SKILL.md'), 'utf8')
}
