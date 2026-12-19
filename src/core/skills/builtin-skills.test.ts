import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext, createTestLogger } from '../../testing/test-context'
import { setBuiltinSkills } from '../config/edit-config'
import { SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { BUILTIN_SKILLS_DIR, findBuiltinSkills, restoreBuiltinSkills } from './builtin-skills'

const tempDir = useTempDir('builtin-skills')
let context: HubContext
let copyFile: string

beforeEach(() => {
  const hubDir = join(tempDir(), 'hub')
  mkdirSync(hubDir)
  context = createTestContext(hubDir)
  copyFile = join(hubDir, BUILTIN_SKILLS_DIR, 'agents-hub', 'SKILL.md')
})

describe('builtin skills', () => {
  it('finds a shipped skill at its place in the hub without writing anything', async () => {
    const skills = await findBuiltinSkills(['agents-hub'], context, createTestLogger().logger)

    expect(skills).toMatchObject([
      {
        name: 'agents-hub',
        origin: { kind: 'builtin' },
        dir: join(context.hubDir, BUILTIN_SKILLS_DIR, 'agents-hub'),
      },
    ])
    expect(() => readFileSync(copyFile)).toThrow()
  })

  it('warns about a name this version does not ship', async () => {
    const testLogger = createTestLogger()

    const skills = await findBuiltinSkills(['unknown'], context, testLogger.logger)

    expect(skills).toEqual([])
    expect(testLogger.messages('warn')).toEqual([
      'built-in skill "unknown" does not exist in this version of agents-hub',
    ])
  })

  it('puts the shipped copy back when the hub copy is missing or edited', async () => {
    await restoreBuiltinSkills(['agents-hub'], context)
    const shipped = readFileSync(copyFile, 'utf8')
    writeFileSync(copyFile, 'edited')

    await restoreBuiltinSkills(['agents-hub'], context)

    expect(readFileSync(copyFile, 'utf8')).toBe(shipped)
    expect(shipped).toContain('name: agents-hub')
  })

  it('drops the builtin key from the config when the last skill goes', async () => {
    const configFile = join(context.hubDir, SHARED_CONFIG_FILE)
    writeFileSync(configFile, 'version: 1\nworkspaces: {}\n')

    await setBuiltinSkills(context, ['agents-hub'])
    expect(readFileSync(configFile, 'utf8')).toContain('builtin: [ agents-hub ]')

    await setBuiltinSkills(context, [])
    expect(readFileSync(configFile, 'utf8')).not.toContain('builtin')
  })
})
