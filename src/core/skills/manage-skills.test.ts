import { describe, expect, it } from 'vitest'
import { updateSelector } from './manage-skills'

describe('updateSelector', () => {
  it('disables and re-enables skills across selector forms', () => {
    expect(updateSelector('*', ['seo'], false)).toEqual({ exclude: ['seo'] })
    expect(updateSelector({ exclude: ['seo'] }, ['seo'], true)).toBe('*')
    expect(updateSelector(['seo', 'git'], ['seo'], false)).toEqual(['git'])
    expect(updateSelector(['git'], ['seo'], true)).toEqual(['git', 'seo'])
  })
})

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { getSkills, setSkillsEnabled } from './manage-skills'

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
