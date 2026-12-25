import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runGit } from '../platform/git'

// Each git call starts a process, which is slow on Windows CI runners: tests that use
// git take this timeout instead of the default 5 seconds.
export const GIT_TEST_TIMEOUT = 30_000

const AUTHOR = ['-c', 'user.name=test', '-c', 'user.email=test@example.com']

// A local repository that stands in for GitHub: git fetches from a path the same way.
export async function createSkillRepo(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await runGit(['init', '--quiet', '--initial-branch', 'main'], dir)
}

// Writes the skills and commits them; returns the new commit.
export async function commitSkills(dir: string, skills: Record<string, string>): Promise<string> {
  for (const [name, text] of Object.entries(skills)) {
    mkdirSync(join(dir, 'skills', name), { recursive: true })
    writeFileSync(join(dir, 'skills', name, 'SKILL.md'), text)
  }

  await runGit(['add', '--all'], dir)
  await runGit([...AUTHOR, 'commit', '--quiet', '--message', 'skills'], dir)
  const commit = await runGit(['rev-parse', 'HEAD'], dir)

  return commit.trim()
}

// Stands in for the server the hub is pushed to.
export async function createBareRepo(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await runGit(['init', '--quiet', '--bare', '--initial-branch', 'main'], dir)
}

// A git config for tests only. The empty helper drops the one from the system config, so a test
// never reads or saves a password of the developer.
export function writeTestGitConfig(path: string, extraLines: string[] = []): void {
  const lines = [
    '[user]',
    '  name = test',
    '  email = test@example.com',
    '[init]',
    '  defaultBranch = main',
    '[credential]',
    '  helper =',
    ...extraLines,
  ]
  writeFileSync(path, `${lines.join('\n')}\n`)
}
