import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLogger, createMemorySink } from '../platform/log/logger'
import { HubError } from './errors'
import type { Skill } from './skills/find-skills'
import { resolveWorkspace, type WorkspaceContext } from './workspaces'

let hubDir: string
let context: WorkspaceContext
const memory = createMemorySink()

function skill(name: string): Skill {
  return { name, dir: join(hubDir, 'skills', name), origin: { kind: 'local' } }
}

beforeEach(() => {
  hubDir = mkdtempSync(join(tmpdir(), 'agents-hub-workspaces-'))
  mkdirSync(join(hubDir, 'instructions'))
  writeFileSync(join(hubDir, 'instructions', 'AGENTS.md'), '# base')
  writeFileSync(join(hubDir, 'instructions', 'work.md'), '# work')
  memory.records.length = 0
  context = {
    hubDir,
    skills: [skill('seo'), skill('git-commit'), skill('humanizer')],
    environment: { homeDir: tmpdir(), env: {} },
    logger: createLogger({ scope: 'test', sinks: [memory.sink] }),
  }
})

afterEach(() => {
  rmSync(hubDir, { recursive: true, force: true })
})

describe('resolveWorkspace', () => {
  it('keeps instruction order and resolves paths against the hub', async () => {
    const workspace = await resolveWorkspace(
      'work',
      { instructions: ['instructions/AGENTS.md', 'instructions/work.md'], skills: '*' },
      context,
    )

    expect(workspace.instructions).toEqual([
      join(hubDir, 'instructions', 'AGENTS.md'),
      join(hubDir, 'instructions', 'work.md'),
    ])
    expect(workspace.skills.map((item) => item.name)).toEqual(['seo', 'git-commit', 'humanizer'])
  })

  it('picks listed skills in the listed order', async () => {
    const workspace = await resolveWorkspace(
      'client',
      { instructions: [], skills: ['humanizer', 'seo'] },
      context,
    )

    expect(workspace.skills.map((item) => item.name)).toEqual(['humanizer', 'seo'])
  })

  it('excludes skills and warns about unknown names', async () => {
    const workspace = await resolveWorkspace(
      'work',
      { instructions: [], skills: { exclude: ['humanizer', 'typo'] } },
      context,
    )

    expect(workspace.skills.map((item) => item.name)).toEqual(['seo', 'git-commit'])
    expect(memory.records.map((record) => record.message)).toContain(
      'workspace "work" excludes unknown skill "typo"',
    )
  })

  it('fails when a listed skill does not exist', async () => {
    const error = await resolveWorkspace(
      'client',
      { instructions: [], skills: ['missing'] },
      context,
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(HubError)
    expect((error as HubError).code).toBe('SKILL_NOT_FOUND')
  })

  it('fails when an instruction file does not exist', async () => {
    const error = await resolveWorkspace(
      'work',
      { instructions: ['instructions/missing.md'], skills: '*' },
      context,
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(HubError)
    expect((error as HubError).code).toBe('INSTRUCTION_NOT_FOUND')
  })
})
