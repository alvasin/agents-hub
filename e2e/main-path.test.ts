import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../src/testing/temp-dir'
import { runBuiltCli } from './built-cli'

interface SyncReport {
  targets: { kind: string; plan: { operations: { op: string }[] } }[]
}

const homeDir = useTempDir('e2e')
let hubDir: string
let claudeHome: string
let codexHome: string

// A machine where both agents were used before the hub: each has its own rules and one skill.
beforeEach(() => {
  hubDir = join(homeDir(), 'hub')
  claudeHome = join(homeDir(), '.claude')
  codexHome = join(homeDir(), '.codex')

  writeText(join(claudeHome, 'CLAUDE.md'), '# Claude rules\n')
  writeText(join(claudeHome, 'settings.json'), '{ "theme": "dark" }\n')
  writeText(join(claudeHome, 'skills', 'seo', 'SKILL.md'), skillText('seo'))
  writeText(join(codexHome, 'AGENTS.md'), '# Codex rules\n')
  writeText(join(codexHome, 'skills', 'pdf', 'SKILL.md'), skillText('pdf'))
})

describe('built CLI', () => {
  it('shares what every agent already had and backs up the originals', () => {
    connectAgents()

    for (const agentHome of [claudeHome, codexHome]) {
      expectLinkToHub(join(agentHome, 'skills', 'seo'), 'seo')
      expectLinkToHub(join(agentHome, 'skills', 'pdf'), 'pdf')
    }
    const codexInstructions = readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')
    expect(codexInstructions).toContain('# Claude rules')
    expect(codexInstructions).toContain('# Codex rules')
    expect(readSettings()).toMatchObject({
      theme: 'dark',
      hooks: { SessionStart: [{ matcher: 'startup' }] },
    })

    const backupDir = getOnlyBackupDir()
    expect(readFileSync(join(backupDir, 'claude-code', 'CLAUDE.md'), 'utf8')).toBe(
      '# Claude rules\n',
    )
    expect(existsSync(join(backupDir, 'codex', 'skills', 'pdf', 'SKILL.md'))).toBe(true)
  })

  it('shows the plan without touching the agents on a dry run', () => {
    run('init', hubDir)

    run('sync', '--dry-run')

    expect(readFileSync(join(claudeHome, 'CLAUDE.md'), 'utf8')).toBe('# Claude rules\n')
    expect(existsSync(join(claudeHome, 'skills', 'pdf'))).toBe(false)
    expect(existsSync(join(codexHome, 'skills', 'seo'))).toBe(false)
  })

  it('changes nothing on a repeated sync and passes doctor', () => {
    connectAgents()

    const report: SyncReport = JSON.parse(run('sync', '--json'))
    const operations = report.targets.flatMap((target) => target.plan.operations)

    expect(report.targets).toHaveLength(2)
    expect(operations.length).toBeGreaterThan(0)
    expect(operations.filter((operation) => operation.op !== 'keep')).toEqual([])
    run('doctor')
  })

  it('collects a skill installed into one agent later and gives it to the other', () => {
    connectAgents()
    writeText(join(codexHome, 'skills', 'notes', 'SKILL.md'), skillText('notes'))

    expect(run('sync', '--dry-run')).toContain('collect skill notes')
    expect(existsSync(join(hubDir, 'skills', 'notes'))).toBe(false)

    run('sync')
    expectLinkToHub(join(codexHome, 'skills', 'notes'), 'notes')
    expectLinkToHub(join(claudeHome, 'skills', 'notes'), 'notes')
  })

  it('takes a disabled skill away from the agents and brings it back', () => {
    connectAgents()

    run('skills', 'disable', 'seo')
    expect(existsSync(join(claudeHome, 'skills', 'seo'))).toBe(false)
    expect(existsSync(join(codexHome, 'skills', 'seo'))).toBe(false)
    expect(existsSync(join(hubDir, 'skills', 'seo', 'SKILL.md'))).toBe(true)

    run('skills', 'enable', 'seo')
    expectLinkToHub(join(claudeHome, 'skills', 'seo'), 'seo')
    expectLinkToHub(join(codexHome, 'skills', 'seo'), 'seo')
  })

  it('lists where every skill lives and why', () => {
    connectAgents()
    writeText(join(codexHome, 'skills', 'notes', 'SKILL.md'), skillText('notes'))
    run('skills', 'disable', 'pdf')

    const library = JSON.parse(run('skills', 'list', '--json'))

    expect(library).toMatchObject([
      { name: 'notes', group: 'shared' },
      { name: 'pdf', isEnabled: false, group: 'disabled' },
      { name: 'seo', isEnabled: true, group: 'shared' },
    ])
  })

  it('keeps the chosen content of a skill that differs between agents', () => {
    connectAgents()
    writeText(join(claudeHome, 'skills', 'review', 'SKILL.md'), skillText('review'))
    writeText(join(codexHome, 'skills', 'review', 'SKILL.md'), skillText('review by codex'))
    run('sync')
    expect(existsSync(join(hubDir, 'skills', 'review'))).toBe(false)

    run('skills', 'keep', 'review', '--from', 'codex')

    for (const dir of [hubDir, claudeHome, codexHome]) {
      const text = readFileSync(join(dir, 'skills', 'review', 'SKILL.md'), 'utf8')
      expect(text).toBe(skillText('review by codex'))
    }
  })

  it('removes a skill together with a different folder of an agent, keeping both in backups', () => {
    connectAgents()
    const ownFolder = join(codexHome, 'skills', 'seo')
    rmSync(ownFolder, { recursive: true })
    writeText(join(ownFolder, 'SKILL.md'), skillText('my own seo'))

    expect(run('status')).toContain('1 with different content')
    expect(runBuiltCli(homeDir(), ['skills', 'remove', 'seo']).exitCode).toBe(1)
    const removed = JSON.parse(run('skills', 'remove', 'seo', '--yes', '--json'))
    run('sync')

    expect(removed.backups).toHaveLength(2)
    for (const { backupPath } of removed.backups) {
      expect(existsSync(join(backupPath, 'SKILL.md'))).toBe(true)
    }
    for (const dir of [hubDir, claudeHome, codexHome]) {
      expect(existsSync(join(dir, 'skills', 'seo'))).toBe(false)
    }
  })

  it('finds the skill shipped inside the package', () => {
    run('init', hubDir)
    appendFileSync(join(hubDir, 'agents-hub.yaml'), 'sources:\n  builtin: [agents-hub]\n')

    run('sync')

    const skillFile = join(claudeHome, 'skills', 'agents-hub', 'SKILL.md')
    expect(readFileSync(skillFile, 'utf8')).toContain('name: agents-hub')
  })

  it('leaves working copies after eject, even without the hub', () => {
    connectAgents()

    run('eject')
    rmSync(hubDir, { recursive: true })

    for (const agentHome of [claudeHome, codexHome]) {
      const skillDir = join(agentHome, 'skills', 'seo')
      expect(lstatSync(skillDir).isSymbolicLink()).toBe(false)
      expect(readFileSync(join(skillDir, 'SKILL.md'), 'utf8')).toBe(skillText('seo'))
    }
    const claudeInstructions = readFileSync(join(claudeHome, 'CLAUDE.md'), 'utf8')
    expect(claudeInstructions).toContain('# Claude rules')
    expect(claudeInstructions).not.toContain('@')
    expect(readSettings()).toEqual({ theme: 'dark' })
  })

  it('disconnects one agent, which keeps working copies and gets no later changes', () => {
    connectAgents()

    run('eject', '--target', 'codex')
    writeText(join(hubDir, 'skills', 'seo', 'SKILL.md'), skillText('seo changed'))
    run('sync')

    const readSeo = (home: string) => readFileSync(join(home, 'skills', 'seo', 'SKILL.md'), 'utf8')
    expect(readSeo(codexHome)).toBe(skillText('seo'))
    expect(readSeo(claudeHome)).toBe(skillText('seo changed'))
  })

  it('reports a missing hub with a stable code and a failing exit code', () => {
    const result = runBuiltCli(homeDir(), ['sync', '--json'])

    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ error: { code: 'HUB_NOT_FOUND' } })
  })
})

function connectAgents(): void {
  run('init', hubDir)
  run('sync')
}

function run(...args: string[]): string {
  const result = runBuiltCli(homeDir(), args)
  expect(result.exitCode, `agents-hub ${args.join(' ')}\n${result.stdout}${result.stderr}`).toBe(0)

  return result.stdout
}

function expectLinkToHub(path: string, skillName: string): void {
  expect(lstatSync(path).isSymbolicLink()).toBe(true)
  expect(realpathSync(path)).toBe(realpathSync(join(hubDir, 'skills', skillName)))
}

function getOnlyBackupDir(): string {
  const backupsDir = join(hubDir, '.hub', 'backups')
  const runs = readdirSync(backupsDir)
  expect(runs).toHaveLength(1)

  return join(backupsDir, String(runs[0]))
}

function readSettings(): unknown {
  return JSON.parse(readFileSync(join(claudeHome, 'settings.json'), 'utf8'))
}

function skillText(name: string): string {
  return `---\nname: ${name}\ndescription: Test skill\n---\n# ${name}\n`
}

function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
