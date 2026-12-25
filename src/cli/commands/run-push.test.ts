import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBareRepo, GIT_TEST_TIMEOUT, writeTestGitConfig } from '../../testing/git-repo'
import { type GitServer, startGitServer } from '../../testing/git-server'
import { useTempDir } from '../../testing/temp-dir'
import { createTheme } from '../output/theme'
import { createProgram } from '../program'
import type { CliIo } from '../runtime/cli-io'
import type { Prompts } from '../runtime/prompts'

const TOKEN = `ghp${'_'}aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dF3gH5`

const tempDir = useTempDir('cli-push')
let hubDir: string
let serverDir: string
let gitServer: GitServer

interface Answers {
  text?: string
  confirm?: boolean
  // Runs while the question is on the screen.
  onQuestion?: () => void
}

beforeEach(async () => {
  hubDir = join(tempDir(), 'hub')
  serverDir = join(tempDir(), 'server', 'my-hub.git')
  mkdirSync(hubDir)
  writeFileSync(join(hubDir, 'agents-hub.yaml'), 'version: 1\nworkspaces: {}\n')
  writeTestGitConfig(join(tempDir(), 'gitconfig'), [
    '  helper = "!f() { echo username=test; echo password=test; }; f"',
  ])
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(tempDir(), 'gitconfig'))
  await createBareRepo(serverDir)
  gitServer = await startGitServer(dirname(serverDir), false)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await gitServer.close()
})

async function run(args: string[], answers?: Answers) {
  const output: string[] = []
  const questions: string[] = []
  let exitCode = 0
  const ask = <Answer>(question: string, answer: Answer): Answer => {
    questions.push(question)
    answers?.onQuestion?.()
    return answer
  }
  const prompts: Prompts = {
    confirm: async (message) => ask(message, answers?.confirm),
    text: async (message) => ask(message, answers?.text),
    select: async () => undefined,
    multiselect: async () => undefined,
    spinner: () => ({ stop() {} }),
    note: (lines) => output.push(...lines),
  }
  const configHome = join(tempDir(), 'config')
  const io: CliIo = {
    cwd: tempDir(),
    homeDir: join(tempDir(), 'user'),
    env: { APPDATA: configHome, XDG_CONFIG_HOME: configHome },
    stdout: (text) => output.push(text),
    stderr: (text) => output.push(text),
    now: () => new Date('2026-12-14T10:00:00Z'),
    prompts,
    isInteractive: answers !== undefined,
    theme: createTheme(false),
  }
  const program = createProgram(io, (code) => {
    exitCode = code
  })
  await program.parseAsync(['node', 'agents-hub', '--hub', hubDir, ...args])

  const text = output.join('\n')
  expect(text).not.toContain(TOKEN)

  return { exitCode, text, questions }
}

function setup() {
  return run(['remote', 'setup', `${gitServer.url}/my-hub.git`])
}

function countServerCommits(): number {
  const args = ['--git-dir', serverDir, 'rev-list', '--all', '--count']

  return Number(execFileSync('git', args, { encoding: 'utf8' }))
}

describe('push in a terminal', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('asks nothing for a private repository', async () => {
    expect((await setup()).text).toContain('(private)')

    const { questions, text } = await run(['push'], {})

    expect(questions).toEqual([])
    expect(text).toContain('pushed 1 commit')
  })

  it('sends to a public repository after its name is typed, then only reminds', async () => {
    gitServer.isPublic = true
    await setup()

    const refused = await run(['push'], { text: 'yes' })
    expect(refused.text).toContain('THIS REPOSITORY IS PUBLIC')
    expect(refused.text).toContain('Cancelled, nothing was sent.')
    expect(countServerCommits()).toBe(0)

    const accepted = await run(['push'], { text: 'my-hub' })
    expect(accepted.questions).toEqual(['Type the repository name (my-hub) to continue'])
    expect(countServerCommits()).toBe(1)

    writeFileSync(join(hubDir, 'new.md'), 'new')
    const next = await run(['push'], {})
    expect(next.questions).toEqual([])
    expect(next.text).toContain('This repository is public.')
    expect(countServerCommits()).toBe(2)
  })

  it('sends a secret to a private repository only after a yes', async () => {
    await setup()
    writeFileSync(join(hubDir, 'notes.md'), TOKEN)

    const refused = await run(['push'], { confirm: false })
    expect(refused.text).toContain('notes.md:1: GitHub token')
    expect(countServerCommits()).toBe(0)

    await run(['push'], { confirm: true })
    expect(countServerCommits()).toBe(1)
  })

  it('never offers to send a secret to a public repository', async () => {
    gitServer.isPublic = true
    await setup()
    writeFileSync(join(hubDir, 'notes.md'), TOKEN)

    const result = await run(['push'], { text: 'my-hub', confirm: true })

    expect(result).toMatchObject({ exitCode: 1, questions: [] })
    expect(countServerCommits()).toBe(0)
  })

  it('asks again when the hub changed while the question was open', async () => {
    await setup()
    writeFileSync(join(hubDir, 'notes.md'), TOKEN)
    let isFirst = true
    const onQuestion = () => {
      if (isFirst) {
        isFirst = false
        writeFileSync(join(hubDir, 'more.md'), TOKEN)
      }
    }

    const { questions, text } = await run(['push'], { confirm: true, onQuestion })

    expect(questions).toHaveLength(2)
    expect(text).toContain('changed meanwhile')
    expect(countServerCommits()).toBe(1)
  })

  it('stops when the repository became public while the question was open', async () => {
    await setup()
    writeFileSync(join(hubDir, 'notes.md'), TOKEN)
    const onQuestion = () => {
      gitServer.isPublic = true
    }

    const { exitCode } = await run(['push'], { confirm: true, onQuestion })

    expect(exitCode).toBe(1)
    expect(countServerCommits()).toBe(0)
  })

  it('pushes right after the setup when the user agrees', async () => {
    const args = ['remote', 'setup', `${gitServer.url}/my-hub.git`]

    expect((await run(args, { confirm: true })).questions).toEqual(['Push the hub now?'])
    expect(countServerCommits()).toBe(1)
  })
})

describe('push without a terminal', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('explains in JSON what a dry run would stop at', async () => {
    await setup()
    writeFileSync(join(hubDir, 'notes.md'), TOKEN)

    const { text, exitCode } = await run(['push', '--dry-run', '--json'])

    expect(exitCode).toBe(0)
    expect(JSON.parse(text)).toMatchObject({
      status: 'planned',
      visibility: 'private',
      findings: [{ kind: 'github-token', path: 'notes.md', line: 1 }],
      isBlocked: false,
    })
    expect(JSON.parse(text)).not.toHaveProperty('snapshot')
  })

  it('needs the address', async () => {
    const { text, exitCode } = await run(['remote', 'setup', '--json'])

    expect(exitCode).toBe(1)
    expect(text).toBe("error: missing required argument 'url'")
  })
})
