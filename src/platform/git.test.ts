import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GIT_TEST_TIMEOUT } from '../testing/git-repo'
import { useTempDir } from '../testing/temp-dir'
import { runGit, runGitQuery } from './git'

const tempDir = useTempDir('git')
// Git runs the alias with sh, so it prints the environment git itself received.
const PRINT_ENVIRONMENT = ['-c', 'alias.print-env=!env', 'print-env']

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('runGit', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('works in the given folder when a hook exports another repository', async () => {
    const repoDir = join(tempDir(), 'repo')
    mkdirSync(repoDir)
    vi.stubEnv('GIT_DIR', join(tempDir(), 'other.git'))
    vi.stubEnv('GIT_WORK_TREE', tempDir())
    vi.stubEnv('GIT_INDEX_FILE', join(tempDir(), 'other-index'))

    await runGit(['init', '--quiet'], repoDir)

    expect((await runGit(['rev-parse', '--git-dir'], repoDir)).trim()).toBe('.git')
    expect(await runGit(PRINT_ENVIRONMENT, repoDir)).not.toMatch(/other\.git|other-index/)
  })

  it.each([
    ['GIT_ASKPASS', 'my-askpass'],
    ['GIT_CONFIG_GLOBAL', 'my-gitconfig'],
    ['GIT_PROXY_COMMAND', 'my-proxy'],
    ['GIT_SSH', 'my-ssh'],
    ['GIT_SSH_COMMAND', 'my-ssh -i key'],
    ['GIT_SSH_VARIANT', 'simple'],
    ['GIT_SSL_CAINFO', 'my-ca.pem'],
    ['GIT_TERMINAL_PROMPT', '0'],
  ])('keeps the sign-in variable %s', async (name, value) => {
    vi.stubEnv(name, value)

    const lines = (await runGit(PRINT_ENVIRONMENT, tempDir())).split(/\r?\n/)

    expect(lines).toContain(`${name}=${value}`)
  })

  it('connects to a server with the ssh command of the user', async () => {
    vi.stubEnv('GIT_SSH_VARIANT', 'simple')
    vi.stubEnv('GIT_SSH_COMMAND', 'echo custom-ssh >&2; false')

    await expect(runGit(['ls-remote', 'ssh://host.invalid/repo'], tempDir())).rejects.toThrow(
      'custom-ssh',
    )
  })
})

describe('runGitQuery', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('tells "no" from a failure', async () => {
    await runGit(['init', '--quiet'], tempDir())

    expect(await runGitQuery(['config', '--get', 'no.such-key'], tempDir())).toBeUndefined()
    await expect(runGitQuery(['ls-tree', 'missing'], tempDir())).rejects.toThrow()
  })
})
