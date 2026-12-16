import { describe, expect, it } from 'vitest'
import { commitSkills, createSkillRepo, GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { loadHubConfig } from '../config/load-config'
import { syncHub } from '../sync/sync-hub'
import { updateSelector } from './manage-skills'

describe('updateSelector', () => {
  it('disables and re-enables skills across selector forms', () => {
    expect(updateSelector('*', ['seo'], false)).toEqual({ exclude: ['seo'] })
    expect(updateSelector({ exclude: ['seo'] }, ['seo'], true)).toBe('*')
    expect(updateSelector(['seo', 'git'], ['seo'], false)).toEqual(['git'])
    expect(updateSelector(['git'], ['seo'], true)).toEqual(['git', 'seo'])
  })
})

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { getSkills, removeSkill, setSkillsEnabled } from './manage-skills'

const tempDir = useTempDir('manage-skills')
beforeEach(() => {
  mkdirSync(join(tempDir(), 'skills', 'seo'), { recursive: true })
  writeFileSync(join(tempDir(), 'skills', 'seo', 'SKILL.md'), '# SEO')
  writeFileSync(
    join(tempDir(), 'agents-hub.yaml'),
    'version: 1\nworkspaces:\n  personal: {} # keep\n',
  )
})

it('updates the workspace selector and preserves comments', async () => {
  const context = createTestContext(tempDir())
  await setSkillsEnabled(context, undefined, ['seo'], false, new Date())
  expect((await getSkills(context)).selector).toEqual({ exclude: ['seo'] })
  expect(readFileSync(join(tempDir(), 'agents-hub.yaml'), 'utf8')).toContain('# keep')
  await setSkillsEnabled(context, undefined, ['seo'], true, new Date())
  expect((await getSkills(context)).selector).toBe('*')
})

it('requires confirmation before deleting a local skill', async () => {
  const context = createTestContext(tempDir())
  await expect(
    removeSkill(context, undefined, 'seo', new Date(), { isConfirmed: false }),
  ).rejects.toMatchObject({
    code: 'SKILL_CONFIRM',
  })
  expect(existsSync(join(tempDir(), 'skills', 'seo'))).toBe(true)
  await removeSkill(context, undefined, 'seo', new Date(), { isConfirmed: true })
  expect(existsSync(join(tempDir(), 'skills', 'seo'))).toBe(false)
})

it('disables a skill in an explicit workspace list', async () => {
  writeFileSync(
    join(tempDir(), 'agents-hub.yaml'),
    'version: 1\nworkspaces:\n  personal:\n    skills: [seo, git]\n',
  )
  const context = createTestContext(tempDir())
  await setSkillsEnabled(context, undefined, ['seo'], false, new Date())
  expect((await getSkills(context)).selector).toEqual(['git'])
})

it('enables the last excluded skill as all skills', async () => {
  writeFileSync(
    join(tempDir(), 'agents-hub.yaml'),
    'version: 1\nworkspaces:\n  personal:\n    skills: { exclude: [seo] }\n',
  )
  const context = createTestContext(tempDir())
  await setSkillsEnabled(context, undefined, ['seo'], true, new Date())
  expect((await getSkills(context)).selector).toBe('*')
})

it(
  'narrows an unfiltered remote source to its remaining skills',
  async () => {
    const repo = join(tempDir(), 'repo')
    await createSkillRepo(repo)
    await commitSkills(repo, { alpha: '# alpha', beta: '# beta' })
    writeFileSync(
      join(tempDir(), 'agents-hub.yaml'),
      `version: 1\nsources:\n  remote:\n    - { git: ${JSON.stringify(repo)}, path: skills }\nworkspaces:\n  personal: {}\n`,
    )
    const context = createTestContext(tempDir())
    await syncHub(context, { dryRun: false, targetIds: [], now: new Date() })
    await removeSkill(context, undefined, 'alpha', new Date(), { isConfirmed: false })
    const config = await loadHubConfig(context)
    expect(config.sources.remote[0]?.skills).toEqual(['beta'])
  },
  GIT_TEST_TIMEOUT,
)

it(
  'refuses to remove the only skill from a remote source',
  async () => {
    const repo = join(tempDir(), 'repo')
    await createSkillRepo(repo)
    await commitSkills(repo, { alpha: '# alpha' })
    writeFileSync(
      join(tempDir(), 'agents-hub.yaml'),
      `version: 1\nsources:\n  remote:\n    - { git: ${JSON.stringify(repo)}, path: skills }\nworkspaces:\n  personal: {}\n`,
    )
    const context = createTestContext(tempDir())
    await syncHub(context, { dryRun: false, targetIds: [], now: new Date() })
    await expect(
      removeSkill(context, undefined, 'alpha', new Date(), { isConfirmed: false }),
    ).rejects.toMatchObject({ code: 'SKILL_SOURCE_EMPTY' })
  },
  GIT_TEST_TIMEOUT,
)
