import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspectPath } from '../../platform/links/inspect'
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
import { findSkillChoices, keepSkill } from './keep-skill'

const tempDir = useTempDir('keep-skill')
const now = new Date('2026-12-24T10:00:00Z')
let hub: TwoAgentHub
let context: HubContext

beforeEach(() => {
  hub = createTwoAgentHub(tempDir())
  context = createTestContext(hub.hubDir)
})

describe('a skill that differs from the hub', () => {
  beforeEach(async () => {
    writeSkill(join(hub.codexHome, 'skills', 'seo'), '# seo from codex')
    await sync()
  })

  it('offers every content with its owners', async () => {
    const choices = await findSkillChoices(context, undefined, 'seo')

    expect(choices.map(({ from, owners }) => ({ from, owners }))).toEqual([
      { from: 'hub', owners: ['hub'] },
      { from: 'codex', owners: ['codex'] },
    ])
  })

  it('keeps the content of the hub', async () => {
    await keep('seo', 'hub')

    await expectSharedByAll('seo', '# seo')
    expect(readBackup('codex', 'seo')).toBe('# seo from codex')
  })

  it('keeps the content of an agent and backs up the one of the hub', async () => {
    await keep('seo', 'codex')

    await expectSharedByAll('seo', '# seo from codex')
    expect(readBackup('hub', 'seo')).toBe('# seo')
  })

  it('refuses an owner without the skill and changes nothing', async () => {
    await expect(keep('seo', 'claude-code')).rejects.toMatchObject({
      code: 'SKILL_CHOICE_UNKNOWN',
      details: { known: ['hub', 'codex'] },
    })

    expect(readSkill(hub.codexHome, 'seo')).toBe('# seo from codex')
    expect(readSkill(hub.hubDir, 'seo')).toBe('# seo')
  })
})

describe('a skill only agents have', () => {
  beforeEach(() => {
    writeSkill(join(hub.claudeHome, 'skills', 'pdf'), '# pdf from claude')
    writeSkill(join(hub.codexHome, 'skills', 'pdf'), '# pdf from codex')
  })

  it('puts the chosen content into the hub and links it everywhere', async () => {
    await keep('pdf', 'codex')

    await expectSharedByAll('pdf', '# pdf from codex')
    expect(readBackup('claude-code', 'pdf')).toBe('# pdf from claude')
    expect(readBackup('codex', 'pdf')).toBe('# pdf from codex')
  })

  it('adds the name to an explicit skill list', async () => {
    writeHubConfig(hub.hubDir, 'personal: { skills: [seo] }')

    await keep('pdf', 'codex')

    expect((await loadHubConfig(context)).workspaces.personal?.skills).toEqual(['seo', 'pdf'])
  })

  it('cannot choose the hub, which does not have it', async () => {
    await expect(keep('pdf', 'hub')).rejects.toMatchObject({ code: 'SKILL_CHOICE_UNKNOWN' })
  })
})

it('links again a folder the user put in place of the hub link, also with the same content', async () => {
  await sync()
  rmSync(join(hub.codexHome, 'skills', 'seo'), { recursive: true })
  writeSkill(join(hub.codexHome, 'skills', 'seo'), '# seo')

  await keep('seo', 'hub')

  await expectSharedByAll('seo', '# seo')
})

it('leaves folders with secrets out of the choice', async () => {
  writeSkill(join(hub.codexHome, 'skills', 'seo'), '# seo from codex')
  writeSkill(join(hub.claudeHome, 'skills', 'seo'), '# secret')
  writeFileSync(join(hub.claudeHome, 'skills', 'seo', '.env'), 'TOKEN=1')

  await expect(keep('seo', 'claude-code')).rejects.toMatchObject({ code: 'SKILL_CHOICE_UNKNOWN' })
  await keep('seo', 'codex')

  expect(existsSync(join(hub.claudeHome, 'skills', 'seo', '.env'))).toBe(true)
  expect(existsSync(join(hub.hubDir, 'skills', 'seo', '.env'))).toBe(false)
})

it('says when there is nothing to choose from', async () => {
  await expect(keep('seo', 'hub')).rejects.toMatchObject({ code: 'SKILL_NOTHING_TO_CHOOSE' })
  await expect(keep('missing', 'hub')).rejects.toMatchObject({ code: 'SKILL_UNKNOWN' })
})

it(
  'puts the chosen content next to a repository, which stays as it is',
  async () => {
    const repo = join(tempDir(), 'repo')
    await createSkillRepo(repo)
    await commitSkills(repo, { alpha: '# alpha' })
    writeHubConfig(
      hub.hubDir,
      'personal: {}',
      `sources:\n  remote:\n    - { git: ${JSON.stringify(repo)}, path: skills }`,
    )
    writeSkill(join(hub.codexHome, 'skills', 'alpha'), '# my alpha')
    await sync()

    await keep('alpha', 'codex')

    await expectSharedByAll('alpha', '# my alpha')
    expect((await loadHubConfig(context)).sources.remote).toHaveLength(1)
  },
  GIT_TEST_TIMEOUT,
)

function keep(name: string, from: string) {
  return keepSkill(context, undefined, name, from, now)
}

async function sync(): Promise<void> {
  await syncHub(context, { dryRun: false, targetIds: [], now })
}

async function expectSharedByAll(name: string, text: string): Promise<void> {
  for (const home of [hub.claudeHome, hub.codexHome]) {
    expect(await inspectPath(join(home, 'skills', name))).toMatchObject({ kind: 'link' })
    expect(readSkill(home, name)).toBe(text)
  }
}

function readSkill(dir: string, name: string): string {
  return readFileSync(join(dir, 'skills', name, 'SKILL.md'), 'utf8')
}

function readBackup(owner: string, name: string): string {
  return readSkill(join(hub.hubDir, BACKUPS_DIR, getBackupRunName(now), owner), name)
}
