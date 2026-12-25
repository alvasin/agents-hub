import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getIsolatedGitEnvironment } from '../src/platform/git'
import { createBareRepo, writeTestGitConfig } from '../src/testing/git-repo'
import { type GitServer, startGitServer } from '../src/testing/git-server'
import { useTempDir } from '../src/testing/temp-dir'
import { type CliResult, runBuiltCliAsync } from './built-cli'

const TOKEN = `ghp${'_'}aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dF3gH5`

const rootDir = useTempDir('e2e-push')
let homeDir: string
let hubDir: string
let serverDir: string
let gitServer: GitServer | undefined

beforeEach(async () => {
  homeDir = join(rootDir(), 'home')
  hubDir = join(homeDir, 'hub')
  serverDir = join(rootDir(), 'server', 'my-hub.git')
  writeText(join(homeDir, '.claude', 'skills', 'seo', 'SKILL.md'), '# seo\n')
  writeTestGitConfig(join(homeDir, '.gitconfig'))
  await createBareRepo(serverDir)
  await expectSuccess('init', hubDir)
})

afterEach(async () => {
  await gitServer?.close()
  gitServer = undefined
})

describe('push of the built CLI', () => {
  it('connects a repository and sends the hub without files of this computer', async () => {
    writeText(join(hubDir, 'agents-hub.local.yaml'), 'targets: []\n')

    expect(await expectSuccess('remote', 'setup', serverDir)).toContain('Next: agents-hub push')
    expect(listServerFiles()).toEqual([])

    expect(await expectSuccess('push', '--dry-run')).toContain('skills/seo/SKILL.md')
    expect(listServerFiles()).toEqual([])

    expect(await expectSuccess('push')).toContain('pushed 1 commit')
    expect(listServerFiles()).toEqual([
      '.gitattributes',
      '.gitignore',
      'agents-hub.yaml',
      'instructions/AGENTS.md',
      'skills/seo/SKILL.md',
    ])
    expect(JSON.parse(await expectSuccess('push', '--json'))).toMatchObject({
      status: 'nothing-to-push',
      pushedCommits: 0,
    })
  })

  it('stops at a secret in a file and in the history without printing it', async () => {
    await expectSuccess('remote', 'setup', serverDir)
    const notes = join(hubDir, 'skills', 'seo', 'notes.md')
    writeText(notes, `${TOKEN}\n`)

    await expectError('PUSH_NOT_CONFIRMED', 'push')
    expect(existsSync(join(hubDir, '.git', 'refs', 'heads', 'main'))).toBe(false)

    git('add', '--all')
    git('commit', '--quiet', '--message', 'by hand')
    rmSync(notes)
    await expectError('PUSH_NOT_CONFIRMED', 'push')
    expect(listServerFiles()).toEqual([])

    await expectSuccess('push', '--allow', 'skills/seo/notes.md')
    expect(listServerFiles()).toContain('skills/seo/SKILL.md')
  })

  it('sends to a public repository only with its own flag, and never a secret', async () => {
    gitServer = await startGitServer(dirname(serverDir), true)
    const setup = await expectSuccess('remote', 'setup', `${gitServer.url}/my-hub.git`)
    expect(setup).toContain('this repository is public')

    await expectError('REMOTE_PUBLIC', 'push')
    await expectError('REMOTE_PUBLIC', 'push', '--allow-unverified')
    const notes = join(hubDir, 'notes.md')
    writeText(notes, TOKEN)
    await expectError('PUSH_BLOCKED', 'push', '--allow-public', '--allow', 'notes.md')
    expect(listServerFiles()).toEqual([])

    rmSync(notes)
    await expectSuccess('push', '--allow-public')
    expect(listServerFiles()).toContain('skills/seo/SKILL.md')
  })

  it('does not accept --yes in place of the flags', async () => {
    await expectSuccess('remote', 'setup', serverDir)

    expect((await run('push', '--yes')).exitCode).toBe(1)
    expect(listServerFiles()).toEqual([])
  })
})

// Asynchronous, because the git server of the test runs in this process.
async function run(...args: string[]): Promise<CliResult> {
  const result = await runBuiltCliAsync(homeDir, args)
  expect(result.stdout + result.stderr).not.toContain(TOKEN)

  return result
}

async function expectSuccess(...args: string[]): Promise<string> {
  const result = await run(...args)
  expect(result.exitCode, `agents-hub ${args.join(' ')}\n${result.stdout}${result.stderr}`).toBe(0)

  return result.stdout
}

async function expectError(code: string, ...args: string[]): Promise<void> {
  expect((await run(...args)).exitCode).toBe(1)
  const { stdout } = await run(...args, '--json')

  expect(JSON.parse(stdout)).toMatchObject({ error: { code } })
}

// Without the isolation, a run from a git hook would commit to the repository of the project.
function git(...args: string[]): void {
  execFileSync('git', args, {
    cwd: hubDir,
    env: { ...getIsolatedGitEnvironment(), HOME: homeDir, USERPROFILE: homeDir },
    stdio: 'ignore',
  })
}

function listServerFiles(): string[] {
  const args = ['--git-dir', serverDir, 'log', '--all', '--name-only', '--format=']
  const output = execFileSync('git', args, {
    env: getIsolatedGitEnvironment(),
    encoding: 'utf8',
  })

  return [...new Set(output.split('\n').filter((line) => line !== ''))].sort()
}

function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
