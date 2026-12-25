import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { commitSkills, createSkillRepo, GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import {
  createTwoAgentHub,
  type TwoAgentHub,
  writeHubConfig,
  writeSkill,
} from '../../testing/two-agent-hub'
import { loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { BACKUPS_DIR, getBackupRunName } from '../state/backup'
import { syncHub } from '../sync/sync-hub'
import { removeSkill } from './remove-skill'

const tempDir = useTempDir('remove-skill')
const now = new Date('2026-12-24T10:00:00Z')
const syncOptions = { dryRun: false, targetIds: [], now }
let hub: TwoAgentHub
let context: HubContext

beforeEach(() => {
  hub = createTwoAgentHub(tempDir())
  context = createTestContext(hub.hubDir)
})

describe('removing a local skill', () => {
  it('needs a confirmation and changes nothing without it', async () => {
    await expect(remove('seo', { isConfirmed: false })).rejects.toMatchObject({
      code: 'SKILL_CONFIRM',
    })

    expect(existsSync(join(hub.hubDir, 'skills', 'seo'))).toBe(true)
  })

  it('moves the hub folder to backups and unlinks it everywhere', async () => {
    await syncHub(context, syncOptions)

    await remove('seo')

    expectGoneEverywhere('seo')
    expect(readBackup('hub', 'seo')).toBe('# seo')
  })

  it('takes different folders of the agents too, so the next sync does not bring them back', async () => {
    const codexFolder = join(hub.codexHome, 'skills', 'seo')
    writeSkill(codexFolder, '# my own seo')
    await syncHub(context, syncOptions)

    const removal = await remove('seo')
    await syncHub(context, syncOptions)

    expect(removal.backups.map((backup) => backup.targetId)).toEqual(['codex', undefined])
    expectGoneEverywhere('seo')
    expect(readBackup('codex', 'seo')).toBe('# my own seo')
  })

  it('takes a folder the user put in place of the hub link', async () => {
    await syncHub(context, syncOptions)
    const codexFolder = join(hub.codexHome, 'skills', 'seo')
    rmSync(codexFolder, { recursive: true })
    writeSkill(codexFolder, '# installed over the link')

    await remove('seo')
    await syncHub(context, syncOptions)

    expectGoneEverywhere('seo')
    expect(readBackup('codex', 'seo')).toBe('# installed over the link')
  })

  it('leaves links and folders with secrets to the agent and reports them', async () => {
    const linkedDir = join(tempDir(), 'elsewhere')
    writeSkill(linkedDir, '# linked')
    writeSkill(join(hub.claudeHome, 'skills', 'seo'), '# secret')
    writeFileSync(join(hub.claudeHome, 'skills', 'seo', '.env'), 'TOKEN=1')
    writeSkill(join(hub.codexHome, 'skills', 'other'), '# other')
    symlinkSync(linkedDir, join(hub.codexHome, 'skills', 'seo'), 'junction')

    const removal = await remove('seo')

    expect(removal.leftFolders.map(({ targetId, handsOff }) => [targetId, handsOff])).toEqual([
      ['claude-code', 'secrets'],
      ['codex', 'link'],
    ])
    expect(existsSync(join(hub.claudeHome, 'skills', 'seo', '.env'))).toBe(true)
    expect(readFileSync(join(linkedDir, 'SKILL.md'), 'utf8')).toBe('# linked')
  })

  it('drops the name from an explicit skill list, so that sync goes on', async () => {
    writeSkill(join(hub.hubDir, 'skills', 'pdf'), '# pdf')
    writeHubConfig(hub.hubDir, 'personal: { skills: [seo, pdf] }')

    await remove('seo')

    expect((await loadHubConfig(context)).workspaces.personal?.skills).toEqual(['pdf'])
    expect(existsSync(join(hub.codexHome, 'skills', 'pdf'))).toBe(true)
  })
})

describe('removing a skill of a repository', () => {
  it(
    'narrows an unfiltered source to its remaining skills without asking',
    async () => {
      await connectRepository({ alpha: '# alpha', beta: '# beta' })
      await syncHub(context, syncOptions)

      await remove('alpha', { isConfirmed: false })

      expect((await loadHubConfig(context)).sources.remote[0]?.skills).toEqual(['beta'])
    },
    GIT_TEST_TIMEOUT,
  )

  it(
    'asks when an agent has its own folder with this name',
    async () => {
      await connectRepository({ alpha: '# alpha', beta: '# beta' })
      writeSkill(join(hub.codexHome, 'skills', 'alpha'), '# my alpha')
      await syncHub(context, syncOptions)

      await expect(remove('alpha', { isConfirmed: false })).rejects.toMatchObject({
        code: 'SKILL_CONFIRM',
        details: { targetIds: ['codex'] },
      })
      await remove('alpha')

      expectGoneEverywhere('alpha')
    },
    GIT_TEST_TIMEOUT,
  )

  it(
    'refuses to remove the only skill and touches no agent',
    async () => {
      await connectRepository({ alpha: '# alpha' })
      const codexFolder = join(hub.codexHome, 'skills', 'alpha')
      writeSkill(codexFolder, '# my alpha')
      await syncHub(context, syncOptions)

      await expect(remove('alpha')).rejects.toMatchObject({ code: 'SKILL_SOURCE_EMPTY' })

      expect(existsSync(codexFolder)).toBe(true)
    },
    GIT_TEST_TIMEOUT,
  )
})

function remove(name: string, options = { isConfirmed: true }) {
  return removeSkill(context, undefined, name, now, options)
}

async function connectRepository(skills: Record<string, string>): Promise<void> {
  const repo = join(tempDir(), 'repo')
  await createSkillRepo(repo)
  await commitSkills(repo, skills)
  writeHubConfig(
    hub.hubDir,
    'personal: {}',
    `sources:\n  remote:\n    - { git: ${JSON.stringify(repo)}, path: skills }`,
  )
}

function expectGoneEverywhere(name: string): void {
  for (const dir of [hub.hubDir, hub.claudeHome, hub.codexHome]) {
    expect(existsSync(join(dir, 'skills', name))).toBe(false)
  }
}

function readBackup(owner: string, name: string): string {
  const runDir = join(hub.hubDir, BACKUPS_DIR, getBackupRunName(now))

  return readFileSync(join(runDir, owner, 'skills', name, 'SKILL.md'), 'utf8')
}
