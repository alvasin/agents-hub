import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getIsolatedGitEnvironment } from '../core/sources/git'
import { runProcess } from '../platform/run-process'

// Each git call starts a process, which is slow on Windows CI runners: tests that use
// git take this timeout instead of the default 5 seconds.
export const GIT_TEST_TIMEOUT = 30_000

const AUTHOR = ['-c', 'user.name=test', '-c', 'user.email=test@example.com']

// A local repository that stands in for GitHub: git fetches from a path the same way.
export async function createSkillRepo(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await git(['init', '--quiet', '--initial-branch', 'main'], dir)
}

// Writes the skills and commits them; returns the new commit.
export async function commitSkills(dir: string, skills: Record<string, string>): Promise<string> {
  for (const [name, text] of Object.entries(skills)) {
    mkdirSync(join(dir, 'skills', name), { recursive: true })
    writeFileSync(join(dir, 'skills', name, 'SKILL.md'), text)
  }

  await git(['add', '--all'], dir)
  await git([...AUTHOR, 'commit', '--quiet', '--message', 'skills'], dir)
  const commit = await git(['rev-parse', 'HEAD'], dir)

  return commit.trim()
}

function git(args: string[], dir: string): Promise<string> {
  return runProcess('git', args, dir, getIsolatedGitEnvironment())
}
