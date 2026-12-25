import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { getIsolatedGitEnvironment } from '../src/platform/git'
import { createBareRepo, writeTestGitConfig } from '../src/testing/git-repo'
import { useTempDir } from '../src/testing/temp-dir'
import { runBuiltCli } from './built-cli'

interface Machine {
  homeDir: string
  hubDir: string
  skillsDir: string
}

const CLI_FILE = resolve(import.meta.dirname, '..', 'dist', 'main.js')

const rootDir = useTempDir('e2e-machines')
let first: Machine
let second: Machine

// The first machine creates the hub and pushes it, the second one clones it.
beforeEach(async () => {
  const serverDir = join(rootDir(), 'my-hub.git')
  await createBareRepo(serverDir)
  first = createMachine('first')
  second = createMachine('second')
  writeSkill(first.skillsDir, 'seo', '# seo')
  writeSkill(first.skillsDir, 'pdf', '# pdf')

  run(first, 'init', first.hubDir)
  run(first, 'sync')
  run(first, 'remote', 'setup', serverDir)
  run(first, 'push')

  // The same skill was installed here too.
  writeSkill(second.skillsDir, 'seo', '# seo')
  execFileSync('git', ['clone', '--quiet', serverDir, second.hubDir], {
    env: getGitEnvironment(second),
  })
  run(second, 'init', second.hubDir)
  run(second, 'sync')
})

describe('built CLI: one hub on two machines', () => {
  it('connects the agents of a clone without changing the hub', () => {
    expect(isLink(join(second.skillsDir, 'seo'))).toBe(true)
    expect(isLink(join(second.skillsDir, 'pdf'))).toBe(true)
    expect(git(second, 'status', '--porcelain')).toBe('')
  })

  it('brings changed, new and removed skills to the agents of the other machine', () => {
    writeSkill(join(second.hubDir, 'skills'), 'seo', '# seo from the second machine')
    writeSkill(join(second.hubDir, 'skills'), 'notes', '# notes')
    run(second, 'skills', 'remove', 'pdf', '--yes')
    run(second, 'push')

    expect(run(first, 'pull', '--dry-run')).toContain('skills/notes/SKILL.md')
    expect(readSkill(first.skillsDir, 'seo')).toBe('# seo\n')

    expect(run(first, 'pull')).toContain('pulled 1 commit')
    expect(readSkill(first.skillsDir, 'seo')).toBe('# seo from the second machine\n')
    expect(isLink(join(first.skillsDir, 'notes'))).toBe(true)
    expect(lstatSync(join(first.skillsDir, 'pdf'), { throwIfNoEntry: false })).toBeUndefined()

    // The removed skill does not come back from the other machine.
    run(first, 'sync')
    expect(existsSync(join(first.hubDir, 'skills', 'pdf'))).toBe(false)
    expect(git(first, 'status', '--porcelain')).toBe('')
    expect(JSON.parse(run(first, 'pull', '--json'))).toMatchObject({
      status: 'nothing-to-pull',
      commits: 0,
      files: [],
    })
  })

  it('merges changes of both machines and sends the result back', () => {
    writeSkill(join(second.hubDir, 'skills'), 'notes', '# notes')
    run(second, 'push')
    writeSkill(join(first.hubDir, 'skills'), 'seo', '# seo 2')
    expectError(first, 'REMOTE_HAS_CHANGES', 'push')

    expect(JSON.parse(run(first, 'pull', '--json'))).toMatchObject({
      status: 'pulled',
      needsMerge: true,
      sync: 'synced',
      files: [{ path: 'skills/notes/SKILL.md', change: 'added' }],
      targets: [{ kind: 'applied' }],
      warnings: [],
    })
    run(first, 'push')
    run(second, 'pull')

    for (const machine of [first, second]) {
      expect(readSkill(machine.skillsDir, 'seo')).toBe('# seo 2\n')
      expect(readSkill(machine.skillsDir, 'notes')).toBe('# notes\n')
    }
  })

  it('changes neither the hub nor the agents on a conflict', () => {
    writeSkill(join(second.hubDir, 'skills'), 'seo', '# theirs')
    writeSkill(join(second.hubDir, 'skills'), 'notes', '# notes')
    run(second, 'push')
    writeSkill(join(first.hubDir, 'skills'), 'seo', '# mine')

    expectError(first, 'REMOTE_LOCAL_CHANGES', 'pull')
    expectError(first, 'REMOTE_HAS_CHANGES', 'push')
    const error = expectError(first, 'REMOTE_CONFLICT', 'pull')

    expect(error.details.files).toEqual(['skills/seo/SKILL.md'])
    expect(readSkill(first.skillsDir, 'seo')).toBe('# mine\n')
    expect(existsSync(join(first.skillsDir, 'notes'))).toBe(false)
    expect(git(first, 'status', '--porcelain')).toBe('')
  })

  it('leaves the agents alone when autosync is off', () => {
    writeSkill(join(second.hubDir, 'skills'), 'notes', '# notes')
    const configFile = join(second.hubDir, 'agents-hub.yaml')
    const config = readFileSync(configFile, 'utf8')
    writeText(configFile, config.replace('auto: true', 'auto: false'))
    run(second, 'push')

    expect(run(first, 'pull')).toContain('Next: agents-hub sync')
    expect(existsSync(join(first.hubDir, 'skills', 'notes'))).toBe(true)
    expect(existsSync(join(first.skillsDir, 'notes'))).toBe(false)

    run(first, 'sync')
    expect(isLink(join(first.skillsDir, 'notes'))).toBe(true)
  })

  it('says that the files came when the config does not fit this version', () => {
    const configFile = join(second.hubDir, 'agents-hub.yaml')
    writeText(configFile, `${readFileSync(configFile, 'utf8')}future: true\n`)
    writeSkill(join(second.hubDir, 'skills'), 'notes', '# notes')
    git(second, 'add', '--all')
    git(second, 'commit', '--quiet', '--message', 'newer version')
    git(second, 'push', '--quiet')

    const result = runBuiltCli(first.homeDir, ['pull'])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain('pulled 1 commit')
    expect(result.stderr).toContain('The files are in the hub, but the agents are not synced')
    expect(result.stderr).toContain('newer agents-hub')
    expect(existsSync(join(first.skillsDir, 'notes'))).toBe(false)
  })

  it('is not disturbed by the sync that the post-merge hook starts', () => {
    const hookLog = join(rootDir(), 'hook.log')
    const command = [process.execPath, CLI_FILE, '--hub', first.hubDir, 'sync', '--auto', '--json']
    const hookFile = join(first.hubDir, '.git', 'hooks', 'post-merge')
    // The hook of init needs an installed agents-hub, this one runs the build.
    writeText(hookFile, `#!/bin/sh\n${command.map(quote).join(' ')} > ${quote(hookLog)} 2>&1\n`)
    chmodSync(hookFile, 0o755)
    writeSkill(join(second.hubDir, 'skills'), 'notes', '# notes')
    run(second, 'push')

    run(first, 'pull')

    expect(readFileSync(hookLog, 'utf8')).toContain('LOCK_BUSY')
    expect(isLink(join(first.skillsDir, 'notes'))).toBe(true)
    expect(existsSync(join(first.hubDir, '.hub', 'sync.lock'))).toBe(false)
  })
})

function createMachine(name: string): Machine {
  const homeDir = join(rootDir(), name)
  mkdirSync(join(homeDir, '.claude', 'skills'), { recursive: true })
  // The clone must keep line endings even so.
  writeTestGitConfig(join(homeDir, '.gitconfig'), ['[core]', '  autocrlf = true'])

  return { homeDir, hubDir: join(homeDir, 'hub'), skillsDir: join(homeDir, '.claude', 'skills') }
}

function run(machine: Machine, ...args: string[]): string {
  const result = runBuiltCli(machine.homeDir, args)
  const output = `agents-hub ${args.join(' ')}\n${result.stdout}${result.stderr}`
  expect(result.exitCode, output).toBe(0)

  return result.stdout
}

function expectError(machine: Machine, code: string, ...args: string[]) {
  const result = runBuiltCli(machine.homeDir, [...args, '--json'])
  expect(result.exitCode).toBe(1)
  const { error } = JSON.parse(result.stdout)
  expect(error).toMatchObject({ code })

  return error
}

function git(machine: Machine, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: machine.hubDir,
    env: getGitEnvironment(machine),
    encoding: 'utf8',
  })
}

function getGitEnvironment({ homeDir }: Machine): NodeJS.ProcessEnv {
  return {
    ...getIsolatedGitEnvironment(),
    GIT_CONFIG_GLOBAL: join(homeDir, '.gitconfig'),
    HOME: homeDir,
    USERPROFILE: homeDir,
  }
}

function quote(text: string): string {
  return `'${text.replaceAll('\\', '/')}'`
}

function isLink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true
}

function readSkill(skillsDir: string, name: string): string {
  return readFileSync(join(skillsDir, name, 'SKILL.md'), 'utf8')
}

function writeSkill(skillsDir: string, name: string, text: string): void {
  writeText(join(skillsDir, name, 'SKILL.md'), `${text}\n`)
}

function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
