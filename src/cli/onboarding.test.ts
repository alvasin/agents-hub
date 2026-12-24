import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadHubConfig, SHARED_CONFIG_FILE } from '../core/config/load-config'
import { getHubPathFile } from '../core/hub-location'
import { inspectPath } from '../platform/links/inspect'
import { getOsAdapter } from '../platform/os/os-adapter'
import { GIT_TEST_TIMEOUT } from '../testing/git-repo'
import { useTempDir } from '../testing/temp-dir'
import type { CliIo } from './cli-io'
import { createCliContext } from './create-context'
import { createProgram } from './program'
import type { Prompts } from './prompts'
import { createTheme } from './theme'

const tempDir = useTempDir('onboarding')
let io: CliIo
let hubDir: string
let pathFile: string

beforeEach(() => {
  const homeDir = join(tempDir(), 'home')
  const configDir = join(tempDir(), 'config')
  const env = { APPDATA: configDir, XDG_CONFIG_HOME: configDir }
  hubDir = join(homeDir, 'agents-hub')
  pathFile = getHubPathFile({ environment: { homeDir, env }, os: getOsAdapter() })
  mkdirSync(homeDir)
  io = {
    cwd: tempDir(),
    homeDir,
    env,
    stdout: vi.fn(),
    stderr: vi.fn(),
    now: () => new Date('2026-12-19T00:00:00Z'),
    isInteractive: true,
    theme: createTheme(false),
    prompts: {
      text: vi.fn<Prompts['text']>(async () => '~/agents-hub'),
      multiselect: vi.fn<Prompts['multiselect']>(async () => ['claude-code', 'codex']),
      confirm: vi.fn<Prompts['confirm']>(async () => false),
      select: vi.fn<Prompts['select']>(async () => 'quit'),
      note: vi.fn(),
      spinner: () => ({ stop: vi.fn() }),
    },
  }
})

async function run(args: string[] = []): Promise<void> {
  const setExitCode = vi.fn()
  await createProgram(io, setExitCode).parseAsync(['node', 'agents-hub', ...args])
  expect(setExitCode).toHaveBeenCalledWith(0)
}

function writeSkill(home: string, name: string, text: string): void {
  const dir = join(home, 'skills', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), text)
}

describe('onboarding', () => {
  it('creates a hub for the selected agents and opens the menu', async () => {
    for (const dir of ['.claude', '.codex', '.agents']) {
      mkdirSync(join(io.homeDir, dir))
    }
    // Git, the agents-hub skill, applying the plan.
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    await run()

    expect(io.prompts.text).toHaveBeenCalledWith(expect.any(String), {
      defaultValue: '~/agents-hub',
    })
    expect(io.prompts.multiselect).toHaveBeenCalledWith(
      expect.any(String),
      [
        { value: 'claude-code', label: 'claude-code', hint: join(io.homeDir, '.claude') },
        { value: 'codex', label: 'codex', hint: join(io.homeDir, '.codex') },
        { value: 'agents-shared', label: 'agents-shared', hint: join(io.homeDir, '.agents') },
      ],
      ['claude-code', 'codex'],
    )
    const context = await createCliContext({}, io)
    expect(context.hubDir).toBe(hubDir)
    expect((await loadHubConfig(context)).targets.map((target) => target.agent)).toEqual([
      'claude-code',
      'codex',
    ])
    expect(io.prompts.select).toHaveBeenCalledOnce()
    expect(io.prompts.multiselect).toHaveBeenCalledOnce()
    expect(io.stdout).toHaveBeenCalledWith('No instructions or skills to import.')
    expect(existsSync(join(io.homeDir, '.codex', 'AGENTS.md'))).toBe(true)
  })

  it('registers an existing hub without asking about agents or git', async () => {
    mkdirSync(hubDir)
    const config = 'version: 1\nworkspaces: {}\n'
    writeFileSync(join(hubDir, SHARED_CONFIG_FILE), config)

    await run()

    expect(io.stdout).toHaveBeenCalledWith(expect.stringContaining('Found an existing hub'))
    expect(io.prompts.multiselect).not.toHaveBeenCalled()
    expect(io.prompts.confirm).toHaveBeenCalledTimes(2)
    expect(io.prompts.confirm).toHaveBeenLastCalledWith(expect.stringContaining('Apply the plan'))
    expect(readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')).toBe(config)
    expect(readFileSync(pathFile, 'utf8').trim()).toBe(hubDir)
  })

  it('cancels at the folder step without creating the hub or saving its path', async () => {
    vi.mocked(io.prompts.text).mockResolvedValue(undefined)

    await run()

    expect(io.stdout).toHaveBeenCalledWith('Setup cancelled.')
    expect(existsSync(hubDir)).toBe(false)
    expect(existsSync(pathFile)).toBe(false)
    expect(io.prompts.multiselect).not.toHaveBeenCalled()
    expect(io.prompts.confirm).not.toHaveBeenCalled()
    expect(io.prompts.select).not.toHaveBeenCalled()
  })

  it('cancels at agent selection without creating the hub', async () => {
    mkdirSync(join(io.homeDir, '.codex'))
    vi.mocked(io.prompts.multiselect).mockResolvedValue(undefined)

    await run()

    expect(io.stdout).toHaveBeenCalledWith('Setup cancelled.')
    expect(existsSync(hubDir)).toBe(false)
    expect(existsSync(pathFile)).toBe(false)
    expect(io.prompts.confirm).not.toHaveBeenCalled()
    expect(io.prompts.select).not.toHaveBeenCalled()
  })

  it('cancels at git confirmation without writing hub files', async () => {
    vi.mocked(io.prompts.confirm).mockResolvedValue(undefined)

    await run()

    expect(io.stdout).toHaveBeenCalledWith('Setup cancelled.')
    expect(existsSync(hubDir)).toBe(false)
    expect(existsSync(pathFile)).toBe(false)
    expect(io.prompts.select).not.toHaveBeenCalled()
  })

  it('creates a hub without targets when no agents are installed', async () => {
    await run()

    expect(io.stdout).toHaveBeenCalledWith('No installed agents found.')
    expect(io.prompts.multiselect).not.toHaveBeenCalled()
    expect((await loadHubConfig(await createCliContext({}, io))).targets).toEqual([])
    expect(io.stdout).toHaveBeenCalledWith('No instructions or skills to import.')
    expect(io.stdout).toHaveBeenCalledWith('Run agents-hub sync when you are ready.')
  })

  it('opens the menu directly when a hub location is already known', async () => {
    io.env.AGENTS_HUB_DIR = hubDir

    await run()

    expect(io.prompts.text).not.toHaveBeenCalled()
    expect(io.prompts.note).not.toHaveBeenCalled()
    expect(io.prompts.select).toHaveBeenCalledOnce()
  })

  it('allows an empty agent selection', async () => {
    mkdirSync(join(io.homeDir, '.codex'))
    vi.mocked(io.prompts.multiselect).mockResolvedValue([])

    await run()

    expect(io.prompts.multiselect).toHaveBeenCalledOnce()
    expect((await loadHubConfig(await createCliContext({}, io))).targets).toEqual([])
  })

  it('imports the only agent with findings after asking, and keeps it untouched until applied', async () => {
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(codexHome, 'notes', '# notes')
    writeFileSync(join(codexHome, 'AGENTS.md'), '# my rules\n')
    vi.mocked(io.prompts.multiselect).mockResolvedValueOnce(['codex'])
    vi.mocked(io.prompts.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await run()

    expect(io.prompts.confirm).toHaveBeenNthCalledWith(
      2,
      'Import what codex has into the hub? 1 instructions file, 1 skill',
    )
    expect(readFileSync(join(hubDir, 'skills', 'notes', 'SKILL.md'), 'utf8')).toBe('# notes')
    expect(readFileSync(join(hubDir, 'instructions', 'codex.md'), 'utf8')).toBe('# my rules\n')
    expect(await inspectPath(join(codexHome, 'skills', 'notes'))).toEqual({ kind: 'directory' })
    expect(io.stdout).toHaveBeenCalledWith('Run agents-hub sync when you are ready.')
  })

  it('stops before the plan when the only agent is not imported', async () => {
    writeSkill(join(io.homeDir, '.codex'), 'notes', '# notes')
    vi.mocked(io.prompts.multiselect).mockResolvedValueOnce(['codex'])
    vi.mocked(io.prompts.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(false)

    await run()

    expect(existsSync(join(hubDir, SHARED_CONFIG_FILE))).toBe(true)
    expect(existsSync(join(hubDir, 'skills', 'notes'))).toBe(false)
    expect(io.prompts.note).not.toHaveBeenCalledWith(expect.any(Array), 'Plan')
    expect(io.stdout).toHaveBeenCalledWith('Run agents-hub sync when you are ready.')
  })

  it('offers to merge all agents or follow one, and merges every distinct skill', async () => {
    const claudeHome = join(io.homeDir, '.claude')
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(claudeHome, 'shared', '# shared')
    writeSkill(claudeHome, 'claude-only', '# claude')
    writeSkill(codexHome, 'shared', '# shared')
    writeSkill(codexHome, 'codex-only', '# codex')
    vi.mocked(io.prompts.select).mockResolvedValueOnce('merge')

    await run()

    const [message, options] = vi.mocked(io.prompts.select).mock.calls[0] ?? []
    expect(message).toBe('How should the hub start?')
    expect(options?.map((option) => [option.value, option.label])).toEqual([
      ['merge', 'Merge all agents'],
      [
        'reference:claude-code',
        'Use claude-code as the reference (0 instructions files, 2 skills)',
      ],
      ['reference:codex', 'Use codex as the reference (0 instructions files, 2 skills)'],
    ])
    for (const name of ['shared', 'claude-only', 'codex-only']) {
      expect(existsSync(join(hubDir, 'skills', name, 'SKILL.md'))).toBe(true)
    }
  })

  it('follows the reference agent: shared skills take its version, others stay the agent own', async () => {
    const claudeHome = join(io.homeDir, '.claude')
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(claudeHome, 'notes', '# claude notes')
    writeSkill(codexHome, 'notes', '# codex notes')
    writeSkill(codexHome, 'codex-only', '# codex')
    vi.mocked(io.prompts.select).mockResolvedValueOnce('reference:claude-code')
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    await run()

    expect(existsSync(join(hubDir, 'skills', 'codex-only'))).toBe(false)
    expect(await inspectPath(join(codexHome, 'skills', 'notes'))).toMatchObject({
      kind: 'link',
      target: join(hubDir, 'skills', 'notes'),
    })
    expect(readFileSync(join(codexHome, 'skills', 'notes', 'SKILL.md'), 'utf8')).toBe(
      '# claude notes',
    )
    expect(await inspectPath(join(codexHome, 'skills', 'codex-only'))).toEqual({
      kind: 'directory',
    })

    writeSkill(codexHome, 'installed-later', '# later')
    await run(['sync'])
    expect(existsSync(join(hubDir, 'skills', 'installed-later'))).toBe(true)
    expect(existsSync(join(hubDir, 'skills', 'codex-only'))).toBe(false)
  })

  it('connects imported skills and leaves status clean when confirmed', async () => {
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(codexHome, 'notes', '# notes')
    writeFileSync(join(codexHome, 'AGENTS.md'), '# my rules\n')
    vi.mocked(io.prompts.multiselect).mockResolvedValueOnce(['codex'])
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    await run()

    expect(io.prompts.note).toHaveBeenCalledWith(expect.any(Array), 'Plan')
    expect(vi.mocked(io.stdout).mock.calls.flat().join('\n')).not.toContain('Next:')
    expect(io.prompts.note).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining(hubDir)]),
      'Setup complete',
    )
    expect(io.stdout).not.toHaveBeenCalledWith(`Hub: ${hubDir}`)
    expect(await inspectPath(join(codexHome, 'skills', 'notes'))).toMatchObject({
      kind: 'link',
      target: join(hubDir, 'skills', 'notes'),
    })
    expect(io.prompts.select).toHaveBeenCalledOnce()
    vi.mocked(io.stdout).mockClear()
    await run(['status'])
    expect(io.stdout).toHaveBeenCalledWith(expect.stringContaining('nothing to change'))
  })

  it('leaves agent files untouched when the connection question is cancelled', async () => {
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(codexHome, 'notes', '# notes')
    writeFileSync(join(codexHome, 'AGENTS.md'), '# my rules\n')
    vi.mocked(io.prompts.multiselect).mockResolvedValueOnce(['codex'])
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(undefined)

    await run()

    expect(await inspectPath(join(codexHome, 'skills', 'notes'))).toEqual({ kind: 'directory' })
    expect(readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')).toBe('# my rules\n')
    expect(io.stdout).toHaveBeenCalledWith('Run agents-hub sync when you are ready.')
    expect(io.prompts.select).not.toHaveBeenCalled()
  })

  it('shows sync failures and stops before the menu', async () => {
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(codexHome, 'notes', '# notes')
    vi.mocked(io.prompts.multiselect).mockResolvedValueOnce(['codex'])
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockImplementationOnce(async () => {
        writeFileSync(join(hubDir, '.hub', 'backups'), 'blocks backup directory creation')
        return true
      })
    const stop = vi.fn()
    io.prompts.spinner = () => ({ stop })

    await run()

    expect(stop).toHaveBeenCalledWith('Failed to sync agents', true)
    expect(io.prompts.note).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining('failed:')]),
      'Sync',
    )
    expect(await inspectPath(join(codexHome, 'skills', 'notes'))).toEqual({ kind: 'directory' })
    expect(io.stdout).not.toHaveBeenCalledWith('Run agents-hub sync when you are ready.')
    expect(io.prompts.select).not.toHaveBeenCalled()
  })

  it('warns once about a skill name conflict when merging', async () => {
    writeSkill(join(io.homeDir, '.claude'), 'notes', '# claude notes')
    writeSkill(join(io.homeDir, '.codex'), 'notes', '# codex notes')
    vi.mocked(io.prompts.select).mockResolvedValueOnce('merge')

    await run()

    const warnings = vi
      .mocked(io.stdout)
      .mock.calls.filter(([line]) =>
        line.includes('the hub already has a different skill with this name'),
      )
    expect(warnings).toHaveLength(1)
    expect(readFileSync(join(hubDir, 'skills', 'notes', 'SKILL.md'), 'utf8')).toBe('# claude notes')
  })

  it('adds the agents-hub skill to every agent when accepted', async () => {
    const codexHome = join(io.homeDir, '.codex')
    mkdirSync(codexHome)
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)

    await run()

    expect(io.prompts.confirm).toHaveBeenNthCalledWith(
      2,
      'Add the agents-hub skill so your agents can manage the hub themselves?',
    )
    expect((await loadHubConfig(await createCliContext({}, io))).sources.builtin).toEqual([
      'agents-hub',
    ])
    expect(await inspectPath(join(codexHome, 'skills', 'agents-hub'))).toMatchObject({
      kind: 'link',
      target: join(hubDir, '.hub', 'builtin', 'agents-hub'),
    })
    expect(readFileSync(join(codexHome, 'skills', 'agents-hub', 'SKILL.md'), 'utf8')).toContain(
      'name: agents-hub',
    )
  })

  it('opens the wizard from init without a folder, even when a hub is known', async () => {
    io.env.AGENTS_HUB_DIR = join(tempDir(), 'other-hub')

    await run(['init'])

    expect(io.prompts.text).toHaveBeenCalledOnce()
    expect(existsSync(join(hubDir, SHARED_CONFIG_FILE))).toBe(true)
    expect(io.prompts.select).not.toHaveBeenCalled()
  })

  it.each([
    ['init', '--no-interactive'],
    ['init', '--json'],
  ])('keeps init in the current folder without a terminal (%s %s)', async (...args) => {
    await run(args)

    expect(io.prompts.text).not.toHaveBeenCalled()
    expect(existsSync(join(io.cwd, SHARED_CONFIG_FILE))).toBe(true)
  })

  it('propagates lookup errors other than HUB_NOT_FOUND', async () => {
    mkdirSync(pathFile, { recursive: true })

    await expect(createProgram(io).parseAsync(['node', 'agents-hub'])).rejects.toMatchObject({
      code: 'EISDIR',
    })
    expect(io.prompts.text).not.toHaveBeenCalled()
    expect(io.prompts.select).not.toHaveBeenCalled()
  })

  it('creates a git repository before installing the sync hooks', {
    timeout: GIT_TEST_TIMEOUT,
  }, async () => {
    vi.mocked(io.prompts.confirm).mockResolvedValue(true)

    await run()

    expect(existsSync(join(hubDir, '.git'))).toBe(true)
    for (const name of ['post-merge', 'post-checkout']) {
      expect(readFileSync(join(hubDir, '.git', 'hooks', name), 'utf8')).toContain(
        'sync --auto --quiet',
      )
    }
  })

  it.each([{ args: [] }, { args: ['--json'] }, { args: ['--no-interactive'] }])(
    'shows help without interactive setup (%j)',
    async ({ args }) => {
      io.isInteractive = args.length > 0
      const program = createProgram(io).exitOverride().configureOutput({ writeErr: vi.fn() })

      await expect(program.parseAsync(['node', 'agents-hub', ...args])).rejects.toMatchObject({
        code: 'commander.help',
        exitCode: 1,
      })
      expect(io.prompts.text).not.toHaveBeenCalled()
      expect(io.prompts.note).not.toHaveBeenCalled()
      expect(existsSync(pathFile)).toBe(false)
    },
  )
})
