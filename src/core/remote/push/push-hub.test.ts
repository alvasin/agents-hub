import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubError } from '../../../platform/errors'
import { runGit } from '../../../platform/git'
import { createBareRepo, GIT_TEST_TIMEOUT, writeTestGitConfig } from '../../../testing/git-repo'
import { type GitServer, startGitServer } from '../../../testing/git-server'
import { useTempDir } from '../../../testing/temp-dir'
import { createTestContext, createTestLogger } from '../../../testing/test-context'
import type { HubContext } from '../../context'
import { SYNC_LOCK_FILE } from '../../state/sync-lock'
import { REMOTE_RECORD_FILE } from '../remote-visibility'
import { setupRemote } from '../setup-remote'
import { type PushOptions, type PushOutcome, pushHub } from './push-hub'

const TOKEN = `ghp${'_'}aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dF3gH5`
const SIGN_IN = ['  helper = "!f() { echo username=test; echo password=test; }; f"']
const SSH_URL = 'git@git.example.test:me/hub.git'

const tempDir = useTempDir('push')
const testLogger = createTestLogger()
let hubDir: string
let serverDir: string
let context: HubContext
let gitServer: GitServer | undefined

beforeEach(async () => {
  hubDir = join(tempDir(), 'hub')
  serverDir = join(tempDir(), 'server', 'my-hub.git')
  context = createTestContext(hubDir, testLogger)
  writeTestGitConfig(join(tempDir(), 'gitconfig'), SIGN_IN)
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(tempDir(), 'gitconfig'))

  writeHub('agents-hub.yaml', 'version: 1\nworkspaces:\n  personal: {}\n')
  writeHub('.gitignore', '.hub/\nagents-hub.local.yaml\n')
  writeHub('skills/seo/SKILL.md', '# seo\n')
  await createBareRepo(serverDir)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await gitServer?.close()
  gitServer = undefined
  expect(JSON.stringify(testLogger.records)).not.toContain(TOKEN)
})

function writeHub(path: string, text: string | Buffer): void {
  const target = join(hubDir, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, text)
}

function git(...args: string[]): Promise<string> {
  return runGit(args, hubDir)
}

async function commitAll(message = 'by hand'): Promise<void> {
  await git('add', '--all')
  await git('commit', '--quiet', '--message', message)
}

async function listServerFiles(): Promise<string[]> {
  const branches = await runGit(['branch', '--list'], serverDir)
  if (branches === '') {
    return []
  }

  return (await runGit(['ls-tree', '-r', '--name-only', 'main'], serverDir)).trim().split('\n')
}

async function connectFolder(): Promise<void> {
  await setupRemote(context, serverDir)
}

async function connectServer(isPublic: boolean): Promise<GitServer> {
  gitServer = await startGitServer(dirname(serverDir), isPublic)
  await setupRemote(context, `${gitServer.url}/my-hub.git`)

  return gitServer
}

// Also proves that no error ever shows the secret.
async function getError(options?: PushOptions): Promise<HubError> {
  const error = await pushHub(context, options).catch((reason: unknown) => reason)
  if (!(error instanceof HubError)) {
    throw new Error(`expected a HubError, got ${JSON.stringify(error)}`)
  }

  expect(error.message + JSON.stringify(error.details)).not.toContain(TOKEN)
  return error
}

async function push(options?: PushOptions): Promise<PushOutcome> {
  const outcome = await pushHub(context, options)
  expect(JSON.stringify(outcome)).not.toContain(TOKEN)

  return outcome
}

describe('pushHub', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('commits the hub and sends it to an empty repository, then has nothing to send', async () => {
    await connectFolder()
    writeHub('agents-hub.local.yaml', 'targets: []\n')

    const outcome = await push()

    expect(outcome).toMatchObject({ kind: 'pushed', pushedCommits: 1 })
    expect(outcome.preview).toMatchObject({ branch: 'main', visibility: 'local' })
    expect(await listServerFiles()).toEqual([
      '.gitignore',
      'agents-hub.yaml',
      'skills/seo/SKILL.md',
    ])
    expect((await git('log', '-1', '--format=%s')).trim()).toBe('agents-hub: skills seo; config')
    expect(await git('status', '--porcelain')).toBe('')
    expect((await git('rev-parse', '--abbrev-ref', '@{upstream}')).trim()).toBe('origin/main')
    expect(await push()).toMatchObject({ kind: 'nothing-to-push' })
  })

  it('sends commits made by hand when there are no other changes', async () => {
    await connectFolder()
    await commitAll()

    expect(await push()).toMatchObject({ kind: 'pushed', pushedCommits: 1 })
  })

  it('sees a change that keeps the size and the time of the file', async () => {
    const skillFile = join(hubDir, 'skills', 'seo', 'SKILL.md')
    const moment = new Date('2026-12-01T10:00:00Z')
    await connectFolder()
    await git('config', 'core.trustctime', 'false')
    utimesSync(skillFile, moment, moment)
    await commitAll()
    await push()

    writeHub('skills/seo/SKILL.md', '# SEO\n')
    utimesSync(skillFile, moment, moment)

    expect(await push()).toMatchObject({ kind: 'pushed', pushedCommits: 1 })
  })

  it('changes neither commits nor the index on a dry run', async () => {
    await connectFolder()
    await commitAll()
    writeHub('.gitignore', '')
    writeHub('agents-hub.local.yaml', 'targets: []\n')
    writeHub('skills/pdf/SKILL.md', '# pdf\n')
    const head = await git('rev-parse', 'HEAD')

    const outcome = await push({ dryRun: true })

    expect(outcome.kind).toBe('planned')
    expect(outcome.preview.problems).toEqual([])
    expect(outcome.preview.files).toContainEqual({ path: 'skills/pdf/SKILL.md', change: 'added' })
    expect(outcome.preview.warnings).toContainEqual({ kind: 'gitignore-updated', path: '.hub/' })
    expect(await git('rev-parse', 'HEAD')).toBe(head)
    expect(await git('diff', '--cached', '--name-only')).toBe('')
    expect(readFileSync(join(hubDir, '.gitignore'), 'utf8')).toBe('')
    expect(await listServerFiles()).toEqual([])
  })

  it('keeps the commit when the server has something new', async () => {
    await connectFolder()
    await push()
    const otherDir = join(tempDir(), 'other')
    await runGit(['clone', '--quiet', serverDir, otherDir])
    writeFileSync(join(otherDir, 'new.md'), 'new')
    await runGit(['add', '--all'], otherDir)
    await runGit(['commit', '--quiet', '--message', 'other'], otherDir)
    await runGit(['push', '--quiet'], otherDir)
    writeHub('skills/seo/SKILL.md', '# seo 2\n')

    const error = await getError()
    expect(error.code).toBe('REMOTE_HAS_CHANGES')
    expect(error.message).toContain('The remote has 1 new commit,')
    expect(await git('status', '--porcelain')).toBe('')
    expect((await git('rev-list', '--count', 'HEAD')).trim()).toBe('2')
    expect((await runGit(['rev-list', '--count', 'main'], serverDir)).trim()).toBe('2')
  })

  it('refuses a repository with an unrelated history', async () => {
    const otherDir = join(tempDir(), 'other')
    await runGit(['clone', '--quiet', serverDir, otherDir])
    await runGit(['commit', '--quiet', '--allow-empty', '--message', 'other'], otherDir)
    await runGit(['push', '--quiet', 'origin', 'HEAD:main'], otherDir)
    await connectFolder()

    expect((await getError()).code).toBe('REMOTE_HISTORY_UNRELATED')
  })

  it('warns when the repository already has another branch with other content', async () => {
    const otherDir = join(tempDir(), 'other')
    await runGit(['clone', '--quiet', serverDir, otherDir])
    await runGit(['commit', '--quiet', '--allow-empty', '--message', 'other'], otherDir)
    await runGit(['push', '--quiet', 'origin', 'HEAD:site'], otherDir)
    await connectFolder()

    const outcome = await push({ dryRun: true })

    expect(outcome.preview.warnings).toEqual([{ kind: 'unrelated-branch', path: 'site' }])
  })

  it('does not warn about other branches of the hub itself', async () => {
    await connectFolder()
    await push()
    await git('switch', '--quiet', '--create', 'side')
    writeHub('skills/seo/SKILL.md', '# seo 2\n')

    const outcome = await push({ dryRun: true })

    expect(outcome.preview.warnings).toEqual([])
  })

  it('names what is missing in the hub repository', async () => {
    expect((await getError()).code).toBe('HUB_NOT_GIT')

    await git('init', '--quiet')
    expect((await getError()).code).toBe('REMOTE_MISSING')

    await connectFolder()
    writeFileSync(join(tempDir(), 'gitconfig'), '[credential]\n  helper =\n')
    expect((await getError()).code).toBe('GIT_IDENTITY_MISSING')

    writeTestGitConfig(join(tempDir(), 'gitconfig'))
    await commitAll()
    writeHub('.git/MERGE_HEAD', '')
    expect((await getError()).code).toBe('HUB_OPERATION_IN_PROGRESS')

    rmSync(join(hubDir, '.git', 'MERGE_HEAD'))
    await git('checkout', '--quiet', '--detach')
    expect((await getError()).code).toBe('HUB_BRANCH_MISSING')
  })

  it('refuses a separate push address, which the check would not see', async () => {
    await connectFolder()
    await git('config', 'remote.origin.pushurl', join(tempDir(), 'elsewhere.git'))

    expect((await getError()).code).toBe('REMOTE_SEVERAL_URLS')
  })

  it('does not wait forever while another command works with the hub', async () => {
    await connectFolder()
    writeHub(SYNC_LOCK_FILE, String(process.pid))

    expect((await getError()).code).toBe('LOCK_BUSY')
    expect(await listServerFiles()).toEqual([])
  })
})

describe('pushHub with secrets', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('stops at a secret until its file is allowed', async () => {
    await connectFolder()
    writeHub('skills/seo/notes.md', `first\n${TOKEN}\n`)

    const outcome = await push()

    expect(outcome.kind).toBe('needs-approval')
    expect(outcome.preview.unconfirmedSecrets).toEqual([
      { kind: 'github-token', path: 'skills/seo/notes.md', line: 2 },
    ])
    expect(await listServerFiles()).toEqual([])
    expect(await push({ approval: { allowedPaths: ['skills/seo'] } })).toMatchObject({
      kind: 'needs-approval',
    })
    expect(await push({ approval: { allowedPaths: ['skills\\seo\\notes.md'] } })).toMatchObject({
      kind: 'pushed',
    })
  })

  it('finds a secret that a later commit deleted', async () => {
    await connectFolder()
    writeHub('notes.md', TOKEN)
    await commitAll()
    rmSync(join(hubDir, 'notes.md'))
    await commitAll()

    const { preview, kind } = await push()

    expect(kind).toBe('needs-approval')
    expect(preview.secrets).toMatchObject([
      { kind: 'github-token', path: 'notes.md', commit: expect.any(String) },
    ])
  })

  it('finds a secret that appears only in a merge commit', async () => {
    await connectFolder()
    await commitAll()
    await git('switch', '--quiet', '--create', 'side')
    writeHub('side.md', 'side')
    await commitAll()
    await git('switch', '--quiet', 'main')
    writeHub('main.md', 'main')
    await commitAll()
    await git('merge', '--quiet', '--no-commit', 'side')
    writeHub('main.md', TOKEN)
    await commitAll('merge')
    writeHub('main.md', 'clean')
    await commitAll()

    expect((await push()).preview.secrets).toMatchObject([{ path: 'main.md' }])
  })

  it('finds a secret in a commit message and in the message of the push', async () => {
    await connectFolder()
    await commitAll(`use ${TOKEN}`)

    expect((await push()).preview.secrets).toMatchObject([{ path: 'commit message' }])
    expect((await getError({ message: `use ${TOKEN}` })).code).toBe('PUSH_BLOCKED')
  })

  it('checks commits again after the remote address changed', async () => {
    await connectFolder()
    writeHub('notes.md', TOKEN)
    await push({ approval: { allowedPaths: ['notes.md'] } })
    const secondServer = join(tempDir(), 'second.git')
    await createBareRepo(secondServer)
    await git('remote', 'set-url', 'origin', secondServer)

    expect((await push()).kind).toBe('needs-approval')
    expect(await runGit(['branch', '--list'], secondServer)).toBe('')
  })

  it('reads UTF-16 files and does not trust a Git LFS pointer', async () => {
    await connectFolder()
    writeHub('utf16.txt', Buffer.from(`\ufeff${TOKEN}`, 'utf16le'))
    writeHub('model.bin', 'version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n')

    const { preview } = await push()

    expect(preview.secrets.map(({ kind, path }) => [kind, path]).sort()).toEqual([
      ['github-token', 'utf16.txt'],
      ['unchecked-file', 'model.bin'],
    ])
  })

  it('forgets an approval as soon as the files change', async () => {
    await connectFolder()
    writeHub('notes.md', TOKEN)
    const { snapshot } = (await push()).preview
    writeHub('more.md', `${TOKEN}0`)

    const second = await push({ approval: { snapshot } })

    expect(second.kind).toBe('needs-approval')
    expect(await listServerFiles()).toEqual([])
    const approval = { snapshot: second.preview.snapshot }
    expect(await push({ approval })).toMatchObject({ kind: 'pushed' })
  })

  it('checks the commit again after the hooks of the user', async () => {
    await connectFolder()
    const hook = join(hubDir, '.git', 'hooks', 'pre-commit')
    writeHub('.git/hooks/pre-commit', `#!/bin/sh\necho ${TOKEN} > extra.md\ngit add extra.md\n`)
    chmodSync(hook, 0o755)

    expect((await getError()).code).toBe('PUSH_NOT_CONFIRMED')
    expect(await listServerFiles()).toEqual([])
  })

  it('hides a secret that a git hook prints', async () => {
    await connectFolder()
    writeHub('.git/hooks/pre-commit', `#!/bin/sh\necho "found ${TOKEN}" >&2\nexit 1\n`)
    chmodSync(join(hubDir, '.git', 'hooks', 'pre-commit'), 0o755)

    const error = await getError()

    expect(error.code).toBe('HUB_GIT_FAILED')
    expect(error.message).toContain('found [hidden]')
  })

  it('hides a secret in a config that cannot be read', async () => {
    await connectFolder()
    writeHub('agents-hub.yaml', `version: 1\nkey: [${TOKEN}\n`)

    expect((await getError()).code).toBe('CONFIG_INVALID_YAML')
  })

  it('refuses a remote address with a password', async () => {
    await git('init', '--quiet')
    await git('remote', 'add', 'origin', `https://me:${TOKEN}@example.test/hub.git`)

    expect((await getError()).code).toBe('REMOTE_URL_HAS_PASSWORD')
  })
})

describe('pushHub and files of this computer', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('blocks machine files that git tracks, whatever is allowed', async () => {
    await connectFolder()
    writeHub('.hub/manifest.json', '{}')
    writeHub('agents-hub.local.yaml', 'targets: []\n')
    await git('add', '--force', '.hub/manifest.json', 'agents-hub.local.yaml')
    await git('commit', '--quiet', '--message', 'all')

    const error = await getError({ approval: { allowedPaths: ['.hub/manifest.json'] } })

    expect(error.code).toBe('PUSH_BLOCKED')
    expect(error.details.findings).toMatchObject([
      { kind: 'machine-file', path: '.hub/manifest.json' },
      { kind: 'machine-file', path: 'agents-hub.local.yaml' },
    ])

    await git('rm', '--quiet', '-r', '--cached', '.hub', 'agents-hub.local.yaml')
    await git('commit', '--quiet', '--message', 'untrack')
    expect((await getError()).code).toBe('PUSH_BLOCKED')
  })

  it('restores missing lines of .gitignore', async () => {
    await connectFolder()
    writeHub('.gitignore', 'node_modules')
    writeHub('agents-hub.local.yaml', 'targets: []\n')

    expect((await push()).kind).toBe('pushed')
    expect(readFileSync(join(hubDir, '.gitignore'), 'utf8')).toBe(
      'node_modules\n.hub/\nagents-hub.local.yaml\n',
    )
    expect(await listServerFiles()).not.toContain('agents-hub.local.yaml')
  })

  it('blocks a .gitignore that brings the files back', async () => {
    await connectFolder()
    writeHub('.gitignore', '.hub/\nagents-hub.local.yaml\n!.hub/\n')

    const error = await getError()

    expect(error.details.findings).toEqual([{ kind: 'not-ignored', path: '.hub/' }])
  })

  it('leaves nested clones out, and blocks one a workspace lists by name', async () => {
    await connectFolder()
    writeHub('skills/cloned/SKILL.md', '# cloned\n')
    await runGit(['init', '--quiet'], join(hubDir, 'skills', 'cloned'))

    const outcome = await push()

    expect(outcome.kind).toBe('pushed')
    expect(outcome.preview.warnings).toEqual([{ kind: 'git-clone', path: 'skills/cloned' }])
    expect(await listServerFiles()).not.toContain('skills/cloned')

    writeHub('agents-hub.yaml', 'version: 1\nworkspaces:\n  personal:\n    skills: [cloned]\n')
    expect((await getError()).details.findings).toEqual([
      { kind: 'skill-clone', path: 'skills/cloned' },
    ])
  })

  it('warns about absolute paths in the config', async () => {
    await connectFolder()
    writeHub(
      'agents-hub.yaml',
      'version: 1\nsources:\n  local: [skills, "D:/skills"]\nworkspaces:\n  personal: {}\n',
    )

    expect((await push({ dryRun: true })).preview.warnings).toEqual([
      { kind: 'absolute-path', path: 'D:/skills' },
    ])
  })
})

describe('pushHub and visibility', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('sends to a private repository and asks again once it became public', async () => {
    const server = await connectServer(false)
    expect(await push()).toMatchObject({ kind: 'pushed', preview: { visibility: 'private' } })

    server.isPublic = true
    writeHub('skills/seo/SKILL.md', '# seo 2\n')
    const outcome = await push()

    expect(outcome).toMatchObject({
      kind: 'needs-approval',
      preview: { visibility: 'public', wasPrivate: true, repositoryName: 'my-hub' },
    })
    expect((await runGit(['rev-list', '--count', 'main'], serverDir)).trim()).toBe('1')
  })

  it('remembers the consent to a public repository until it was private in between', async () => {
    const server = await connectServer(true)
    expect(await push()).toMatchObject({ kind: 'needs-approval' })
    expect(await listServerFiles()).toEqual([])
    expect(await push({ approval: { allowUnverified: true } })).toMatchObject({
      kind: 'needs-approval',
    })
    expect(await push({ approval: { allowPublic: true } })).toMatchObject({ kind: 'pushed' })

    writeHub('skills/seo/SKILL.md', '# seo 2\n')
    expect(await push()).toMatchObject({ kind: 'pushed' })

    server.isPublic = false
    writeHub('skills/seo/SKILL.md', '# seo 3\n')
    expect(await push()).toMatchObject({ kind: 'pushed' })

    server.isPublic = true
    writeHub('skills/seo/SKILL.md', '# seo 4\n')
    expect(await push()).toMatchObject({ kind: 'needs-approval' })
  })

  it('never sends a secret to a public repository', async () => {
    await connectServer(true)
    writeHub('notes.md', TOKEN)
    const { snapshot } = (await push({ dryRun: true })).preview

    const error = await getError({
      approval: { allowPublic: true, allowedPaths: ['notes.md'], snapshot },
    })

    expect(error.code).toBe('PUSH_BLOCKED')
    expect(error.details.findings).toEqual([{ kind: 'github-token', path: 'notes.md', line: 1 }])
    expect(await listServerFiles()).toEqual([])
    expect(await git('status', '--porcelain')).toContain('?? notes.md')
  })

  it('asks once about an ssh server it cannot check, and again if it turns out public', async () => {
    await connectFolder()
    // git goes to the folder while the check sees the ssh address, as with a real ssh server.
    await git('remote', 'set-url', 'origin', SSH_URL)
    vi.stubEnv('GIT_SSH_VARIANT', 'simple')
    vi.stubEnv('GIT_SSH_COMMAND', createFakeSsh())
    const probe = async () => ({ kind: 'no-git-over-https' as const, reason: 'HTTP 404' })

    expect(await push({ probe })).toMatchObject({
      kind: 'needs-approval',
      preview: { visibility: 'unverified', needsVisibilityConsent: true },
    })
    expect(await push({ probe, approval: { allowPublic: true } })).toMatchObject({
      kind: 'needs-approval',
    })
    expect(await push({ probe, approval: { allowUnverified: true } })).toMatchObject({
      kind: 'pushed',
    })

    writeHub('notes.md', TOKEN)
    expect(await push({ probe })).toMatchObject({
      kind: 'needs-approval',
      preview: { needsVisibilityConsent: false },
    })

    rmSync(join(hubDir, 'notes.md'))
    writeHub('skills/seo/SKILL.md', '# seo 2\n')
    const publicProbe = async () => ({ kind: 'readable' as const })
    expect(await push({ probe: publicProbe })).toMatchObject({ kind: 'needs-approval' })
  })

  it('commits and sends nothing while the visibility cannot be checked', async () => {
    const server = await connectServer(false)
    const probe = async () => ({ kind: 'failed' as const, reason: 'timeout' })

    const error = await getError({
      probe,
      approval: { allowPublic: true, allowUnverified: true },
    })

    expect(error.code).toBe('REMOTE_VISIBILITY_UNKNOWN')
    expect(await listServerFiles()).toEqual([])
    expect(existsSync(join(hubDir, REMOTE_RECORD_FILE))).toBe(false)
    expect(server.isPublic).toBe(false)
  })
})

// Runs the server side of git on this computer instead of connecting anywhere.
function createFakeSsh(): string {
  const script = join(tempDir(), 'fake-ssh.sh').replaceAll('\\', '/')
  const folder = serverDir.replaceAll('\\', '/')
  writeFileSync(script, `#!/bin/sh\nservice="\${2%% *}"\nexec "$service" '${folder}'\n`)

  return `sh '${script}'`
}
