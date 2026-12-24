import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { SHARED_CONFIG_FILE } from '../core/config/load-config'
import { useTempDir } from '../testing/temp-dir'
import { writeHubConfig, writeSkill } from '../testing/two-agent-hub'
import type { CliIo } from './cli-io'
import { createProgram } from './program'
import type { Prompts } from './prompts'
import { createTheme } from './theme'

const tempDir = useTempDir('agents-menu')
let io: CliIo
let hubDir: string
let codexHome: string

beforeEach(() => {
  hubDir = join(tempDir(), 'hub')
  codexHome = join(tempDir(), '.codex')
  mkdirSync(join(tempDir(), '.claude'))
  writeSkill(join(hubDir, 'skills', 'seo'), '# seo')
  writeSkill(join(codexHome, 'skills', 'seo'), '# seo from codex')
  writeHubConfig(
    hubDir,
    'personal: {}',
    'targets:\n  - { agent: claude-code, workspace: personal }',
  )

  const configHome = join(tempDir(), 'config')
  io = {
    cwd: tempDir(),
    homeDir: tempDir(),
    env: { APPDATA: configHome, XDG_CONFIG_HOME: configHome },
    stdout: vi.fn(),
    stderr: vi.fn(),
    now: () => new Date('2026-12-24T10:00:00Z'),
    isInteractive: true,
    theme: createTheme(false),
    prompts: {
      text: vi.fn<Prompts['text']>(),
      multiselect: vi.fn<Prompts['multiselect']>(),
      confirm: vi.fn<Prompts['confirm']>(async () => true),
      select: vi.fn<Prompts['select']>(),
      note: vi.fn(),
      spinner: () => ({ stop: vi.fn() }),
    },
  }
})

it('connects an agent after a question and a plan, then disconnects it', async () => {
  await openMenu('agents', 'available:codex', 'codex', 'connected:codex', 'quit')

  expect(io.stderr).not.toHaveBeenCalled()
  expect(io.prompts.note).toHaveBeenCalledWith(
    ['Gets from the hub: 0 skills', 'Every agent uses seo from codex'],
    'Connect codex',
  )
  expect(io.prompts.note).toHaveBeenCalledWith(
    [
      'It keeps its own copies of 1 skill.',
      'Later changes in the hub will not reach it.',
      'Other agents and the hub stay as they are.',
    ],
    'Disconnect codex',
  )
  expect(readFileSync(join(tempDir(), '.claude', 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe(
    '# seo from codex',
  )
  expect(lstatSync(join(codexHome, 'skills', 'seo')).isSymbolicLink()).toBe(false)
  expect(readConfig()).not.toContain('codex')
})

it('changes nothing when the question or the plan is declined', async () => {
  const config = readConfig()
  vi.mocked(io.prompts.confirm).mockResolvedValue(false)

  await openMenu(
    ...['agents', 'available:codex', undefined],
    ...['available:codex', 'hub', 'connected:claude-code', 'back', 'quit'],
  )

  expect(io.prompts.confirm).toHaveBeenCalledTimes(2)
  expect(readConfig()).toBe(config)
  expect(existsSync(join(hubDir, '.hub', 'backups'))).toBe(false)
  expect(readFileSync(join(codexHome, 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe(
    '# seo from codex',
  )
})

async function openMenu(...choices: (string | undefined)[]): Promise<void> {
  for (const choice of choices) {
    vi.mocked(io.prompts.select).mockResolvedValueOnce(choice)
  }

  await createProgram(io, vi.fn()).parseAsync(['node', 'agents-hub', '--hub', hubDir])
  expect(io.prompts.select).toHaveBeenCalledTimes(choices.length)
}

function readConfig(): string {
  return readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')
}
