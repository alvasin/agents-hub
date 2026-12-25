import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createBareRepo, writeTestGitConfig } from '../src/testing/git-repo'
import { useTempDir } from '../src/testing/temp-dir'
import { runBuiltCli } from './built-cli'

const rootDir = useTempDir('e2e-clone')
let serverDir: string
let firstHome: string
let secondHome: string

// The first computer creates the hub and pushes it.
beforeEach(async () => {
  serverDir = join(rootDir(), 'my-hub.git')
  await createBareRepo(serverDir)
  firstHome = createHome('first')
  secondHome = createHome('second')

  writeSkill(firstHome, 'seo')
  run(firstHome, 'init', join(firstHome, 'hub'))
  run(firstHome, 'sync')
  run(firstHome, 'remote', 'setup', serverDir)
  run(firstHome, 'push')
})

describe('init --from of the built CLI', () => {
  it('connects a second computer and brings its own skills into the hub', () => {
    const hubDir = join(secondHome, 'agents-hub')
    writeSkill(secondHome, 'notes')

    expect(run(secondHome, 'init', '--from', serverDir)).toContain(`cloned from ${serverDir}`)
    // The agents do not change until the first sync.
    expect(existsSync(getSkillPath(secondHome, 'seo'))).toBe(false)
    expect(existsSync(join(hubDir, '.git', 'hooks', 'post-merge'))).toBe(true)

    run(secondHome, 'sync')
    for (const name of ['seo', 'notes']) {
      expect(lstatSync(getSkillPath(secondHome, name)).isSymbolicLink()).toBe(true)
      expect(readFileSync(join(getSkillPath(secondHome, name), 'SKILL.md'), 'utf8')).toBe(
        `# ${name}\n`,
      )
    }

    // Only the skill of this computer is new to the server.
    const { files } = JSON.parse(run(secondHome, 'push', '--json'))
    expect(files).toEqual([{ path: 'skills/notes/SKILL.md', change: 'added' }])
  })

  it('takes nothing from the agents with --no-import', () => {
    const hubDir = join(secondHome, 'my', 'hub')
    writeSkill(secondHome, 'notes')

    const output = run(secondHome, 'init', hubDir, '--from', serverDir, '--no-import', '--json')

    expect(JSON.parse(output)).toMatchObject({ hubDir, clonedFrom: serverDir })
    expect(existsSync(join(hubDir, 'skills', 'seo'))).toBe(true)
    expect(existsSync(join(hubDir, 'skills', 'notes'))).toBe(false)
  })

  it('leaves nothing after a repository that is not a hub', async () => {
    const emptyDir = join(rootDir(), 'empty.git')
    await createBareRepo(emptyDir)

    const result = runBuiltCli(secondHome, ['init', '--from', emptyDir, '--json'])

    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ error: { code: 'CLONE_NOT_A_HUB' } })
    expect(existsSync(join(secondHome, 'agents-hub'))).toBe(false)
    expect(runBuiltCli(secondHome, ['status']).stderr).toContain('Hub folder not found')
  })

  it('replaces a connected hub only after eject', () => {
    const args = ['init', join(firstHome, 'again'), '--from', serverDir]

    const refused = runBuiltCli(firstHome, [...args, '--json'])
    expect(JSON.parse(refused.stdout)).toMatchObject({ error: { code: 'HUB_ALREADY_CONNECTED' } })

    run(firstHome, 'eject')
    run(firstHome, ...args)
    run(firstHome, 'sync')
    expect(realpathSync(getSkillPath(firstHome, 'seo'))).toBe(
      realpathSync(join(firstHome, 'again', 'skills', 'seo')),
    )
  })
})

function createHome(name: string): string {
  const homeDir = join(rootDir(), name)
  mkdirSync(join(homeDir, '.claude', 'skills'), { recursive: true })
  writeTestGitConfig(join(homeDir, '.gitconfig'), ['[core]', '  autocrlf = true'])

  return homeDir
}

function run(homeDir: string, ...args: string[]): string {
  const result = runBuiltCli(homeDir, args)
  const output = `agents-hub ${args.join(' ')}\n${result.stdout}${result.stderr}`
  expect(result.exitCode, output).toBe(0)

  return result.stdout
}

function getSkillPath(homeDir: string, name: string): string {
  return join(homeDir, '.claude', 'skills', name)
}

function writeSkill(homeDir: string, name: string): void {
  const file = join(getSkillPath(homeDir, name), 'SKILL.md')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `# ${name}\n`)
}
