import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { LOCAL_CONFIG_FILE, loadHubConfig, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { importAgents } from '../import/import-agents'
import { SKILL_BUILT_INTO_AGENT } from '../sync/prepare-targets'
import { syncHub } from '../sync/sync-hub'
import { findAgentSkills } from './agent-skills'

const tempDir = useTempDir('agent-skills')
let hubDir: string
let codexHome: string
let claudeHome: string
let context: HubContext

function writeSkill(dir: string, text: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), text)
}

beforeEach(() => {
  hubDir = join(tempDir(), 'hub')
  codexHome = join(tempDir(), 'codex')
  claudeHome = join(tempDir(), 'claude')

  mkdirSync(join(hubDir, 'skills'), { recursive: true })
  writeFileSync(join(hubDir, SHARED_CONFIG_FILE), 'version: 1\nworkspaces:\n  personal: {}\n')
  writeFileSync(
    join(hubDir, LOCAL_CONFIG_FILE),
    `targets:
  - { agent: codex, workspace: personal, home: ${JSON.stringify(codexHome)} }
  - { agent: claude-code, workspace: personal, home: ${JSON.stringify(claudeHome)} }
`,
  )

  writeSkill(join(codexHome, 'skills', '.system', 'imagegen'), '---\ndescription: Images\n---\n')
  writeSkill(join(claudeHome, 'skills', 'synced', 'account-1', 'pdf'), '# pdf')
  writeSkill(join(claudeHome, 'skills', 'notes'), '# notes')

  context = createTestContext(hubDir)
})

it('lists the skills each agent keeps for itself, but not the user ones', async () => {
  const skills = await findAgentSkills(context, await loadHubConfig(context))

  expect(
    skills.map(({ targetId, name, description }) => ({ targetId, name, description })),
  ).toEqual([
    { targetId: 'codex', name: 'imagegen', description: 'Images' },
    { targetId: 'claude-code', name: 'pdf', description: undefined },
  ])
})

it('leaves agent skills out of import', async () => {
  const plan = await importAgents(context, { dryRun: true, targetIds: [], now: new Date() })

  const names = plan.items.flatMap((item) => (item.kind === 'skill' ? [item.name] : []))
  expect(names).toEqual(['notes'])
})

it('leaves a hub skill out of the agent that ships one with the same name', async () => {
  writeSkill(join(hubDir, 'skills', 'imagegen'), '# my imagegen')

  const { targets: outcomes } = await syncHub(context, {
    dryRun: false,
    targetIds: [],
    now: new Date(),
  })

  expect(existsSync(join(claudeHome, 'skills', 'imagegen', 'SKILL.md'))).toBe(true)
  expect(existsSync(join(codexHome, 'skills', 'imagegen'))).toBe(false)
  const codex = outcomes.find(
    (outcome) => outcome.kind === 'applied' && outcome.plan.targetId === 'codex',
  )
  expect(codex?.kind === 'applied' ? codex.notices.map((notice) => notice.code) : []).toContain(
    SKILL_BUILT_INTO_AGENT,
  )
})
