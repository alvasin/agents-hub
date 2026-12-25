import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runGit } from '../../../platform/git'
import { createFileSink } from '../../../platform/log/file-sink'
import { createLogger } from '../../../platform/log/logger'
import { createBareRepo, GIT_TEST_TIMEOUT, writeTestGitConfig } from '../../../testing/git-repo'
import { useTempDir } from '../../../testing/temp-dir'
import { createTestContext } from '../../../testing/test-context'
import type { HubContext } from '../../context'
import { saveHubLocation } from '../../hub-location'
import { cloneHub } from './clone-hub'

const CONFIG = 'version: 1\nworkspaces: {}\n'
const CONNECTED_CONFIG =
  'version: 1\nworkspaces:\n  personal: {}\ntargets:\n  - { agent: codex, workspace: personal }\n'

const tempDir = useTempDir('clone')
let hubDir: string
let serverDir: string
let context: HubContext

beforeEach(async () => {
  hubDir = join(tempDir(), 'new', 'folder', 'hub')
  serverDir = join(tempDir(), 'server.git')
  writeTestGitConfig(join(tempDir(), 'gitconfig'), ['[core]', '  autocrlf = true'])
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(tempDir(), 'gitconfig'))
  await createBareRepo(serverDir)

  const configDir = join(tempDir(), 'config')
  context = {
    ...createTestContext(hubDir),
    environment: {
      homeDir: join(tempDir(), 'home'),
      env: { APPDATA: configDir, XDG_CONFIG_HOME: configDir },
    },
    // As in the CLI, where the log is written into the hub folder.
    logger: createLogger({ scope: 'test', sinks: [createFileSink(join(hubDir, '.hub', 'logs'))] }),
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
})

function clone(url = serverDir): Promise<void> {
  return cloneHub(context, url, { cwd: tempDir() })
}

async function pushFiles(files: Record<string, string>, branch = 'main'): Promise<void> {
  const workDir = join(tempDir(), `work-${branch}`)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(workDir, name)), { recursive: true })
    writeFileSync(join(workDir, name), text)
  }

  await runGit(['init', '--quiet', '--initial-branch', branch], workDir)
  await runGit(['-c', 'core.autocrlf=false', 'add', '--all'], workDir)
  await runGit(['commit', '--quiet', '--message', 'hub'], workDir)
  await runGit(['push', '--quiet', serverDir, branch], workDir)
}

function saveOtherHub(config: string): Promise<string> {
  const otherHub = join(tempDir(), 'other-hub')
  mkdirSync(otherHub)
  writeFileSync(join(otherHub, 'agents-hub.yaml'), config)

  return saveHubLocation(otherHub, context)
}

describe('cloneHub', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('gets the hub with its remote and keeps line endings', async () => {
    const skill = join('skills', 'seo', 'SKILL.md')
    await pushFiles({ 'agents-hub.yaml': CONFIG, [skill]: '# seo\n' })

    await clone()

    expect(readFileSync(join(hubDir, skill), 'utf8')).toBe('# seo\n')
    expect(await runGit(['rev-parse', '--abbrev-ref', '@{upstream}'], hubDir)).toBe('origin/main\n')
    expect(await runGit(['status', '--porcelain', '--untracked-files=no'], hubDir)).toBe('')
  })

  it('resolves a relative address from the current folder', async () => {
    await pushFiles({ 'agents-hub.yaml': CONFIG })

    await clone('./server.git')

    expect(existsSync(join(hubDir, 'agents-hub.yaml'))).toBe(true)
  })

  it('takes the only branch when the default one of the server does not exist', async () => {
    await runGit(['symbolic-ref', 'HEAD', 'refs/heads/master'], serverDir)
    await pushFiles({ 'agents-hub.yaml': CONFIG })

    await clone()

    expect(await runGit(['branch', '--show-current'], hubDir)).toBe('main\n')
    expect(existsSync(join(hubDir, 'agents-hub.yaml'))).toBe(true)
  })

  it('names the branches when it cannot choose one', async () => {
    await runGit(['symbolic-ref', 'HEAD', 'refs/heads/master'], serverDir)
    await pushFiles({ 'agents-hub.yaml': CONFIG })
    await pushFiles({ 'agents-hub.yaml': CONFIG }, 'work')

    await expect(clone()).rejects.toThrow('main, work')
    expect(existsSync(join(tempDir(), 'new'))).toBe(false)
  })

  it('removes a clone that is not a hub with the folders made for it', async () => {
    await pushFiles({ 'README.md': '# something else\n' })

    await expect(clone()).rejects.toMatchObject({ code: 'CLONE_NOT_A_HUB' })
    expect(existsSync(join(tempDir(), 'new'))).toBe(false)
  })

  it('leaves an empty folder that was there before', async () => {
    mkdirSync(hubDir, { recursive: true })

    await expect(clone()).rejects.toThrow('the repository is empty')
    expect(readdirSync(hubDir)).toEqual([])
  })

  it('removes a hub whose config this version cannot read', async () => {
    await pushFiles({ 'agents-hub.yaml': `${CONFIG}future: true\n` })

    await expect(clone()).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      message: expect.stringContaining('newer agents-hub'),
    })
    expect(existsSync(join(tempDir(), 'new'))).toBe(false)
  })

  it('leaves nothing when the repository cannot be reached', async () => {
    await expect(clone(join(tempDir(), 'missing.git'))).rejects.toMatchObject({
      code: 'REMOTE_UNAVAILABLE',
    })
    expect(existsSync(join(tempDir(), 'new'))).toBe(false)
  })

  it('does not touch a folder with files, or a file', async () => {
    mkdirSync(dirname(hubDir), { recursive: true })
    writeFileSync(hubDir, 'mine')
    await expect(clone()).rejects.toMatchObject({ code: 'CLONE_DIR_NOT_EMPTY' })
    expect(readFileSync(hubDir, 'utf8')).toBe('mine')

    context = { ...context, hubDir: dirname(hubDir) }
    await expect(clone()).rejects.toMatchObject({ code: 'CLONE_DIR_NOT_EMPTY' })
    expect(readFileSync(hubDir, 'utf8')).toBe('mine')
  })

  it('does not replace a hub that has agents', async () => {
    await pushFiles({ 'agents-hub.yaml': CONFIG })
    await saveOtherHub(CONNECTED_CONFIG)

    await expect(clone()).rejects.toMatchObject({
      code: 'HUB_ALREADY_CONNECTED',
      details: { hubDir: join(tempDir(), 'other-hub') },
    })
    expect(existsSync(join(tempDir(), 'new'))).toBe(false)
  })

  it('clones when the known hub has no agents after eject', async () => {
    await pushFiles({ 'agents-hub.yaml': CONFIG })
    await saveOtherHub(CONFIG)

    await clone()

    expect(existsSync(join(hubDir, 'agents-hub.yaml'))).toBe(true)
  })

  it('refuses a folder inside another repository', async () => {
    await runGit(['init', '--quiet'], tempDir())

    await expect(clone()).rejects.toMatchObject({ code: 'HUB_INSIDE_REPOSITORY' })
  })

  it('refuses an address with a password without repeating it', async () => {
    const password = 'my-own-word'
    const result = clone(`https://me:${password}@example.test/hub`)

    await expect(result).rejects.toMatchObject({ code: 'REMOTE_URL_HAS_PASSWORD' })
    await expect(result).rejects.not.toThrow(password)
  })
})
