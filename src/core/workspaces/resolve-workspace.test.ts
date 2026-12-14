import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { HubError } from '../../platform/errors'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext, createTestLogger, type TestLogger } from '../../testing/test-context'
import type { HubContext } from '../context'
import type { Skill } from '../skills/skill'
import { resolveWorkspace } from './resolve-workspace'

const tempDir = useTempDir('workspaces')
let hubDir: string
let testLogger: TestLogger
let context: HubContext
let hubSkills: Skill[]

function skill(name: string): Skill {
  return { name, dir: join(hubDir, 'skills', name), origin: { kind: 'local' } }
}

beforeEach(() => {
  hubDir = tempDir()
  mkdirSync(join(hubDir, 'instructions'))
  writeFileSync(join(hubDir, 'instructions', 'AGENTS.md'), '# base')
  writeFileSync(join(hubDir, 'instructions', 'work.md'), '# work')
  testLogger = createTestLogger()
  context = createTestContext(hubDir, testLogger)
  hubSkills = [skill('seo'), skill('git-commit'), skill('humanizer')]
})

describe('resolveWorkspace', () => {
  it('keeps instruction order, resolves paths against the hub and reads the text', async () => {
    const workspace = await resolveWorkspace(
      'work',
      { instructions: ['instructions/AGENTS.md', 'instructions/work.md'], skills: '*' },
      hubSkills,
      context,
    )

    expect(workspace.instructions).toEqual([
      { path: join(hubDir, 'instructions', 'AGENTS.md'), content: '# base' },
      { path: join(hubDir, 'instructions', 'work.md'), content: '# work' },
    ])
    expect(workspace.skills.map((item) => item.name)).toEqual(['seo', 'git-commit', 'humanizer'])
  })

  it('picks listed skills in the listed order', async () => {
    const workspace = await resolveWorkspace(
      'client',
      { instructions: [], skills: ['humanizer', 'seo'] },
      hubSkills,
      context,
    )

    expect(workspace.skills.map((item) => item.name)).toEqual(['humanizer', 'seo'])
  })

  it('excludes skills and warns about unknown names', async () => {
    const workspace = await resolveWorkspace(
      'work',
      { instructions: [], skills: { exclude: ['humanizer', 'typo'] } },
      hubSkills,
      context,
    )

    expect(workspace.skills.map((item) => item.name)).toEqual(['seo', 'git-commit'])
    expect(testLogger.messages('warn')).toContain('workspace "work" excludes unknown skill "typo"')
  })

  it('fails when a listed skill does not exist', async () => {
    const error = await resolveWorkspace(
      'client',
      { instructions: [], skills: ['missing'] },
      hubSkills,
      context,
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(HubError)
    expect((error as HubError).code).toBe('SKILL_NOT_FOUND')
  })

  it('fails when an instruction file does not exist', async () => {
    const error = await resolveWorkspace(
      'work',
      { instructions: ['instructions/missing.md'], skills: '*' },
      hubSkills,
      context,
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(HubError)
    expect((error as HubError).code).toBe('INSTRUCTION_NOT_FOUND')
  })
})
