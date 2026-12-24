import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import {
  createTwoAgentHub,
  type TwoAgentHub,
  writeHubConfig,
  writeSkill,
} from '../../testing/two-agent-hub'
import type { HubContext } from '../context'
import { syncHub } from '../sync/sync-hub'
import { getSkills } from './manage-skills'
import { findSkillLibrary } from './skill-library'

const tempDir = useTempDir('skill-library')
let hub: TwoAgentHub
let claudeSkills: string
let codexSkills: string
let context: HubContext

beforeEach(() => {
  hub = createTwoAgentHub(tempDir())
  claudeSkills = join(hub.claudeHome, 'skills')
  codexSkills = join(hub.codexHome, 'skills')
  context = createTestContext(hub.hubDir)
})

describe('skill library', () => {
  it('calls a hub skill shared before and after sync, also when an agent has the same folder', async () => {
    writeSkill(join(codexSkills, 'seo'), '# seo')

    expect(await describeLibrary()).toEqual({ seo: 'shared' })
    await sync()
    expect(await describeLibrary()).toEqual({ seo: 'shared' })
  })

  it('shows a skill that waits for the next sync, and then as shared', async () => {
    writeSkill(join(codexSkills, 'pdf'), '# pdf')

    expect(await describeLibrary()).toEqual({ seo: 'shared', pdf: 'agent-only, codex: new' })
    await sync()
    expect(await describeLibrary()).toEqual({ seo: 'shared', pdf: 'shared' })
  })

  it('says why a skill stays with its agent', async () => {
    writeHubConfig(hub.hubDir, 'personal: { skills: { exclude: [private] } }')
    writeSkill(join(codexSkills, 'cloned'), '# cloned')
    mkdirSync(join(codexSkills, 'cloned', '.git'))
    writeSkill(join(codexSkills, 'secret'), '# secret')
    writeFileSync(join(codexSkills, 'secret', '.env'), 'TOKEN=1')
    writeSkill(join(tempDir(), 'installer'), '# linked')
    symlinkSync(join(tempDir(), 'installer'), join(codexSkills, 'linked'), 'junction')
    symlinkSync(join(tempDir(), 'missing'), join(codexSkills, 'lost'), 'junction')
    writeSkill(join(codexSkills, 'private'), '# private')

    const expected = {
      seo: 'shared',
      cloned: 'agent-only, codex: git-clone',
      linked: 'agent-only, codex: link',
      lost: 'agent-only, codex: broken-link',
      private: 'agent-only, codex: excluded',
      secret: 'agent-only, codex: secrets',
    }
    expect(await describeLibrary()).toEqual(expected)
    await sync()
    expect(await describeLibrary()).toEqual(expected)
  })

  it('is not confused by a link to a file', async () => {
    writeSkill(join(codexSkills, 'pdf'), '# pdf')
    writeFileSync(join(tempDir(), 'notes.md'), 'notes')
    symlinkSync(join(tempDir(), 'notes.md'), join(codexSkills, 'notes'), 'junction')

    expect((await describeLibrary()).pdf).toBe('agent-only, codex: new')
  })

  it('says that collecting is off', async () => {
    writeHubConfig(hub.hubDir, 'personal: {}', 'sync: { collect: false }')
    writeSkill(join(codexSkills, 'pdf'), '# pdf')

    expect((await describeLibrary()).pdf).toBe('agent-only, codex: collect-off')
  })

  it('finds different content under one name, with and without a hub skill', async () => {
    writeSkill(join(codexSkills, 'seo'), '# my seo')
    writeSkill(join(claudeSkills, 'pdf'), '# pdf from claude')
    writeSkill(join(codexSkills, 'pdf'), '# pdf from codex')

    const expected = {
      seo: 'different-content, codex: different-content',
      pdf: 'different-content, claude-code: different-content, codex: different-content',
    }
    expect(await describeLibrary()).toEqual(expected)
    await sync()
    expect(await describeLibrary()).toEqual(expected)
  })

  it('notices a folder the user put in place of the hub link', async () => {
    await sync()
    rmSync(join(codexSkills, 'seo'), { recursive: true })
    writeSkill(join(codexSkills, 'seo'), '# installed over the link')

    expect(await describeLibrary()).toEqual({ seo: 'different-content, codex: different-content' })
  })

  it('keeps a disabled skill visible and tells who still has a folder', async () => {
    writeHubConfig(hub.hubDir, 'personal: { skills: { exclude: [seo] } }')
    writeSkill(join(codexSkills, 'seo'), '# seo')

    expect(await describeLibrary()).toEqual({ seo: 'disabled, codex: own-copy' })
  })

  it('names the agent that uses its built-in version of a shared skill', async () => {
    writeSkill(join(codexSkills, '.system', 'seo'), '# shipped')

    expect(await describeLibrary()).toEqual({ seo: 'shared, codex: built-in' })
  })
})

async function describeLibrary(): Promise<Record<string, string>> {
  const library = await findSkillLibrary(context, await getSkills(context))
  const described = library.map(({ name, group, copies }) => {
    const reasons = copies.map(({ targetId, reason }) => `${targetId}: ${reason}`)
    return [name, [group, ...reasons].join(', ')]
  })

  return Object.fromEntries(described)
}

async function sync(): Promise<void> {
  await syncHub(context, { dryRun: false, targetIds: [], now: new Date() })
}
