import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { commitSkills, createSkillRepo, GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { type RemoteSource, sharedConfigSchema } from '../config/config-schema'
import type { HubContext } from '../context'
import { getCacheDir } from './git'
import { LOCK_FILE, readSourceLock } from './lock-file'
import { describeSource, restoreSources } from './restore-sources'

const tempDir = useTempDir('sources')
let hubDir: string
let repoDir: string
let source: RemoteSource
let context: HubContext

beforeEach(async () => {
  hubDir = join(tempDir(), 'hub')
  repoDir = join(tempDir(), 'repo')
  await createSkillRepo(repoDir)
  source = { git: repoDir }
  context = createTestContext(hubDir)
}, GIT_TEST_TIMEOUT)

function cachedSkill(name: string): string {
  const dir = getCacheDir(hubDir, describeSource(source).id)
  return readFileSync(join(dir, 'skills', name, 'SKILL.md'), 'utf8')
}

describe('restoreSources', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('locks a new source at its current commit and downloads it', async () => {
    const commit = await commitSkills(repoDir, { seo: '# seo' })

    await restoreSources(context, [source], { canDownload: true })

    expect(cachedSkill('seo')).toBe('# seo')
    const lock = await readSourceLock(hubDir)
    expect(lock.sources[describeSource(source).id]).toEqual({ url: repoDir, commit })
  })

  it('ignores the git variables a hook exports, like GIT_DIR of the hub repository', async () => {
    await commitSkills(repoDir, { seo: '# seo' })
    const hubRepoDir = join(tempDir(), 'hub-repo')
    await createSkillRepo(hubRepoDir)

    process.env.GIT_DIR = join(hubRepoDir, '.git')
    try {
      await restoreSources(context, [source], { canDownload: true })
    } finally {
      delete process.env.GIT_DIR
    }

    expect(cachedSkill('seo')).toBe('# seo')
  })

  it('keeps the locked commit when the repository moves on', async () => {
    await commitSkills(repoDir, { seo: '# seo v1' })
    await restoreSources(context, [source], { canDownload: true })
    await commitSkills(repoDir, { seo: '# seo v2' })

    rmSync(join(hubDir, '.hub'), { recursive: true })
    await restoreSources(context, [source], { canDownload: true })

    expect(cachedSkill('seo')).toBe('# seo v1')
  })

  it('works offline when the cache is current and refuses to download otherwise', async () => {
    await commitSkills(repoDir, { seo: '# seo' })

    await expect(restoreSources(context, [source], { canDownload: false })).rejects.toMatchObject({
      code: 'SOURCE_NOT_RESTORED',
    })

    await restoreSources(context, [source], { canDownload: true })
    const lockText = readFileSync(join(hubDir, LOCK_FILE), 'utf8')
    await restoreSources(context, [source], { canDownload: false })
    expect(readFileSync(join(hubDir, LOCK_FILE), 'utf8')).toBe(lockText)
  })

  it('stops with SOURCE_UNAVAILABLE when the repository cannot be reached', async () => {
    const missing: RemoteSource = { git: join(tempDir(), 'nowhere') }

    await expect(restoreSources(context, [missing], { canDownload: true })).rejects.toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
    })
  })
})

describe('remote source config', () => {
  it('rejects a URL or ref that git would read as an option', () => {
    const remote = sharedConfigSchema.shape.sources.unwrap().shape.remote.unwrap().element

    expect(remote.safeParse({ git: '--upload-pack=touch pwned' }).success).toBe(false)
    expect(remote.safeParse({ github: 'owner/repo', ref: '-x' }).success).toBe(false)
    expect(remote.safeParse({ git: 'https://gitlab.com/team/skills.git' }).success).toBe(true)
  })
})

describe('describeSource', () => {
  it('names sources by host and path', () => {
    expect(describeSource({ github: 'owner/repo' })).toEqual({
      id: 'owner/repo',
      url: 'https://github.com/owner/repo.git',
    })
    expect(describeSource({ git: 'git@gitlab.com:team/skills.git' }).id).toBe(
      'gitlab.com/team/skills',
    )
    expect(describeSource({ git: 'https://gitlab.com/team/skills.git' }).id).toBe(
      'gitlab.com/team/skills',
    )
  })
})
