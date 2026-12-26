import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspectPath } from '../../platform/links/inspect'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { createTwoAgentHub, writeHubConfig, writeSkill } from '../../testing/two-agent-hub'
import { SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { BACKUPS_DIR, getBackupRunName } from '../state/backup'
import { type SyncOptions, syncHub, type TargetOutcome } from './sync-hub'

const tempDir = useTempDir('collect-skills')
const options: SyncOptions = { dryRun: false, targetIds: [], now: new Date('2026-12-24T10:00:00Z') }
let hubDir: string
let claudeHome: string
let codexHome: string
let context: HubContext

beforeEach(() => {
  ;({ hubDir, claudeHome, codexHome } = createTwoAgentHub(tempDir()))
  context = createTestContext(hubDir)
})

describe('collecting skills', () => {
  it('moves a skill installed into one agent to the hub and links it into every agent', async () => {
    const original = join(codexHome, 'skills', 'pdf')
    writeSkill(original, '# pdf')
    writeFileSync(join(original, 'helper.py'), 'print()')

    const { targets: outcomes } = await syncHub(context, options)

    expect(getCollected(outcomes)).toEqual(['codex: pdf'])
    expect(readFileSync(join(hubDir, 'skills', 'pdf', 'helper.py'), 'utf8')).toBe('print()')
    for (const home of [claudeHome, codexHome]) {
      expect(await inspectPath(join(home, 'skills', 'pdf'))).toMatchObject({
        kind: 'link',
        target: join(hubDir, 'skills', 'pdf'),
      })
    }
    const backupDir = join(hubDir, BACKUPS_DIR, getBackupRunName(options.now), 'codex')
    expect(readFileSync(join(backupDir, 'skills', 'pdf', 'SKILL.md'), 'utf8')).toBe('# pdf')
    expect(readdirSync(join(hubDir, 'skills')).sort()).toEqual(['pdf', 'seo'])
  })

  it('collects nothing and changes nothing on the next sync', async () => {
    writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf')
    await syncHub(context, options)

    const { targets: outcomes } = await syncHub(context, options)

    expect(getCollected(outcomes)).toEqual([])
    expect(getOps(outcomes)).toEqual(['keep'])
  })

  it('shows on a dry run what a real run does, without copying', async () => {
    writeConfig('personal: { skills: [seo] }')
    writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf')

    const { targets: planned } = await syncHub(context, { ...options, dryRun: true })
    expect(existsSync(join(hubDir, 'skills', 'pdf'))).toBe(false)
    expect((await inspectPath(join(codexHome, 'skills', 'pdf'))).kind).toBe('directory')

    const { targets: applied } = await syncHub(context, options)
    expect(getCollected(planned)).toEqual(['codex: pdf'])
    expect(getPlans(planned)).toEqual(getPlans(applied))
  })

  it('adds the skill to an explicit skill list', async () => {
    writeConfig('personal: { skills: [seo] }')
    writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf')

    await syncHub(context, options)

    const config = readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')
    expect(config).toContain('skills: [ seo, pdf ]')
    expect((await inspectPath(join(claudeHome, 'skills', 'pdf'))).kind).toBe('link')
  })

  it('takes one copy when two agents have the same skill', async () => {
    writeSkill(join(claudeHome, 'skills', 'pdf'), '# pdf')
    writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf')

    const { targets: outcomes } = await syncHub(context, options)

    expect(getCollected(outcomes)).toEqual(['claude-code: pdf'])
    expect((await inspectPath(join(codexHome, 'skills', 'pdf'))).kind).toBe('link')
  })

  it('takes neither copy when two agents have different skills with one name', async () => {
    writeSkill(join(claudeHome, 'skills', 'pdf'), '# pdf from claude')
    writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf from codex')

    const { targets: all } = await syncHub(context, options)
    const { targets: codexOnly } = await syncHub(context, { ...options, targetIds: ['codex'] })

    expect(getCollected(all)).toEqual([])
    expect(getCollected(codexOnly)).toEqual([])
    expect(readdirSync(join(hubDir, 'skills'))).toEqual(['seo'])
    expect(readFileSync(join(codexHome, 'skills', 'pdf', 'SKILL.md'), 'utf8')).toBe(
      '# pdf from codex',
    )
  })

  it('never overwrites a different skill with the same name', async () => {
    const original = join(codexHome, 'skills', 'seo')
    writeSkill(original, '# my own seo')

    const { targets: outcomes } = await syncHub(context, options)

    expect(getCollected(outcomes)).toEqual([])
    expect(getOps(outcomes)).toContain('skip')
    expect(readFileSync(join(hubDir, 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe('# seo')
    expect(readFileSync(join(original, 'SKILL.md'), 'utf8')).toBe('# my own seo')
  })

  it('leaves alone what belongs to the agent, to another tool or is not a skill', async () => {
    const skillsDir = join(codexHome, 'skills')
    writeSkill(join(skillsDir, '.system', 'imagegen'), '# shipped')
    writeSkill(join(skillsDir, 'imagegen'), '# overrides the shipped one')
    writeSkill(join(claudeHome, 'skills', 'synced', 'account'), '# from the account')
    mkdirSync(join(skillsDir, 'drafts'))
    writeSkill(join(skillsDir, 'cloned'), '# cloned')
    mkdirSync(join(skillsDir, 'cloned', '.git'))
    writeSkill(join(skillsDir, 'secret'), '# secret')
    writeFileSync(join(skillsDir, 'secret', '.env'), 'TOKEN=1')
    const installerDir = join(tempDir(), 'installer', 'linked')
    writeSkill(installerDir, '# linked')
    symlinkSync(installerDir, join(skillsDir, 'linked'), 'junction')

    const { targets: outcomes } = await syncHub(context, options)

    expect(getCollected(outcomes)).toEqual([])
    expect(readdirSync(join(hubDir, 'skills'))).toEqual(['seo'])
    expect(await inspectPath(join(skillsDir, 'linked'))).toMatchObject({ target: installerDir })
  })

  it('keeps the hub folder when the agent reads skills straight from it', async () => {
    symlinkSync(join(hubDir, 'skills'), join(codexHome, 'skills'), 'junction')

    const { targets: outcomes } = await syncHub(context, { ...options, targetIds: ['codex'] })

    expect(getCollected(outcomes)).toEqual([])
    expect(await inspectPath(join(hubDir, 'skills', 'seo'))).toEqual({ kind: 'directory' })
    expect(readFileSync(join(hubDir, 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe('# seo')
  })

  it('does not bring back a skill the workspace excludes', async () => {
    writeConfig('personal: { skills: { exclude: [pdf] } }')
    writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf')

    const { targets: outcomes } = await syncHub(context, options)

    expect(getCollected(outcomes)).toEqual([])
    expect((await inspectPath(join(codexHome, 'skills', 'pdf'))).kind).toBe('directory')
  })

  it('collects nothing when the config turns it off', async () => {
    writeConfig('personal: {}', 'sync: { collect: false }')
    writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf')

    expect(getCollected((await syncHub(context, options)).targets)).toEqual([])
  })

  it('lets an automatic run wait until the folder stops changing', async () => {
    writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf')
    const automatic = { ...options, isAutomatic: true }
    const minuteLater = new Date(Date.now() + 60_000)

    const { targets: tooEarly } = await syncHub(context, { ...automatic, now: new Date() })
    expect(getCollected(tooEarly)).toEqual([])
    const waiting = tooEarly.flatMap((outcome) =>
      outcome.kind === 'applied' ? outcome.waiting : [],
    )
    expect(waiting).toEqual([{ name: 'pdf', targetId: 'codex' }])

    expect(
      getCollected((await syncHub(context, { ...automatic, now: minuteLater })).targets),
    ).toEqual(['codex: pdf'])
  })

  it('goes on with the other skills when one cannot be copied', async () => {
    writeSkill(join(codexHome, 'skills', 'broken'), '# broken')
    const missingDir = join(tempDir(), 'missing')
    symlinkSync(missingDir, join(codexHome, 'skills', 'broken', 'docs'), 'junction')
    writeSkill(join(codexHome, 'skills', 'pdf'), '# pdf')

    const { targets: outcomes } = await syncHub(context, options)

    expect(getCollected(outcomes)).toEqual(['codex: pdf'])
    expect((await inspectPath(join(codexHome, 'skills', 'broken'))).kind).toBe('directory')
    expect(readdirSync(join(hubDir, 'skills')).sort()).toEqual(['pdf', 'seo'])
  })
})

function writeConfig(workspace: string, sync = ''): void {
  writeHubConfig(hubDir, workspace, sync)
}

function getCollected(outcomes: TargetOutcome[]): string[] {
  return outcomes.flatMap((outcome) =>
    'plan' in outcome ? outcome.collected.map((skill) => `${skill.targetId}: ${skill.name}`) : [],
  )
}

function getPlans(outcomes: TargetOutcome[]): unknown[] {
  return outcomes.map((outcome) => ('plan' in outcome ? outcome.plan.operations : []))
}

function getOps(outcomes: TargetOutcome[]): string[] {
  const ops = outcomes.flatMap((outcome) =>
    'plan' in outcome ? outcome.plan.operations.map((operation) => operation.op) : [],
  )

  return [...new Set(ops)]
}
