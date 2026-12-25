import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { getSkills } from '../skills/get-skills'
import { setSkillsEnabled } from './enable-skills'

const tempDir = useTempDir('enable-skills')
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
