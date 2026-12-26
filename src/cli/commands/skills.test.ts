import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { saveMachineSettings } from '../../core/machine-settings'
import { getOsAdapter } from '../../platform/os/os-adapter'
import { useTempDir } from '../../testing/temp-dir'
import { renderLibrary, shortenDescription } from '../output/skill-library-output'
import { createTheme } from '../output/theme'
import { createProgram } from '../program'
import type { CliIo } from '../runtime/cli-io'
import { prompts } from '../runtime/prompts'

const tempDir = useTempDir('skills-cli')

it('lists skills as JSON and reports unknown skills', async () => {
  const hub = tempDir()
  mkdirSync(join(hub, 'skills', 'seo'), { recursive: true })
  writeFileSync(join(hub, 'skills', 'seo', 'SKILL.md'), '# SEO')
  writeFileSync(join(hub, 'agents-hub.yaml'), 'version: 1\nworkspaces:\n  personal: {}\n')
  const output: string[] = []
  let exit = 0
  const io: CliIo = {
    cwd: hub,
    homeDir: hub,
    env: {},
    stdout: (line) => output.push(line),
    stderr: (line) => output.push(line),
    now: () => new Date(),
    prompts,
    isInteractive: false,
    theme: createTheme(false),
  }
  await createProgram(io, (code) => {
    exit = code
  }).parseAsync(['node', 'agents-hub', '--hub', hub, '--json', 'skills', 'list'])
  expect(JSON.parse(output[0] ?? '')).toEqual([
    { name: 'seo', origin: 'local', isEnabled: true, group: 'shared' },
  ])
  output.length = 0
  await createProgram(io, (code) => {
    exit = code
  }).parseAsync(['node', 'agents-hub', '--hub', hub, '--json', 'skills', 'disable', 'missing'])
  expect(exit).toBe(1)
  expect(JSON.parse(output[0] ?? '').error.code).toBe('SKILL_UNKNOWN')
})

it('requires --yes for non-interactive local removal', async () => {
  const hub = tempDir()
  mkdirSync(join(hub, 'skills', 'seo'), { recursive: true })
  writeFileSync(join(hub, 'skills', 'seo', 'SKILL.md'), '# SEO')
  writeFileSync(join(hub, 'agents-hub.yaml'), 'version: 1\nworkspaces:\n  personal: {}\n')
  const output: string[] = []
  let exit = 0
  const io: CliIo = {
    cwd: hub,
    homeDir: hub,
    env: {},
    stdout: (line) => output.push(line),
    stderr: (line) => output.push(line),
    now: () => new Date(),
    prompts,
    isInteractive: false,
    theme: createTheme(false),
  }
  await createProgram(io, (code) => {
    exit = code
  }).parseAsync(['node', 'agents-hub', '--hub', hub, '--json', 'skills', 'remove', 'seo'])
  expect(exit).toBe(1)
  expect(JSON.parse(output[0] ?? '').error.code).toBe('SKILL_CONFIRM')
  expect(existsSync(join(hub, 'skills', 'seo'))).toBe(true)
  await createProgram(io, (code) => {
    exit = code
  }).parseAsync(['node', 'agents-hub', '--hub', hub, 'skills', 'remove', 'seo', '--yes'])
  expect(exit).toBe(0)
  expect(existsSync(join(hub, 'skills', 'seo'))).toBe(false)
})

it('groups skills and tells why one is not shared', () => {
  const lines = renderLibrary(
    [
      {
        name: 'notes',
        group: 'agent-only',
        isSourceUnavailable: false,
        copies: [{ targetId: 'codex', path: 'notes', reason: 'new' }],
      },
      {
        name: 'review',
        group: 'different-content',
        isSourceUnavailable: false,
        copies: [
          { targetId: 'claude-code', path: 'review', reason: 'different-content' },
          { targetId: 'codex', path: 'review', reason: 'different-content' },
        ],
      },
    ],
    createTheme(false),
  )

  expect(lines).toEqual([
    'Only in codex (1)',
    '  notes  new, shared with every agent after the next sync',
    '',
    'Same name, different content (1)',
    '  review  not in the hub, differs between claude-code, codex',
  ])
})

it('shortens long descriptions to one line', () => {
  expect(shortenDescription('Short one.')).toBe('Short one.')
  const shortened = shortenDescription(`First line\n${'word '.repeat(30)}`)
  expect(shortened).not.toContain('\n')
  expect(shortened.length).toBeLessThanOrEqual(60)
  expect(shortened.endsWith('…')).toBe(true)
})

it('lists skills agents ship themselves only in debug mode', async () => {
  const hub = tempDir()
  const codexHome = join(hub, 'codex')
  mkdirSync(join(hub, 'skills', 'seo'), { recursive: true })
  writeFileSync(join(hub, 'skills', 'seo', 'SKILL.md'), '# SEO')
  mkdirSync(join(codexHome, 'skills', '.system', 'imagegen'), { recursive: true })
  writeFileSync(join(codexHome, 'skills', '.system', 'imagegen', 'SKILL.md'), '# images')
  writeFileSync(join(hub, 'agents-hub.yaml'), 'version: 1\nworkspaces:\n  personal: {}\n')
  writeFileSync(
    join(hub, 'agents-hub.local.yaml'),
    `targets:\n  - { agent: codex, workspace: personal, home: ${JSON.stringify(codexHome)} }\n`,
  )
  const output: string[] = []
  const io: CliIo = {
    cwd: hub,
    homeDir: hub,
    env: {},
    stdout: (line) => output.push(line),
    // Debug mode also prints the detailed log to stderr.
    stderr: () => {},
    now: () => new Date(),
    prompts,
    isInteractive: false,
    theme: createTheme(false),
  }

  const listSkills = () =>
    createProgram(io, () => {}).parseAsync(['node', 'agents-hub', '--hub', hub, 'skills', 'list'])

  await listSkills()
  expect(output).toEqual(['Shared by all agents (1)', '  seo  local'])

  output.length = 0
  await saveMachineSettings(
    { isDebug: true },
    { environment: { homeDir: hub, env: {} }, os: getOsAdapter() },
  )
  await listSkills()
  expect(output).toEqual([
    'Shared by all agents (1)',
    '  seo  local',
    '',
    'built into codex (the hub leaves them to the agent):',
    '  imagegen (codex)',
  ])
})

it('shows the sync result of a disabled skill in a frame', async () => {
  const hub = tempDir()
  const codexHome = join(hub, 'codex')
  mkdirSync(join(hub, 'skills', 'seo'), { recursive: true })
  mkdirSync(codexHome)
  writeFileSync(join(hub, 'skills', 'seo', 'SKILL.md'), '# SEO')
  writeFileSync(join(hub, 'agents-hub.yaml'), 'version: 1\nworkspaces:\n  personal: {}\n')
  writeFileSync(
    join(hub, 'agents-hub.local.yaml'),
    `targets:\n  - { agent: codex, workspace: personal, home: ${JSON.stringify(codexHome)} }\n`,
  )
  const output: string[] = []
  const note = vi.fn()
  const io: CliIo = {
    cwd: hub,
    homeDir: hub,
    env: {},
    stdout: (line) => output.push(line),
    stderr: () => {},
    now: () => new Date(),
    prompts: { ...prompts, note },
    isInteractive: true,
    theme: createTheme(false),
  }

  await createProgram(io, () => {}).parseAsync([
    'node',
    'agents-hub',
    '--hub',
    hub,
    'skills',
    'disable',
    'seo',
  ])

  expect(output).toEqual(['disabled seo'])
  expect(note).toHaveBeenCalledWith([expect.stringContaining('codex:')], 'Sync')
})
