import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { inspectPath } from '../../platform/links/inspect'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { LOCAL_CONFIG_FILE, loadHubConfig, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { importAgents } from '../import/import-agents'
import { findAgentSkills, shareAgentSkill } from './agent-skills'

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
  const plan = await importAgents(context, { dryRun: true, targetIds: [] })

  const names = plan.items.flatMap((item) => (item.kind === 'skill' ? [item.name] : []))
  expect(names).toEqual(['notes'])
})

it('copies a shared agent skill into the hub and links it into every agent', async () => {
  const result = await shareAgentSkill(context, { name: 'imagegen', now: new Date() })

  expect(result.from).toBe('codex')
  expect(readFileSync(join(hubDir, 'skills', 'imagegen', 'SKILL.md'), 'utf8')).toContain('Images')
  expect((await inspectPath(join(claudeHome, 'skills', 'imagegen'))).kind).toBe('link')
  // The agent's own copy is not touched.
  expect(existsSync(join(codexHome, 'skills', '.system', 'imagegen', 'SKILL.md'))).toBe(true)
})

it('refuses to share over a hub skill or an unknown name', async () => {
  writeSkill(join(hubDir, 'skills', 'pdf'), '# my pdf')

  await expect(shareAgentSkill(context, { name: 'pdf', now: new Date() })).rejects.toMatchObject({
    code: 'SKILL_EXISTS',
  })
  await expect(
    shareAgentSkill(context, { name: 'pdf', from: 'codex', now: new Date() }),
  ).rejects.toMatchObject({ code: 'AGENT_SKILL_UNKNOWN' })
})

it('asks for --from when several agents have the skill', async () => {
  writeSkill(join(claudeHome, 'skills', 'synced', 'account-1', 'imagegen'), '# other')

  await expect(
    shareAgentSkill(context, { name: 'imagegen', now: new Date() }),
  ).rejects.toMatchObject({ code: 'AGENT_SKILL_AMBIGUOUS' })

  const result = await shareAgentSkill(context, {
    name: 'imagegen',
    from: 'claude-code',
    now: new Date(),
  })
  expect(result.from).toBe('claude-code')
})
