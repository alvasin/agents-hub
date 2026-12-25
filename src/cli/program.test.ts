import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import packageJson from '../../package.json' with { type: 'json' }
import { LOCAL_CONFIG_FILE, SHARED_CONFIG_FILE } from '../core/config/load-config'
import { LOCK_FILE } from '../core/sources/lock-file'
import { commitSkills, createSkillRepo, GIT_TEST_TIMEOUT } from '../testing/git-repo'
import { useTempDir } from '../testing/temp-dir'
import { createTheme } from './output/theme'
import { createProgram } from './program'
import { type CliIo, createProcessIo } from './runtime/cli-io'
import { quoteArgument } from './runtime/print-command'
import { type Prompts, prompts } from './runtime/prompts'

const tempDir = useTempDir('cli')
let hubDir: string
let codexHome: string

interface RunResult {
  exitCode: number
  stdout: string[]
  stderr: string[]
}

function fakePrompts(
  answers: Partial<Pick<Prompts, 'text' | 'select' | 'multiselect' | 'confirm'>> = {},
) {
  const events: string[] = []
  const fake: Prompts = {
    confirm: answers.confirm ?? (async () => undefined),
    text: answers.text ?? (async () => undefined),
    select: answers.select ?? (async () => undefined),
    multiselect: answers.multiselect ?? (async () => undefined),
    spinner(message) {
      events.push(`start: ${message}`)
      return {
        stop(text, isFailure) {
          events.push(`stop: ${text} (failure: ${isFailure === true})`)
        },
      }
    },
    note(lines, title) {
      events.push(`note: ${title}: ${lines.join(' | ')}`)
    },
  }

  return { fake, events }
}

async function run(
  args: string[],
  env: Record<string, string> = {},
  answers?: Prompts,
): Promise<RunResult> {
  const result: RunResult = { exitCode: 0, stdout: [], stderr: [] }
  const configHome = join(tempDir(), 'config')
  const io: CliIo = {
    cwd: tempDir(),
    homeDir: join(tempDir(), 'user'),
    env: { APPDATA: configHome, XDG_CONFIG_HOME: configHome, ...env },
    stdout: (text) => result.stdout.push(text),
    stderr: (text) => result.stderr.push(text),
    now: () => new Date('2026-12-14T10:00:00Z'),
    prompts: answers ?? prompts,
    isInteractive: answers !== undefined,
    theme: createTheme(false),
  }
  const program = createProgram(io, (code) => {
    result.exitCode = code
  })

  await program.parseAsync(['node', 'agents-hub', ...args])

  return result
}

beforeEach(() => {
  hubDir = join(tempDir(), 'hub')
  codexHome = join(tempDir(), 'codex')

  mkdirSync(join(hubDir, 'instructions'), { recursive: true })
  writeFileSync(join(hubDir, 'instructions', 'AGENTS.md'), '# base')
  mkdirSync(join(hubDir, 'skills', 'seo'), { recursive: true })
  writeFileSync(join(hubDir, 'skills', 'seo', 'SKILL.md'), '# seo')
  writeFileSync(
    join(hubDir, SHARED_CONFIG_FILE),
    'version: 1\nworkspaces:\n  personal:\n    instructions: [instructions/AGENTS.md]\n',
  )
  writeFileSync(
    join(hubDir, LOCAL_CONFIG_FILE),
    `targets:\n  - { agent: codex, workspace: personal, home: ${JSON.stringify(codexHome)} }\n`,
  )
  mkdirSync(codexHome)
})

describe('createProgram', () => {
  it('reports the package version and name', () => {
    const program = createProgram()

    expect(program.version()).toBe(packageJson.version)
    expect(program.name()).toBe('agents-hub')
  })
})

describe('main menu', () => {
  it('runs status and returns to the menu before quitting', async () => {
    const choices = ['status', 'quit']
    const { fake } = fakePrompts({ select: async () => choices.shift() })

    const result = await run(['--hub', hubDir], {}, fake)

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toEqual([
      `codex (${codexHome})`,
      '  0 up to date',
      '  create AGENTS.md',
      `  create ${join('skills', 'seo')}`,
      'Skills: 1 shared',
      expect.stringMatching(/^Autosync: on \(not chosen here/),
    ])
    expect(choices).toEqual([])
  })

  it('exits successfully when the menu is cancelled', async () => {
    const { fake } = fakePrompts()
    const result = await run(['--hub', hubDir], {}, fake)

    expect(result).toEqual({ exitCode: 0, stdout: [], stderr: [] })
  })

  it('returns to the menu after an action fails', async () => {
    writeFileSync(join(hubDir, SHARED_CONFIG_FILE), 'version: 2\n')
    const choices = ['status', 'quit']
    const { fake } = fakePrompts({ select: async () => choices.shift() })

    const result = await run(['--hub', hubDir], {}, fake)

    expect(result.exitCode).toBe(0)
    expect(result.stderr.join('\n')).toContain('Invalid config')
    expect(choices).toEqual([])
  })

  it('asks for a search query and returns to the menu on cancellation', async () => {
    const choices = ['search', 'quit']
    const questions: string[] = []
    const { fake } = fakePrompts({
      select: async () => choices.shift(),
      text: async (message) => {
        questions.push(message)
        return undefined
      },
    })

    const result = await run(['--hub', hubDir], {}, fake)

    expect(result.exitCode).toBe(0)
    expect(questions).toEqual(['Enter query'])
    expect(result.stdout).toContain('Cancelled.')
    expect(choices).toEqual([])
  })

  it('reports when there are no sources to remove', async () => {
    const choices = ['remove', 'quit']
    const { fake } = fakePrompts({ select: async () => choices.shift() })
    const result = await run(['--hub', hubDir], {}, fake)

    expect(result.stdout).toContain('No remote sources configured.')
    expect(result.exitCode).toBe(0)
    expect(choices).toEqual([])
  })

  it('offers configured remote sources for removal', async () => {
    const sharedPath = join(hubDir, SHARED_CONFIG_FILE)
    writeFileSync(
      sharedPath,
      `${readFileSync(sharedPath, 'utf8')}sources:\n  remote:\n    - { github: owner/repo }\n`,
    )
    const choices = ['remove', undefined, 'quit']
    const offered: { value: string; label: string }[][] = []
    const { fake } = fakePrompts({
      select: async (_message, options) => {
        offered.push(options)
        return choices.shift()
      },
    })

    const result = await run(['--hub', hubDir], {}, fake)

    expect(result.exitCode).toBe(0)
    expect(offered[1]).toEqual([
      { value: 'owner/repo', label: 'owner/repo' },
      { value: 'back', label: 'Back' },
    ])
    expect(choices).toEqual([])
  })

  it.each([
    { name: 'the question is declined', source: 'owner/repo', askedDefaults: [false] },
    { name: 'Back is chosen', source: 'back', askedDefaults: [] },
  ])('keeps the source when $name', async ({ source, askedDefaults }) => {
    const sharedPath = join(hubDir, SHARED_CONFIG_FILE)
    writeFileSync(
      sharedPath,
      `${readFileSync(sharedPath, 'utf8')}sources:\n  remote:\n    - { github: owner/repo }\n`,
    )
    const choices = ['remove', source, 'quit']
    const defaults: (boolean | undefined)[] = []
    const { fake } = fakePrompts({
      select: async () => choices.shift(),
      confirm: async (_message, options) => {
        defaults.push(options?.defaultValue)
        return false
      },
    })

    await run(['--hub', hubDir], {}, fake)

    expect(defaults).toEqual(askedDefaults)
    expect(readFileSync(sharedPath, 'utf8')).toContain('owner/repo')
    expect(choices).toEqual([])
  })

  it('removes a selected source and returns to the menu', async () => {
    const sharedPath = join(hubDir, SHARED_CONFIG_FILE)
    writeFileSync(
      sharedPath,
      `${readFileSync(sharedPath, 'utf8')}sources:\n  remote:\n    - { github: owner/repo }\n`,
    )
    const choices = ['remove', 'owner/repo', 'quit']
    const { fake } = fakePrompts({
      select: async () => choices.shift(),
      confirm: async () => true,
    })

    const result = await run(['--hub', hubDir], {}, fake)

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('removed owner/repo')
    expect(readFileSync(sharedPath, 'utf8')).not.toContain('owner/repo')
    expect(choices).toEqual([])
  })

  it('shows why a skill is not shared and shares it from the library', async () => {
    const skillDir = join(codexHome, 'skills', 'notes')
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), '# notes')
    const choices = ['skills', 'only in codex', 'notes', 'sync', 'quit']
    const { fake, events } = fakePrompts({ select: async () => choices.shift() })

    await run(['--hub', hubDir], {}, fake)

    expect(events[0]).toBe(
      `note: notes: new, shared with every agent after the next sync | ${skillDir}`,
    )
    expect(existsSync(join(hubDir, 'skills', 'notes', 'SKILL.md'))).toBe(true)
    expect(choices).toEqual([])
  })

  it('chooses the content of a skill that differs from the library', async () => {
    const skillDir = join(codexHome, 'skills', 'seo')
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), '# my seo')
    const choices = ['skills', 'with different content', 'seo', 'keep', 'codex', 'quit']
    const { fake } = fakePrompts({ select: async () => choices.shift() })

    const result = await run(['--hub', hubDir], {}, fake)

    expect(result.stdout).toContain('kept seo from codex')
    expect(readFileSync(join(hubDir, 'skills', 'seo', 'SKILL.md'), 'utf8')).toBe('# my seo')
    expect(choices).toEqual([])
  })

  it('goes back through the library level by level', async () => {
    const choices = ['skills', 'shared', 'seo', 'back', 'back', 'back', 'quit']
    const questions: string[] = []
    const { fake } = fakePrompts({
      select: async (message) => {
        questions.push(message)
        return choices.shift()
      },
    })

    await run(['--hub', hubDir], {}, fake)

    expect(questions).toEqual([
      'What would you like to do?',
      'Skills library',
      'Shared by all agents',
      'What to do with seo?',
      'Shared by all agents',
      'Skills library',
      'What would you like to do?',
    ])
  })

  it('names the choices when --from is missing without a terminal', async () => {
    mkdirSync(join(codexHome, 'skills', 'seo'), { recursive: true })
    writeFileSync(join(codexHome, 'skills', 'seo', 'SKILL.md'), '# my seo')

    const result = await run(['--hub', hubDir, '--no-interactive', 'skills', 'keep', 'seo'])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toEqual(["error: missing option '--from', one of: hub, codex"])
  })

  it('disables then enables a skill from the skills menu', async () => {
    const sharedPath = join(hubDir, SHARED_CONFIG_FILE)
    const choices = [
      ...['skills', 'shared', 'seo', 'disable'],
      ...['skills', 'disabled', 'seo', 'enable'],
      'quit',
    ]
    const { fake } = fakePrompts({ select: async () => choices.shift() })

    const result = await run(['--hub', hubDir], {}, fake)

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('disabled seo')
    expect(result.stdout).toContain('enabled seo')
    expect(readFileSync(sharedPath, 'utf8')).not.toContain('exclude')
    expect(choices).toEqual([])
  })

  it.each([{ args: [] }, { args: ['--json'] }, { args: ['--no-interactive'] }])(
    'keeps help without interactivity: %j',
    async ({ args }) => {
      const io = createProcessIo()
      io.isInteractive = args.length > 0
      const program = createProgram(io)
      let errorOutput = ''
      program
        .configureOutput({
          writeErr: (text) => {
            errorOutput += text
          },
        })
        .exitOverride()

      await expect(program.parseAsync(['node', 'agents-hub', ...args])).rejects.toMatchObject({
        code: 'commander.help',
        exitCode: 1,
      })
      expect(errorOutput).toBe(program.helpInformation())
    },
  )
})

describe('init command', () => {
  it('creates a hub that later commands find without --hub', async () => {
    const newHub = join(tempDir(), 'new-hub')

    const init = await run(['init', newHub])
    const status = await run(['status'])

    expect(init.stdout[0]).toBe(`hub: ${newHub}`)
    expect(status.exitCode).toBe(0)
  })

  it('reads ~ as the home folder, for shells that leave it as it is', async () => {
    const init = await run(['init', '~/new-hub'])

    expect(init.stdout[0]).toBe(`hub: ${join(tempDir(), 'user', 'new-hub')}`)
  })
})

describe('sync command', () => {
  it('shows progress and a framed summary in interactive mode', async () => {
    const { fake, events } = fakePrompts()
    const result = await run(['--hub', hubDir, 'sync', '--dry-run'], {}, fake)

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toEqual([])
    expect(events).toEqual([
      'start: Planning the sync',
      'stop: Dry run: nothing changed (failure: false)',
      `note: Plan: codex (${codexHome}) |   create AGENTS.md |   create ${join('skills', 'seo')}`,
    ])
  })

  it('says that a real sync is complete', async () => {
    const { fake, events } = fakePrompts()
    await run(['--hub', hubDir, 'sync'], {}, fake)

    expect(events).toEqual([
      'start: Syncing agents',
      'stop: Sync complete (failure: false)',
      'note: Sync: codex: 2 created',
    ])
  })

  it('stops the spinner on failure', async () => {
    const { fake, events } = fakePrompts()
    const result = await run(['--hub', hubDir, 'sync', '--target', 'unknown'], {}, fake)

    expect(result.exitCode).toBe(1)
    expect(result.stderr[0]).toContain('unknown')
    expect(events).toEqual(['start: Syncing agents', 'stop: Failed to sync agents (failure: true)'])
  })

  it('keeps ordinary output when interactivity is disabled', async () => {
    const { fake, events } = fakePrompts()
    const result = await run(['--hub', hubDir, '--no-interactive', 'sync', '--dry-run'], {}, fake)

    expect(events).toEqual([])
    expect(result.stdout).toEqual([
      `codex (${codexHome})`,
      '  create AGENTS.md',
      `  create ${join('skills', 'seo')}`,
    ])
  })

  it('honors quiet mode in an interactive terminal', async () => {
    const { fake, events } = fakePrompts()
    const result = await run(['--hub', hubDir, 'sync', '--quiet', '--dry-run'], {}, fake)

    expect(result.stdout).toEqual([])
    expect(events).toEqual([])
  })

  it('links skills into ~/.agents for codex in shared mode', async () => {
    const agentsHome = join(tempDir(), 'agents')
    mkdirSync(agentsHome)
    writeFileSync(
      join(hubDir, LOCAL_CONFIG_FILE),
      `targets:
  - { agent: codex, workspace: personal, home: ${JSON.stringify(codexHome)}, options: { skillsLocation: shared } }
  - { agent: agents-shared, workspace: personal, home: ${JSON.stringify(agentsHome)} }
`,
    )

    await run(['--hub', hubDir, 'sync'])

    expect(existsSync(join(codexHome, 'AGENTS.md'))).toBe(true)
    expect(existsSync(join(codexHome, 'skills'))).toBe(false)
    expect(existsSync(join(agentsHome, 'skills', 'seo', 'SKILL.md'))).toBe(true)
  })

  it('shows the plan on a dry run', async () => {
    const result = await run(['--hub', hubDir, 'sync', '--dry-run'])

    expect(result.stdout).toEqual([
      `codex (${codexHome})`,
      '  create AGENTS.md',
      `  create ${join('skills', 'seo')}`,
    ])
    expect(result.exitCode).toBe(0)
  })

  it('prints only the skill reload request when run from the SessionStart hook', async () => {
    const result = await run(['--hub', hubDir, 'sync', '--quiet', '--reload-skills'])

    expect(result.stdout.map((line) => JSON.parse(line))).toEqual([
      { hookSpecificOutput: { hookEventName: 'SessionStart', reloadSkills: true } },
    ])
  })

  it('syncs and reports what changed, then finds nothing to do', async () => {
    const first = await run(['--hub', hubDir, 'sync'])
    const second = await run(['--hub', hubDir, 'sync'])

    expect(first.stdout).toEqual(['codex: 2 created'])
    expect(second.stdout).toEqual(['codex: 2 up to date'])
  })

  it('finds the hub through AGENTS_HUB_DIR and prints JSON', async () => {
    const result = await run(['--json', 'sync', '--dry-run'], { AGENTS_HUB_DIR: hubDir })

    const output = JSON.parse(result.stdout.join('\n'))
    expect(output.targets[0].kind).toBe('planned')
    expect(output.warnings).toEqual([])
  })

  it('explains how to create a hub when none is found', async () => {
    const result = await run(['sync'])

    expect(result.exitCode).toBe(1)
    expect(result.stderr[0]).toContain('Run "agents-hub init"')
  })

  it('reports an expected error as JSON with its code', async () => {
    const result = await run(['--hub', hubDir, '--json', 'sync', '--target', 'cursor'])

    expect(JSON.parse(result.stdout.join('\n')).error.code).toBe('SYNC_UNKNOWN_TARGET')
    expect(result.exitCode).toBe(1)
  })
})

describe('status command', () => {
  it('shows what is up to date and what waits for sync', async () => {
    await run(['--hub', hubDir, 'sync'])
    writeFileSync(join(hubDir, 'instructions', 'AGENTS.md'), '# changed')

    const result = await run(['--hub', hubDir, 'status'])

    expect(result.stdout).toEqual([
      `codex (${codexHome})`,
      '  1 up to date',
      '  update AGENTS.md',
      'Skills: 1 shared',
      expect.stringMatching(/^Autosync: on \(not chosen here/),
    ])
  })

  it('says that no agents are connected instead of printing nothing', async () => {
    writeFileSync(join(hubDir, LOCAL_CONFIG_FILE), 'targets: []\n')

    const result = await run(['--hub', hubDir, 'status'])

    expect(result.stdout).toEqual([
      'No agents are connected. Run "agents-hub" to set them up.',
      expect.stringMatching(/^Autosync: on \(not chosen here/),
    ])
  })
})

describe('import command', () => {
  it('copies an agent skill into the hub and tells what to do next', async () => {
    mkdirSync(join(codexHome, 'skills', 'notes'), { recursive: true })
    writeFileSync(join(codexHome, 'skills', 'notes', 'SKILL.md'), '# notes')

    const result = await run(['--hub', hubDir, 'import'])

    expect(result.stdout).toEqual([
      `codex: + skill notes (from ${join(codexHome, 'skills', 'notes')})`,
      'Next: "agents-hub sync" backs up the originals and replaces them with links.',
    ])
    expect(existsSync(join(hubDir, 'skills', 'notes', 'SKILL.md'))).toBe(true)
  })
})

describe('eject command', () => {
  it('previews and ejects a local override without ejecting the other target', async () => {
    const sharedPath = join(hubDir, SHARED_CONFIG_FILE)
    writeFileSync(
      sharedPath,
      `${readFileSync(sharedPath, 'utf8')}targets:
  - { agent: codex, workspace: personal }
  - { agent: claude-code, workspace: personal }
`,
    )
    const original = await run(['--hub', hubDir, 'sync', '--target', 'codex'])
    expect(original.exitCode).toBe(0)
    const instructions = join(codexHome, 'AGENTS.md')

    const args = ['--hub', hubDir, '--json', 'eject', '--target', 'codex']
    const preview = await run([...args, '--dry-run'])
    expect(preview.exitCode).toBe(0)
    expect(JSON.parse(preview.stdout.join('\n')).targetIds).toEqual(['codex'])
    expect(readFileSync(instructions, 'utf8')).toContain('Generated by agents-hub')

    const applied = await run(args)
    expect(applied).toEqual(preview)
    expect(readFileSync(instructions, 'utf8')).toBe('# base\n')
    expect(readFileSync(sharedPath, 'utf8')).toContain('claude-code')
    expect(readFileSync(sharedPath, 'utf8')).not.toContain('codex')
    expect(readFileSync(join(hubDir, LOCAL_CONFIG_FILE), 'utf8')).toBe('targets: []\n')

    const sync = await run(['--hub', hubDir, 'sync', '--target', 'codex'])
    expect(sync.exitCode).toBe(1)
    expect(sync.stderr.join('\n')).toContain('codex')
  })
})

describe('eject output', () => {
  it('names every change in a dry run and only counts them afterwards', async () => {
    await run(['--hub', hubDir, 'sync'])

    const preview = await run(['--hub', hubDir, 'eject', '--dry-run'])
    const applied = await run(['--hub', hubDir, 'eject'])

    expect(preview.stdout.join('\n')).toContain(join(codexHome, 'skills', 'seo'))
    expect(applied.stdout).toEqual(['disconnected codex: keeps 1 skill and the instructions'])
  })

  it('still names a file the user changed', async () => {
    await run(['--hub', hubDir, 'sync'])
    const instructions = join(codexHome, 'AGENTS.md')
    writeFileSync(instructions, '# mine\n')

    const { stdout } = await run(['--hub', hubDir, 'eject'])

    expect(stdout).toEqual([
      'disconnected codex: keeps 1 skill',
      `  codex: keep user-modified entry: ${instructions}`,
    ])
  })

  it('says when there is nothing to eject', async () => {
    await run(['--hub', hubDir, 'eject'])

    expect((await run(['--hub', hubDir, 'eject'])).stdout).toEqual(['nothing to eject'])
  })
})

describe('source commands', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('prompts for a source and prints the equivalent command', async () => {
    const repoDir = join(tempDir(), 'prompt-repo')
    await createSkillRepo(repoDir)
    await commitSkills(repoDir, { review: '# review' })
    const { fake: answers } = fakePrompts({ text: async () => repoDir })
    const result = await run(['--hub', hubDir, 'add'], {}, answers)
    expect(result.exitCode).toBe(0)
    expect(result.stdout[0]).toContain('→ agents-hub --hub')
    expect(result.stdout[0]).toContain(repoDir)
    expect(existsSync(join(codexHome, 'skills', 'review', 'SKILL.md'))).toBe(true)
  })

  it('cancels a prompt without performing the command', async () => {
    const { fake: answers } = fakePrompts()
    const result = await run(['add'], {}, answers)
    expect(result).toEqual({ exitCode: 0, stdout: ['Cancelled.'], stderr: [] })
  })

  it('keeps the commander error for missing arguments without interaction', async () => {
    const result = await run(['add'])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toEqual(["error: missing required argument 'source'"])

    const search = await run(['--json', 'search'])
    expect(search.exitCode).toBe(1)
    expect(search.stderr).toEqual(["error: missing required argument 'query'"])
  })

  it('adds, previews, updates and removes a remote source', async () => {
    const repoDir = join(tempDir(), 'repo')
    await createSkillRepo(repoDir)
    await commitSkills(repoDir, { review: '# review v1', lint: '# lint' })
    const linkedReview = join(codexHome, 'skills', 'review', 'SKILL.md')

    const added = await run(['--hub', hubDir, 'add', repoDir, '--skills', 'review'])
    expect(added.exitCode).toBe(0)
    expect(readFileSync(linkedReview, 'utf8')).toBe('# review v1')
    expect(existsSync(join(codexHome, 'skills', 'lint'))).toBe(false)

    await commitSkills(repoDir, { review: '# review v2' })
    const preview = await run(['--hub', hubDir, 'update', '--dry-run'])
    expect(preview.stdout.slice(1)).toEqual([
      '  ~ review',
      'Dry run: nothing changed. Run "agents-hub update" to apply.',
    ])
    expect(readFileSync(linkedReview, 'utf8')).toBe('# review v1')

    await run(['--hub', hubDir, 'update'])
    expect(readFileSync(linkedReview, 'utf8')).toBe('# review v2')
    expect((await run(['--hub', hubDir, 'update'])).stdout[0]).toBe('all sources are up to date')

    const sourceId = added.stdout[0]?.replace('added ', '') ?? ''
    await run(['--hub', hubDir, 'remove', sourceId])
    expect(existsSync(join(codexHome, 'skills', 'review'))).toBe(false)
    expect(readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')).not.toContain('repo')
    expect(readFileSync(join(hubDir, LOCK_FILE), 'utf8')).not.toContain('commit')
  })

  it('leaves the config as it was when the source cannot be downloaded', async () => {
    const configBefore = readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')

    const result = await run(['--hub', hubDir, 'add', join(tempDir(), 'nowhere')])

    expect(result.exitCode).toBe(1)
    expect(result.stderr.join('\n')).toContain('Cannot download source')
    expect(readFileSync(join(hubDir, SHARED_CONFIG_FILE), 'utf8')).toBe(configBefore)
  })
})

describe('doctor command', () => {
  it('reports a missing agent home and changes waiting for sync', async () => {
    writeFileSync(
      join(hubDir, LOCAL_CONFIG_FILE),
      `targets:
  - { agent: codex, workspace: personal, home: ${JSON.stringify(codexHome)} }
  - { id: codex-work, agent: codex, workspace: personal, home: ${JSON.stringify(join(tempDir(), 'missing'))} }
`,
    )

    const result = await run(['--hub', hubDir, '--json', 'doctor'])

    const codes = JSON.parse(result.stdout.join('\n')).diagnostics.map(
      (diagnostic: { code: string }) => diagnostic.code,
    )
    expect(codes).toEqual([
      'CONFIG_OK',
      'CODEX_HOME_SKILLS_DEPRECATED',
      'TARGET_OUT_OF_SYNC',
      'TARGET_HOME_MISSING',
    ])
    expect(result.exitCode).toBe(0)
  })

  it('fails on a broken config', async () => {
    writeFileSync(join(hubDir, SHARED_CONFIG_FILE), 'version: 2\n')

    const result = await run(['--hub', hubDir, 'doctor'])

    expect(result.stdout[0]).toMatch(/^error .*Invalid config/)
    expect(result.exitCode).toBe(1)
  })
})

describe('search command', () => {
  let catalog: Server

  // A local stand-in for skills.sh with 11 skills of one repository.
  async function startCatalog(): Promise<string> {
    const skills = Array.from({ length: 11 }, (_, index) => ({
      source: 'owner/marketing',
      skillId: `skill-${index + 1}`,
      installs: 1500,
    }))
    catalog = createServer((request, response) => {
      if (request.url?.startsWith('/api/search')) {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ skills }))
        return
      }

      if (request.url === '/owner/marketing/HEAD/skills/skill-1/SKILL.md') {
        response.writeHead(200, { 'Content-Type': 'text/plain' })
        response.end('---\nname: skill-1\ndescription: A useful skill\n---\n')
        return
      }

      response.writeHead(404)
      response.end()
    })
    await new Promise<void>((resolve) => catalog.listen(0, '127.0.0.1', resolve))

    return `http://127.0.0.1:${(catalog.address() as AddressInfo).port}`
  }

  afterEach(async () => {
    await new Promise((resolve) => catalog.close(resolve))
  })

  it('shows a page of skills, marks installed ones and how to get the next page', async () => {
    const sharedPath = join(hubDir, SHARED_CONFIG_FILE)
    writeFileSync(
      sharedPath,
      `${readFileSync(sharedPath, 'utf8')}sources:\n  remote:\n    - { github: owner/marketing, skills: [skill-1] }\n`,
    )
    const url = await startCatalog()
    const env = { AGENTS_HUB_SKILLS_SH_URL: url, AGENTS_HUB_RAW_GITHUB_URL: url }

    const result = await run(['--hub', hubDir, 'search', 'seo', 'audit'], env)

    expect(result.stdout[0]).toBe('skill-1   owner/marketing      2k  installed')
    expect(result.stdout[1]).toBe('  A useful skill')
    expect(result.stdout[2]).toBe(
      'skill-2   owner/marketing      2k  agents-hub add github:owner/marketing --skills skill-2',
    )
    expect(result.stdout.slice(-3)).toEqual([
      '',
      'page 1',
      'next: agents-hub search seo audit --page 2',
    ])
    expect(result.exitCode).toBe(0)
  })

  it('splits a prompted search query into words', async () => {
    const url = await startCatalog()
    const env = { AGENTS_HUB_SKILLS_SH_URL: url, AGENTS_HUB_RAW_GITHUB_URL: url }
    const { fake: answers } = fakePrompts({ text: async () => '  seo   audit  ' })

    const result = await run(['--hub', hubDir, 'search'], env, answers)

    expect(result.exitCode).toBe(0)
    expect(result.stdout[0]).toBe(`→ agents-hub --hub ${quoteArgument(hubDir)} search seo audit`)
    expect(result.stdout[1]).toBe('Cancelled.')
  })

  it('passes the selected search result to add', async () => {
    const sharedPath = join(hubDir, SHARED_CONFIG_FILE)
    writeFileSync(
      sharedPath,
      `${readFileSync(sharedPath, 'utf8')}sources:\n  remote:\n    - { github: owner/marketing }\n`,
    )
    const url = await startCatalog()
    const env = { AGENTS_HUB_SKILLS_SH_URL: url, AGENTS_HUB_RAW_GITHUB_URL: url }
    const choices = ['0', 'install']
    const { fake: answers } = fakePrompts({ select: async () => choices.shift() })

    const result = await run(['--hub', hubDir, 'search', 'seo'], env, answers)

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain(
      `→ agents-hub --hub ${quoteArgument(hubDir)} add owner/marketing --skills skill-1`,
    )
    expect(result.stderr).toEqual(['error: Source "owner/marketing" is already in the config'])
  })

  it('prints the last page as JSON', async () => {
    const url = await startCatalog()
    const env = { AGENTS_HUB_SKILLS_SH_URL: url, AGENTS_HUB_RAW_GITHUB_URL: url }

    const result = await run(['--hub', hubDir, '--json', 'search', 'seo', '--page', '2'], env)

    const output = JSON.parse(result.stdout.join('\n'))
    expect(output).toMatchObject({ provider: 'skills.sh', page: 2, hasNextPage: false })
    expect(output.results.map((skill: { skillId: string }) => skill.skillId)).toEqual(['skill-11'])
  })
})
