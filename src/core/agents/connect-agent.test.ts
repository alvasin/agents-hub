import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspectPath } from '../../platform/links/inspect'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { writeHubConfig, writeSkill } from '../../testing/two-agent-hub'
import { loadHubConfig, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { ejectAgents } from '../eject/eject-agents'
import { createGitRepository } from '../init/git-repository'
import { saveMachineSettings } from '../machine-settings'
import { syncHub } from '../sync/sync-hub'
import { connectAgent, planConnection } from './connect-agent'
import { listAgents } from './list-agents'

const tempDir = useTempDir('connect-agent')
const now = new Date('2026-12-24T10:00:00Z')
let hubDir: string
let claudeHome: string
let codexHome: string
let context: HubContext

// Claude Code is connected; Codex was installed later and has its own files.
beforeEach(async () => {
  hubDir = join(tempDir(), 'hub')
  claudeHome = join(tempDir(), '.claude')
  codexHome = join(tempDir(), '.codex')
  const base = createTestContext(hubDir)
  context = { ...base, environment: { ...base.environment, homeDir: tempDir(), env: {} } }

  mkdirSync(claudeHome)
  mkdirSync(join(hubDir, 'instructions'), { recursive: true })
  writeFileSync(join(hubDir, 'instructions', 'AGENTS.md'), '# Shared rules\n')
  writeSkill(join(hubDir, 'skills', 'seo'), '# seo')
  writeSkill(join(hubDir, 'skills', 'review'), '# review')
  writeHubConfig(
    hubDir,
    'personal: { instructions: [instructions/AGENTS.md] }',
    'targets:\n  - { agent: claude-code, workspace: personal }',
  )
  await syncHub(context, { dryRun: false, targetIds: [], now })

  writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf')
  writeSkill(join(codexHome, 'skills', 'review'), '# review from codex')
  writeSkill(join(codexHome, 'skills', 'secret'), '# secret')
  writeFileSync(join(codexHome, 'skills', 'secret', '.env'), 'TOKEN=1')
  writeFileSync(join(codexHome, 'AGENTS.md'), '# Codex rules\n')
})

it('lists connected agents and those found on this computer', async () => {
  mkdirSync(join(tempDir(), '.config', 'opencode'), { recursive: true })

  const { connected, available } = await listAgents(context)

  expect(connected).toEqual([{ targetId: 'claude-code', home: claudeHome, isInstalled: true }])
  expect(available.map(({ id, readsSkillsOf }) => ({ id, readsSkillsOf }))).toEqual([
    { id: 'codex', readsSkillsOf: [] },
    { id: 'opencode', readsSkillsOf: ['claude-code'] },
  ])
})

it('plans what changes without changing anything', async () => {
  const config = readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')

  const plan = await planConnection(context, 'codex', 'personal')

  expect(plan).toMatchObject({
    receivedCount: 1,
    sharedNames: ['pdf'],
    leftSkills: [{ name: 'secret', reason: 'secrets' }],
  })
  expect(
    plan.questions.map(({ name, choices }) => [name, choices.map((item) => item.from)]),
  ).toEqual([['review', ['hub', 'codex']]])
  expect(plan.instructions.items).toMatchObject([{ kind: 'instructions', isNew: true }])
  expect(readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')).toBe(config)
  expect(existsSync(join(hubDir, 'skills', 'pdf'))).toBe(false)
})

describe('connecting', () => {
  it('shares skills and instructions both ways and keeps the chosen content', async () => {
    await connect('codex')

    for (const home of [claudeHome, codexHome]) {
      for (const name of ['seo', 'pdf', 'review']) {
        expect(await inspectPath(join(home, 'skills', name))).toMatchObject({ kind: 'link' })
      }
      expect(readSkill(home, 'review')).toBe('# review from codex')
    }
    const codexInstructions = readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')
    expect(codexInstructions).toContain('# Shared rules')
    expect(codexInstructions).toContain('# Codex rules')
    expect(existsSync(join(codexHome, 'skills', 'secret', '.env'))).toBe(true)
    expect(existsSync(join(hubDir, 'skills', 'secret'))).toBe(false)
  })

  it('can be repeated after a failed step', async () => {
    await expect(connect('nobody')).rejects.toMatchObject({ name: 'HubError' })
    expect((await loadHubConfig(context)).targets.map((target) => target.id)).toEqual([
      'claude-code',
    ])

    await connect('codex')

    expect(readSkill(claudeHome, 'review')).toBe('# review from codex')
    const instructions = readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')
    expect(instructions.split('# Codex rules')).toHaveLength(2)
  })

  it('refuses an agent that is already connected', async () => {
    await expect(planConnection(context, 'claude-code', 'personal')).rejects.toMatchObject({
      code: 'CONFIG_DUPLICATE_TARGET',
    })
  })

  it('leaves new skills with the agent when collecting is off', async () => {
    const path = join(hubDir, SHARED_CONFIG_FILE)
    writeFileSync(path, `${readFileSync(path, 'utf8')}sync: { collect: false }\n`)

    const plan = await planConnection(context, 'codex', 'personal')
    await connect('hub')

    expect(plan.leftSkills).toContainEqual({ name: 'pdf', reason: 'collect-off' })
    expect(existsSync(join(hubDir, 'skills', 'pdf'))).toBe(false)
    expect(readSkill(codexHome, 'pdf')).toBe('# pdf')
  })

  it('connects again after a disconnection without questions or repeated instructions', async () => {
    await connect('hub')
    await ejectAgents(context, { dryRun: false, targetIds: ['codex'] })
    expect((await loadHubConfig(context)).targets.map((target) => target.id)).toEqual([
      'claude-code',
    ])

    const plan = await planConnection(context, 'codex', 'personal')
    await connect()

    expect(plan.questions).toEqual([])
    expect(plan.instructions.items.filter((item) => item.isNew)).toEqual([])
    const instructions = readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')
    expect(instructions.split('# Codex rules')).toHaveLength(2)
  })

  it('installs the git hooks again when the first agent is connected', async () => {
    await createGitRepository(hubDir)
    await ejectAgents(context, { dryRun: false, targetIds: ['claude-code'] })

    await connect('hub')

    expect(existsSync(join(hubDir, '.git', 'hooks', 'post-merge'))).toBe(true)
  })

  it('installs no git hooks when autosync is off on this computer', async () => {
    await createGitRepository(hubDir)
    await saveMachineSettings({ isDebug: false, isAutosyncOn: false }, context)

    await connect('hub')

    expect(existsSync(join(hubDir, '.git', 'hooks', 'post-merge'))).toBe(false)
  })
})

function connect(reviewFrom?: string) {
  const keptSkills = new Map(reviewFrom === undefined ? [] : [['review', reviewFrom]])

  return connectAgent(context, { agentId: 'codex', workspace: 'personal', keptSkills, now })
}

function readSkill(home: string, name: string): string {
  return readFileSync(join(home, 'skills', name, 'SKILL.md'), 'utf8')
}
