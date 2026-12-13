import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLogger, createMemorySink } from '../../platform/log/logger'
import { findSkills } from './find-skills'
import { findLocalSkills } from './hub-skills'

let hubDir: string
const memory = createMemorySink()
const logger = createLogger({ scope: 'test', sinks: [memory.sink] })
const environment = { homeDir: tmpdir(), env: {} }

function addSkill(relativeDir: string, content = '# skill'): string {
  const dir = join(hubDir, relativeDir)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), content)

  return dir
}

function warnings(): string[] {
  return memory.records.filter((record) => record.level === 'warn').map((record) => record.message)
}

beforeEach(() => {
  hubDir = mkdtempSync(join(tmpdir(), 'agents-hub-skills-'))
  memory.records.length = 0
})

afterEach(() => {
  rmSync(hubDir, { recursive: true, force: true })
})

describe('findSkills', () => {
  it('finds skills in nested folders and reads their description', async () => {
    addSkill('skills/seo', '---\nname: seo\ndescription: Search tips\n---\n# SEO')
    addSkill('skills/dev/git-commit')

    const skills = await findSkills(
      { dir: join(hubDir, 'skills'), origin: { kind: 'local' } },
      logger,
    )

    expect(skills).toEqual([
      {
        name: 'git-commit',
        dir: join(hubDir, 'skills', 'dev', 'git-commit'),
        origin: { kind: 'local' },
        description: undefined,
      },
      {
        name: 'seo',
        dir: join(hubDir, 'skills', 'seo'),
        origin: { kind: 'local' },
        description: 'Search tips',
      },
    ])
  })

  it('skips hidden, archived and dependency folders', async () => {
    addSkill('skills/.hidden/secret')
    addSkill('skills/_archive/old')
    addSkill('skills/node_modules/package')
    addSkill('skills/seo')

    const skills = await findSkills(
      { dir: join(hubDir, 'skills'), origin: { kind: 'local' } },
      logger,
    )

    expect(skills.map((skill) => skill.name)).toEqual(['seo'])
  })

  it('does not look inside a skill or deeper than four levels', async () => {
    addSkill('skills/seo')
    addSkill('skills/seo/examples/inner')
    addSkill('skills/a/b/c/deep')
    addSkill('skills/a/b/c/d/too-deep')

    const skills = await findSkills(
      { dir: join(hubDir, 'skills'), origin: { kind: 'local' } },
      logger,
    )

    expect(skills.map((skill) => skill.name)).toEqual(['deep', 'seo'])
  })

  it('keeps the skill when its frontmatter is broken', async () => {
    addSkill('skills/seo', '---\ndescription: [unclosed\n---\n')

    const skills = await findSkills(
      { dir: join(hubDir, 'skills'), origin: { kind: 'local' } },
      logger,
    )

    expect(skills.map((skill) => skill.description)).toEqual([undefined])
    expect(warnings()[0]).toContain('cannot read frontmatter')
  })

  it('warns about a missing skill folder instead of failing', async () => {
    const skills = await findSkills(
      { dir: join(hubDir, 'missing'), origin: { kind: 'local' } },
      logger,
    )

    expect(skills).toEqual([])
    expect(warnings()[0]).toContain('not found')
  })
})

describe('findLocalSkills', () => {
  it('lets the first folder win when two skills share a name', async () => {
    const mainSeo = addSkill('skills/seo')
    addSkill('extra/seo')
    addSkill('extra/humanizer')

    const skills = await findLocalSkills(hubDir, ['skills', 'extra'], environment, logger)

    expect(skills.map((skill) => skill.name)).toEqual(['seo', 'humanizer'])
    expect(skills[0]?.dir).toBe(mainSeo)
    expect(warnings()).toEqual([
      `skill "seo" in ${join(hubDir, 'extra', 'seo')} ignored: ${mainSeo} is used`,
    ])
  })
})
