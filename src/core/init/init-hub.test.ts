import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { runGit } from '../../platform/git'
import { commitSkills, GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { loadHubConfig, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { findHubDir } from '../hub-location'
import { saveMachineSettings } from '../machine-settings'
import { installSyncHooks } from './git-hooks'
import { createGitRepository } from './git-repository'
import { findInstalledAgents, hasHubConfig, initHub } from './init-hub'

const tempDir = useTempDir('init')
let hubDir: string
let userHome: string
let context: HubContext

beforeEach(() => {
  hubDir = join(tempDir(), 'hub')
  userHome = join(tempDir(), 'user')
  mkdirSync(join(userHome, '.codex'), { recursive: true })
  mkdirSync(join(userHome, '.agents'), { recursive: true })

  const configDir = join(tempDir(), 'config')
  context = {
    ...createTestContext(hubDir),
    environment: { homeDir: userHome, env: { APPDATA: configDir, XDG_CONFIG_HOME: configDir } },
  }
})

function readHubFile(name: string): string {
  return readFileSync(join(hubDir, name), 'utf8')
}

describe('initHub', () => {
  it('writes the selected agents in order, including opt-in agents', async () => {
    await initHub(context, { agents: ['agents-shared', 'codex', 'claude-code'] })

    expect(readHubFile(SHARED_CONFIG_FILE)).toContain('- { agent: codex, workspace: personal }')
    const { targets } = await loadHubConfig(context)
    expect(targets).toMatchObject([
      { agent: 'agents-shared', workspace: 'personal' },
      { agent: 'codex', workspace: 'personal' },
      { agent: 'claude-code', workspace: 'personal' },
    ])
  })

  it('writes no targets for an empty selection', async () => {
    await initHub(context, { agents: [] })

    expect((await loadHubConfig(context)).targets).toEqual([])
  })

  it('creates a hub with targets for installed agents and remembers its folder', async () => {
    const result = await initHub(context)

    expect(readHubFile(SHARED_CONFIG_FILE)).toContain('- { agent: codex, workspace: personal }')
    expect(readHubFile(SHARED_CONFIG_FILE)).not.toContain('claude-code')
    expect(readHubFile(SHARED_CONFIG_FILE)).not.toContain('agents-shared')
    expect(readHubFile('.gitignore')).toBe('.hub/\nagents-hub.local.yaml\n')
    expect(readHubFile('.gitattributes')).toBe('* -text\n')
    expect(readHubFile('instructions/AGENTS.md')).toBe('# Instructions for all agents\n')
    expect(result.hooks).toBeUndefined()
    expect(await findHubDir({ cwd: tempDir(), ...context })).toBe(hubDir)
  })

  it('keeps existing files and adds only missing ignore entries', async () => {
    mkdirSync(hubDir)
    writeFileSync(join(hubDir, SHARED_CONFIG_FILE), 'version: 1\nworkspaces: {}\n')
    writeFileSync(join(hubDir, '.gitignore'), 'node_modules/')

    const result = await initHub(context, { agents: ['agents-shared'] })

    expect(readHubFile(SHARED_CONFIG_FILE)).toBe('version: 1\nworkspaces: {}\n')
    expect(readHubFile('.gitignore')).toBe('node_modules/\n.hub/\nagents-hub.local.yaml\n')
    expect(result.created).not.toContain(join(hubDir, SHARED_CONFIG_FILE))
  })

  it('does not bring back the instructions template the user renamed', async () => {
    mkdirSync(join(hubDir, 'instructions'), { recursive: true })
    writeFileSync(join(hubDir, 'instructions', 'rules.md'), '# rules\n')
    writeFileSync(
      join(hubDir, SHARED_CONFIG_FILE),
      'version: 1\nworkspaces:\n  personal:\n    instructions: [instructions/rules.md]\n',
    )

    const result = await initHub(context)

    expect(existsSync(join(hubDir, 'instructions', 'AGENTS.md'))).toBe(false)
    expect(result.created).not.toContain(join(hubDir, 'instructions', 'AGENTS.md'))
  })

  it('leaves the .gitattributes of the user alone', async () => {
    mkdirSync(hubDir)
    writeFileSync(join(hubDir, '.gitattributes'), '*.md text\n')

    const result = await initHub(context)

    expect(readHubFile('.gitattributes')).toBe('*.md text\n')
    expect(result.created).not.toContain(join(hubDir, '.gitattributes'))
  })

  it('keeps line endings in a clone made with core.autocrlf', {
    timeout: GIT_TEST_TIMEOUT,
  }, async () => {
    await createGitRepository(hubDir)
    await initHub(context)
    const skills = { unix: '# unix\n', windows: '# windows\r\n' }
    await commitSkills(hubDir, skills)

    const cloneDir = join(tempDir(), 'clone')
    await runGit(['-c', 'core.autocrlf=true', 'clone', '--quiet', hubDir, cloneDir])

    for (const [name, text] of Object.entries(skills)) {
      expect(readFileSync(join(cloneDir, 'skills', name, 'SKILL.md'), 'utf8')).toBe(text)
    }
  })

  it('installs auto sync hooks in a git repository but leaves a foreign hook', async () => {
    mkdirSync(join(hubDir, '.git', 'hooks'), { recursive: true })
    writeFileSync(join(hubDir, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\necho mine\n')

    const result = await initHub(context)

    expect(result.hooks?.map((hook) => `${hook.name} ${hook.change}`)).toEqual([
      'post-merge installed',
      'post-checkout foreign',
    ])
    expect(readFileSync(join(hubDir, '.git', 'hooks', 'post-merge'), 'utf8')).toContain(
      'sync --auto --quiet',
    )
    expect((await installSyncHooks(hubDir))[0]?.change).toBe('unchanged')
  })

  it('quotes the hub path so the shell does not expand it', async () => {
    hubDir = join(tempDir(), "it's $hub")
    context = { ...context, hubDir }
    mkdirSync(join(hubDir, '.git', 'hooks'), { recursive: true })

    await initHub(context)

    const hook = readFileSync(join(hubDir, '.git', 'hooks', 'post-merge'), 'utf8')
    expect(hook).toContain("--hub '")
    expect(hook).toContain("it'\\''s $hub'")
  })

  it('removes its hooks when auto sync is off', async () => {
    mkdirSync(join(hubDir, '.git', 'hooks'), { recursive: true })
    await initHub(context)
    writeFileSync(
      join(hubDir, SHARED_CONFIG_FILE),
      `${readHubFile(SHARED_CONFIG_FILE).replace('auto: true', 'auto: false')}`,
    )

    const result = await initHub(context)

    expect(result.hooks?.map((hook) => hook.change)).toEqual(['removed', 'removed'])
  })

  it('follows the autosync choice of this computer', async () => {
    mkdirSync(join(hubDir, '.git', 'hooks'), { recursive: true })
    await initHub(context)

    await saveMachineSettings({ isDebug: false, isAutosyncOn: false }, context)
    const result = await initHub(context)

    expect(result.hooks?.map((hook) => hook.change)).toEqual(['removed', 'removed'])
  })
})

describe('findInstalledAgents', () => {
  it('detects all three new agent homes and includes them in init', async () => {
    mkdirSync(join(userHome, '.gemini'), { recursive: true })
    mkdirSync(join(userHome, '.copilot'), { recursive: true })
    mkdirSync(join(userHome, '.config', 'opencode'), { recursive: true })
    await initHub(context)
    expect((await findInstalledAgents(context)).map((agent) => agent.id)).toEqual([
      'codex',
      'agents-shared',
      'gemini-cli',
      'copilot-cli',
      'opencode',
    ])
    expect((await loadHubConfig(context)).targets.map((target) => target.agent)).toEqual([
      'codex',
      'gemini-cli',
      'copilot-cli',
      'opencode',
    ])
  })

  it('detects a Copilot CLI profile from COPILOT_HOME', async () => {
    const profile = join(userHome, 'copilot-work')
    mkdirSync(profile)
    context.environment.env.COPILOT_HOME = profile

    expect(await findInstalledAgents(context)).toContainEqual({
      id: 'copilot-cli',
      home: profile,
      isOptIn: false,
    })
  })

  it('finds installed agents with resolved homes and opt-in flags', async () => {
    expect(await findInstalledAgents(context)).toEqual([
      { id: 'codex', home: join(userHome, '.codex'), isOptIn: false },
      { id: 'agents-shared', home: join(userHome, '.agents'), isOptIn: true },
    ])
  })
})

describe('hasHubConfig', () => {
  it('detects a hub config in the given folder', async () => {
    expect(await hasHubConfig(hubDir)).toBe(false)

    await initHub(context)

    expect(await hasHubConfig(hubDir)).toBe(true)
  })
})
