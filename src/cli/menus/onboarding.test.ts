import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { loadHubConfig, SHARED_CONFIG_FILE } from '../../core/config/load-config'
import { getHubPathFile } from '../../core/hub-location'
import { loadMachineSettings } from '../../core/machine-settings'
import { inspectPath } from '../../platform/links/inspect'
import { getOsAdapter } from '../../platform/os/os-adapter'
import { createFakeAutostart, type FakeAutostart } from '../../testing/fake-autostart'
import { commitSkills, createSkillRepo, GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTheme } from '../output/theme'
import { createProgram } from '../program'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import type { Prompts } from '../runtime/prompts'

// Setup and the menu can switch autosync. The autostart is replaced for the whole file, so that no
// test can reach the real one.
const system = vi.hoisted(() => ({ autostart: undefined as FakeAutostart | undefined }))

vi.mock('../../platform/os/os-adapter', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../platform/os/os-adapter')>()

  return {
    ...original,
    getOsAdapter: () => {
      const os = { ...original.getOsAdapter() }
      delete os.getAutostart
      const { autostart } = system

      return autostart === undefined ? os : { ...os, getAutostart: () => autostart }
    },
  }
})

const START_QUESTION = 'Do you already have a hub on another computer?'

const tempDir = useTempDir('onboarding')
let autostart: FakeAutostart
let io: CliIo
// The first question of the setup.
let selectStart: Mock<Prompts['select']>
// Every other choice: versions of a skill and the menu.
let select: Mock<Prompts['select']>
let hubDir: string
let pathFile: string

beforeEach(() => {
  autostart = createFakeAutostart()
  system.autostart = autostart
  const homeDir = join(tempDir(), 'home')
  const configDir = join(tempDir(), 'config')
  const env = { APPDATA: configDir, XDG_CONFIG_HOME: configDir }
  hubDir = join(homeDir, 'agents-hub')
  pathFile = getHubPathFile({ environment: { homeDir, env }, os: getOsAdapter() })
  mkdirSync(homeDir)
  selectStart = vi.fn<Prompts['select']>(async () => 'local')
  select = vi.fn<Prompts['select']>(async () => 'quit')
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
      select: (message, options) => {
        const isStart = message === START_QUESTION
        return isStart ? selectStart(message, options) : select(message, options)
      },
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
    expect(select).toHaveBeenCalledOnce()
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

  it('cancels at the first question', async () => {
    selectStart.mockResolvedValue(undefined)

    await run()

    expect(io.stdout).toHaveBeenCalledWith('Setup cancelled.')
    expect(io.prompts.text).not.toHaveBeenCalled()
  })

  it('cancels at the folder step without creating the hub or saving its path', async () => {
    vi.mocked(io.prompts.text).mockResolvedValue(undefined)

    await run()

    expect(io.stdout).toHaveBeenCalledWith('Setup cancelled.')
    expect(existsSync(hubDir)).toBe(false)
    expect(existsSync(pathFile)).toBe(false)
    expect(io.prompts.multiselect).not.toHaveBeenCalled()
    expect(io.prompts.confirm).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })

  it('cancels at agent selection without creating the hub', async () => {
    mkdirSync(join(io.homeDir, '.codex'))
    vi.mocked(io.prompts.multiselect).mockResolvedValue(undefined)

    await run()

    expect(io.stdout).toHaveBeenCalledWith('Setup cancelled.')
    expect(existsSync(hubDir)).toBe(false)
    expect(existsSync(pathFile)).toBe(false)
    expect(io.prompts.confirm).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })

  it('cancels at git confirmation without writing hub files', async () => {
    vi.mocked(io.prompts.confirm).mockResolvedValue(undefined)

    await run()

    expect(io.stdout).toHaveBeenCalledWith('Setup cancelled.')
    expect(existsSync(hubDir)).toBe(false)
    expect(existsSync(pathFile)).toBe(false)
    expect(select).not.toHaveBeenCalled()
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
    expect(select).toHaveBeenCalledOnce()
  })

  it('allows an empty agent selection', async () => {
    mkdirSync(join(io.homeDir, '.codex'))
    vi.mocked(io.prompts.multiselect).mockResolvedValue([])

    await run()

    expect(io.prompts.multiselect).toHaveBeenCalledOnce()
    expect((await loadHubConfig(await createCliContext({}, io))).targets).toEqual([])
  })

  it('puts the skills and instructions of all agents together without asking', async () => {
    const claudeHome = join(io.homeDir, '.claude')
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(claudeHome, 'shared', '# shared')
    writeSkill(claudeHome, 'claude-only', '# claude')
    writeFileSync(join(claudeHome, 'CLAUDE.md'), '# claude rules\n')
    writeSkill(codexHome, 'shared', '# shared')
    writeSkill(codexHome, 'codex-only', '# codex')
    writeFileSync(join(codexHome, 'AGENTS.md'), '# codex rules\n')
    // Git, the agents-hub skill, applying the plan.
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    await run()

    const output = vi.mocked(io.stdout).mock.calls.flat()
    expect(output).toContain('claude-code: + 2 skills')
    expect(output).toContain('codex: + 1 skill')
    expect(output).toContain('codex: = 1 skill (the hub already has the same)')
    expect(io.prompts.note).toHaveBeenCalledWith(
      expect.arrayContaining([
        '  update 2 skills (the current folders go to backups)',
        '  create 1 skill',
        '  update CLAUDE.md (the current file goes to backups)',
        'Every skill by name: agents-hub sync --dry-run',
      ]),
      'Plan',
    )
    // The only select is the menu after the setup.
    expect(select).toHaveBeenCalledOnce()
    expect(io.stdout).toHaveBeenCalledWith(
      'Every agent will read all of these instructions: instructions/claude-code.md, instructions/codex.md',
    )
    for (const home of [claudeHome, codexHome]) {
      for (const name of ['shared', 'claude-only', 'codex-only']) {
        expect(await inspectPath(join(home, 'skills', name))).toMatchObject({ kind: 'link' })
      }
    }
    const codexRules = readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')
    expect(codexRules).toContain('# claude rules')
    expect(codexRules).toContain('# codex rules')
  })

  it('keeps agents untouched until the plan is applied', async () => {
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(codexHome, 'notes', '# notes')
    writeFileSync(join(codexHome, 'AGENTS.md'), '# my rules\n')

    await run()

    expect(readFileSync(join(hubDir, 'skills', 'notes', 'SKILL.md'), 'utf8')).toBe('# notes')
    expect(readFileSync(join(hubDir, 'instructions', 'codex.md'), 'utf8')).toBe('# my rules\n')
    expect(await inspectPath(join(codexHome, 'skills', 'notes'))).toEqual({ kind: 'directory' })
    expect(readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')).toBe('# my rules\n')
    expect(io.stdout).toHaveBeenCalledWith('Run agents-hub sync when you are ready.')
  })

  it('asks which version to keep when a skill differs and gives it to every agent', async () => {
    const claudeHome = join(io.homeDir, '.claude')
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(claudeHome, 'notes', '# claude notes')
    writeSkill(codexHome, 'notes', '# codex notes')
    vi.mocked(select).mockResolvedValueOnce('1')
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    await run()

    expect(select).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('Skill "notes" has different versions'),
      [
        {
          value: '0',
          label: 'Version from claude-code',
          hint: join(claudeHome, 'skills', 'notes'),
        },
        { value: '1', label: 'Version from codex', hint: join(codexHome, 'skills', 'notes') },
      ],
    )
    for (const home of [claudeHome, codexHome]) {
      const text = readFileSync(join(home, 'skills', 'notes', 'SKILL.md'), 'utf8')
      expect(text).toBe('# codex notes')
    }
  })

  it('imports nothing when the version question is cancelled', async () => {
    writeSkill(join(io.homeDir, '.claude'), 'notes', '# claude notes')
    writeSkill(join(io.homeDir, '.codex'), 'notes', '# codex notes')
    vi.mocked(select).mockResolvedValueOnce(undefined)

    await run()

    expect(existsSync(join(hubDir, 'skills', 'notes'))).toBe(false)
    expect(io.prompts.note).not.toHaveBeenCalledWith(expect.any(Array), 'Plan')
    expect(io.stdout).toHaveBeenCalledWith('Run agents-hub sync when you are ready.')
  })

  it('connects imported skills and leaves status clean when confirmed', async () => {
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(codexHome, 'notes', '# notes')
    writeFileSync(join(codexHome, 'AGENTS.md'), '# my rules\n')
    vi.mocked(io.prompts.multiselect).mockResolvedValueOnce(['codex'])
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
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
    expect(select).toHaveBeenCalledOnce()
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
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(undefined)

    await run()

    expect(await inspectPath(join(codexHome, 'skills', 'notes'))).toEqual({ kind: 'directory' })
    expect(readFileSync(join(codexHome, 'AGENTS.md'), 'utf8')).toBe('# my rules\n')
    expect(io.stdout).toHaveBeenCalledWith('Run agents-hub sync when you are ready.')
    expect(select).not.toHaveBeenCalled()
  })

  it('shows sync failures and stops before the menu', async () => {
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(codexHome, 'notes', '# notes')
    vi.mocked(io.prompts.multiselect).mockResolvedValueOnce(['codex'])
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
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
    expect(select).not.toHaveBeenCalled()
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
    expect(select).not.toHaveBeenCalled()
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
    expect(select).not.toHaveBeenCalled()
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

describe('hub from another computer', { timeout: GIT_TEST_TIMEOUT }, () => {
  let serverDir: string

  beforeEach(async () => {
    serverDir = join(tempDir(), 'server')
    selectStart.mockResolvedValue('clone')
    vi.mocked(io.prompts.text).mockResolvedValueOnce(serverDir)
    await createSkillRepo(serverDir)
  })

  it('clones it, adds the skills of this computer and connects the agents', async () => {
    const codexHome = join(io.homeDir, '.codex')
    writeSkill(codexHome, 'notes', '# notes')
    writeFileSync(
      join(serverDir, SHARED_CONFIG_FILE),
      'version: 1\nworkspaces:\n  personal: {}\ntargets:\n  - { agent: codex, workspace: personal }\n',
    )
    await commitSkills(serverDir, { seo: '# seo' })
    // The agents-hub skill, applying the plan.
    vi.mocked(io.prompts.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await run()

    expect(io.stdout).toHaveBeenCalledWith(`Cloned the hub into ${hubDir}.`)
    expect(readFileSync(pathFile, 'utf8').trim()).toBe(hubDir)
    expect(io.prompts.multiselect).not.toHaveBeenCalled()
    for (const name of ['seo', 'notes']) {
      expect(await inspectPath(join(codexHome, 'skills', name))).toMatchObject({ kind: 'link' })
    }
    expect(select).toHaveBeenCalledOnce()
  })

  it('reports a repository that is not a hub and stops', async () => {
    await commitSkills(serverDir, { seo: '# seo' })

    await run()

    expect(io.stderr).toHaveBeenCalledWith(expect.stringContaining('is not a hub'))
    expect(existsSync(hubDir)).toBe(false)
    expect(existsSync(pathFile)).toBe(false)
    expect(select).not.toHaveBeenCalled()
  })

  it('cancels at the address without asking for a folder', async () => {
    vi.mocked(io.prompts.text).mockReset().mockResolvedValue(undefined)

    await run()

    expect(io.prompts.text).toHaveBeenCalledOnce()
    expect(io.stdout).toHaveBeenCalledWith('Setup cancelled.')
    expect(existsSync(hubDir)).toBe(false)
  })
})

describe('autosync question', () => {
  let claudeSettings: string

  beforeEach(() => {
    claudeSettings = join(io.homeDir, '.claude', 'settings.json')
    mkdirSync(join(io.homeDir, '.claude'))
    vi.mocked(io.prompts.multiselect).mockResolvedValue(['claude-code'])
  })

  // Git, the agents-hub skill, applying the plan, autosync.
  function answerAutosync(answer: boolean | undefined): void {
    vi.mocked(io.prompts.confirm)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(answer)
  }

  async function readChoice(): Promise<boolean | undefined> {
    return (await loadMachineSettings(await createCliContext({}, io))).isAutosyncOn
  }

  function expectCompleteSetup(): void {
    expect(io.prompts.note).toHaveBeenLastCalledWith(
      expect.arrayContaining(['agents-hub settings autosync on|off to change autosync']),
      'Setup complete',
    )
  }

  it('turns autosync on', async () => {
    answerAutosync(true)

    await run()

    expect(io.prompts.confirm).toHaveBeenLastCalledWith(
      'Turn on autosync? It syncs after every change, runs in the background and starts with the system. Turn it off any time: agents-hub settings autosync off',
    )
    expect(io.stdout).toHaveBeenCalledWith(
      'autosync on: it runs in the background and starts with the system',
    )
    expect(autostart.command?.args.at(-1)).toBe('watch')
    expect(await readChoice()).toBe(true)
    expect(readFileSync(claudeSettings, 'utf8')).toContain('sync --auto')
    expectCompleteSetup()
  })

  it('turns autosync off and removes the hooks when declined', async () => {
    answerAutosync(false)

    await run()

    expect(io.stdout).toHaveBeenCalledWith('autosync off: from now on only you start a sync')
    expect(await readChoice()).toBe(false)
    expect(readFileSync(claudeSettings, 'utf8')).not.toContain('sync --auto')
    expectCompleteSetup()
  })

  it('saves no choice when cancelled and still completes the setup', async () => {
    answerAutosync(undefined)

    await run()

    expect(await readChoice()).toBeUndefined()
    expect(autostart.command).toBeUndefined()
    expect(readFileSync(claudeSettings, 'utf8')).toContain('sync --auto')
    expectCompleteSetup()
  })

  it('says that only hooks sync where autostart is not supported', async () => {
    system.autostart = undefined
    answerAutosync(true)

    await run()

    expect(io.prompts.confirm).toHaveBeenLastCalledWith(
      'Turn on autosync? Only hooks of the agents and git will sync: background sync is not supported on this system yet. Turn it off any time: agents-hub settings autosync off',
    )
    expect(io.stdout).toHaveBeenCalledWith(
      'autosync on, but only hooks sync, there is no background process',
    )
    expect(io.stderr).not.toHaveBeenCalled()
  })

  it('warns about a failure and completes the setup', async () => {
    autostart.error = new Error('access denied')
    answerAutosync(true)

    await run()

    expect(vi.mocked(io.stderr).mock.calls.flat()).toEqual([
      'error: autostart was not changed: access denied',
      'warning: The agents are connected, but autosync was not fully turned on. Try again: agents-hub settings autosync on',
    ])
    expectCompleteSetup()
    expect(select).toHaveBeenCalledOnce()
  })

  it('does not ask again after a choice on this computer', async () => {
    answerAutosync(false)
    await run()
    vi.mocked(io.prompts.confirm).mockClear()
    // The hub exists now: the agents-hub skill, applying the plan.
    vi.mocked(io.prompts.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await run(['init'])

    expect(io.prompts.confirm).toHaveBeenCalledTimes(2)
    expect(await readChoice()).toBe(false)
  })
})
