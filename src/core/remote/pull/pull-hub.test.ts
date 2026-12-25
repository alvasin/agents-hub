import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubError } from '../../../platform/errors'
import { runGit } from '../../../platform/git'
import { createBareRepo, GIT_TEST_TIMEOUT, writeTestGitConfig } from '../../../testing/git-repo'
import { useTempDir } from '../../../testing/temp-dir'
import { createTestContext } from '../../../testing/test-context'
import type { HubContext } from '../../context'
import { SYNC_LOCK_FILE } from '../../state/sync-lock'
import { pushHub } from '../push/push-hub'
import { type PullOptions, pullHub, syncAfterPull } from './pull-hub'

const SKILL = 'skills/seo/SKILL.md'
const LOCAL_CONFIG = 'agents-hub.local.yaml'

const tempDir = useTempDir('pull')
let hubDir: string
let otherDir: string
let serverDir: string
let context: HubContext

// The hub and its clone on the "other computer" both start with one pushed commit.
beforeEach(async () => {
  hubDir = join(tempDir(), 'hub')
  otherDir = join(tempDir(), 'other')
  serverDir = join(tempDir(), 'my-hub.git')
  context = createTestContext(hubDir)
  writeTestGitConfig(join(tempDir(), 'gitconfig'))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(tempDir(), 'gitconfig'))

  await createBareRepo(serverDir)
  await runGit(['clone', '--quiet', serverDir, otherDir])
  await pushFromOther({
    'agents-hub.yaml': 'version: 1\nworkspaces:\n  personal: {}\n',
    '.gitattributes': '* -text\n',
    '.gitignore': `.hub/\n${LOCAL_CONFIG}\n`,
    [SKILL]: '# seo\n',
  })
  await runGit(['clone', '--quiet', serverDir, hubDir])
})

afterEach(() => {
  vi.unstubAllEnvs()
})

function write(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

function read(path: string): string {
  return readFileSync(join(hubDir, path), 'utf8')
}

async function git(...args: string[]): Promise<string> {
  return (await runGit(args, hubDir)).trim()
}

// Undefined deletes the file. --force: a careless user can commit ignored files too.
async function commitFiles(dir: string, files: Record<string, string | undefined>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    if (text === undefined) {
      rmSync(join(dir, path))
    } else {
      write(dir, path, text)
    }
  }

  await runGit(['add', '--all', '--force', '--', ...Object.keys(files)], dir)
  await runGit(['commit', '--quiet', '--message', 'by hand'], dir)
}

async function pushFromOther(files: Record<string, string | undefined>): Promise<void> {
  await commitFiles(otherDir, files)
  await runGit(['push', '--quiet', 'origin', 'HEAD:main'], otherDir)
}

async function expectRefusal(code: string, options?: PullOptions): Promise<HubError> {
  const head = await git('rev-parse', 'HEAD')
  const status = await git('status', '--porcelain')

  const error = await pullHub(context, options).catch((reason: unknown) => reason)

  if (!(error instanceof HubError)) {
    throw new Error(`expected a HubError, got ${String(error)}`)
  }
  expect(error.code, error.message).toBe(code)
  expect(await git('rev-parse', 'HEAD')).toBe(head)
  expect(await git('status', '--porcelain')).toBe(status)
  expect(existsSync(join(hubDir, SYNC_LOCK_FILE))).toBe(false)

  return error
}

describe('pullHub', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('gets new, changed and deleted files, then has nothing to pull', async () => {
    await pushFromOther({ 'skills/pdf/SKILL.md': '# pdf\n', 'notes.md': 'notes\n' })
    await pullHub(context)
    await pushFromOther({ [SKILL]: '# seo 2\n', 'notes.md': undefined })
    await pushFromOther({ 'skills/new/SKILL.md': '# new\n' })

    const outcome = await pullHub(context)

    expect(outcome).toMatchObject({
      kind: 'pulled',
      preview: { branch: 'main', incomingCommits: 2, needsMerge: false },
    })
    expect(outcome.preview.files).toEqual([
      { path: 'skills/new/SKILL.md', change: 'added' },
      { path: SKILL, change: 'changed' },
      { path: 'notes.md', change: 'deleted' },
    ])
    expect(read(SKILL)).toBe('# seo 2\n')
    expect(existsSync(join(hubDir, 'notes.md'))).toBe(false)
    expect(await pullHub(context)).toMatchObject({ kind: 'nothing-to-pull' })
  })

  it('changes no files, commits or index on a dry run', async () => {
    await pushFromOther({ [SKILL]: '# seo 2\n' })
    write(hubDir, SKILL, '# mine\n')
    const head = await git('rev-parse', 'HEAD')
    const index = readFileSync(join(hubDir, '.git', 'index'))

    const outcome = await pullHub(context, { dryRun: true })

    expect(outcome).toMatchObject({
      kind: 'planned',
      preview: { incomingCommits: 1, blockingFiles: [SKILL] },
    })
    expect(readFileSync(join(hubDir, '.git', 'index')).equals(index)).toBe(true)
    expect(await git('rev-parse', 'HEAD')).toBe(head)
    expect(read(SKILL)).toBe('# mine\n')
  })

  it('merges changes of different files made on both computers', async () => {
    await pushFromOther({ 'skills/pdf/SKILL.md': '# pdf\n' })
    await commitFiles(hubDir, { [SKILL]: '# mine\n' })
    // Settings of the user that would stop or change a plain "git merge".
    await git('config', 'merge.ff', 'only')
    await git('config', 'branch.main.mergeOptions', '--squash')

    const outcome = await pullHub(context)

    expect(outcome).toMatchObject({ kind: 'pulled', preview: { needsMerge: true } })
    expect(read(SKILL)).toBe('# mine\n')
    expect(read('skills/pdf/SKILL.md')).toBe('# pdf\n')
    expect(await git('log', '-1', '--format=%s')).toBe('agents-hub: merge origin/main')
    expect(await git('status', '--porcelain')).toBe('')
    expect(await pushHub(context)).toMatchObject({ kind: 'pushed', pushedCommits: 2 })
  })

  it('cancels a conflicting merge and names the files', async () => {
    await pushFromOther({ [SKILL]: '# theirs\n', 'skills/pdf/SKILL.md': '# pdf\n' })
    await commitFiles(hubDir, { [SKILL]: '# mine\n' })
    write(hubDir, 'draft.md', 'draft\n')
    await git('config', 'rerere.enabled', 'true')
    await git('config', 'rerere.autoupdate', 'true')
    const planned = await pullHub(context, { dryRun: true })
    expect(planned.preview.changedOnBothSides).toEqual([SKILL])

    const error = await expectRefusal('REMOTE_CONFLICT')

    expect(error.details.files).toEqual([SKILL])
    expect(read(SKILL)).toBe('# mine\n')
    expect(read('draft.md')).toBe('draft\n')
    expect(existsSync(join(hubDir, 'skills', 'pdf'))).toBe(false)
    expect(existsSync(join(hubDir, '.git', 'MERGE_HEAD'))).toBe(false)
  })

  it('cancels the merge when a git hook of the user refuses it', async () => {
    await pushFromOther({ 'skills/pdf/SKILL.md': '# pdf\n' })
    await commitFiles(hubDir, { [SKILL]: '# mine\n' })
    const hook = join(hubDir, '.git', 'hooks', 'pre-merge-commit')
    write(hubDir, '.git/hooks/pre-merge-commit', '#!/bin/sh\nexit 1\n')
    chmodSync(hook, 0o755)

    await expectRefusal('HUB_GIT_FAILED')

    expect(existsSync(join(hubDir, '.git', 'MERGE_HEAD'))).toBe(false)
  })

  it('keeps uncommitted changes of files the pull does not touch', async () => {
    await pushFromOther({ 'skills/pdf/SKILL.md': '# pdf\n' })
    write(hubDir, SKILL, '# mine\n')
    write(hubDir, 'draft.md', 'draft\n')

    expect(await pullHub(context)).toMatchObject({ kind: 'pulled' })

    expect(read(SKILL)).toBe('# mine\n')
    expect(read('draft.md')).toBe('draft\n')
    expect(read('skills/pdf/SKILL.md')).toBe('# pdf\n')
  })

  it.each([
    ['a changed file', { [SKILL]: '# seo 2\n' }, SKILL],
    ['a changed file that was deleted there', { [SKILL]: undefined }, SKILL],
    ['a new file', { 'draft.md': 'theirs\n' }, 'draft.md'],
    ['a file where a folder comes', { 'draft/a.md': 'theirs\n' }, 'draft'],
    ['a folder where a file comes', { draft: 'theirs\n' }, 'draft/a.md'],
    ['a file git ignores', { [LOCAL_CONFIG]: 'targets: []\n' }, LOCAL_CONFIG],
  ])('does not overwrite %s', async (_, incoming, path) => {
    await pushFromOther(incoming)
    write(hubDir, path, 'mine\n')

    const error = await expectRefusal('REMOTE_LOCAL_CHANGES')

    expect(error.details.files).toEqual([path])
    expect(read(path)).toBe('mine\n')
  })

  it('does not write into a nested git clone', async () => {
    await pushFromOther({ 'skills/clone/SKILL.md': '# theirs\n' })
    await runGit(['clone', '--quiet', serverDir, join(hubDir, 'skills', 'clone')])

    const error = await expectRefusal('REMOTE_LOCAL_CHANGES')

    expect(error.details.files).toEqual(['skills/clone'])
  })

  it('merges only when no change waits for a commit, staged ones included', async () => {
    await pushFromOther({ 'skills/pdf/SKILL.md': '# pdf\n' })
    await commitFiles(hubDir, { 'notes.md': 'notes\n' })
    write(hubDir, SKILL, '# mine\n')
    await git('add', '--all')

    const error = await expectRefusal('REMOTE_LOCAL_CHANGES')
    expect(error.details.files).toEqual([SKILL])

    // What the message advises: push commits the change, and then the pull works.
    await expect(pushHub(context)).rejects.toMatchObject({ code: 'REMOTE_HAS_CHANGES' })
    expect(await pullHub(context)).toMatchObject({ kind: 'pulled' })
    expect(read(SKILL)).toBe('# mine\n')
  })

  it('asks for a name and an email before a merge, but not for a plain update', async () => {
    await pushFromOther({ 'one.md': 'one\n' })
    await commitFiles(hubDir, { 'mine.md': 'mine\n' })
    writeFileSync(join(tempDir(), 'gitconfig'), '[user]\n  useConfigOnly = true\n')

    await expectRefusal('GIT_IDENTITY_MISSING')

    await git('reset', '--quiet', '--hard', 'HEAD~1')
    expect(await pullHub(context)).toMatchObject({ kind: 'pulled' })
  })

  it('works on a branch without an upstream', async () => {
    await git('branch', '--unset-upstream')
    await pushFromOther({ [SKILL]: '# seo 2\n' })

    expect(await pullHub(context)).toMatchObject({ kind: 'pulled' })
  })

  it('has nothing to pull when the remote has no such branch', async () => {
    await git('switch', '--quiet', '--create', 'laptop')

    expect(await pullHub(context)).toMatchObject({
      kind: 'nothing-to-pull',
      preview: { branch: 'laptop', isOnRemote: false },
    })
  })

  it('refuses histories that share nothing, also before the first commit', async () => {
    await git('switch', '--quiet', '--orphan', 'fresh')
    await git('commit', '--quiet', '--allow-empty', '--message', 'fresh')
    await git('branch', '--quiet', '--force', 'main', 'fresh')
    await git('switch', '--quiet', 'main')
    write(hubDir, SKILL, '# mine\n')
    await expectRefusal('REMOTE_HISTORY_UNRELATED')

    await git('update-ref', '-d', 'refs/heads/main')
    await expect(pullHub(context)).rejects.toMatchObject({ code: 'REMOTE_HISTORY_UNRELATED' })
    expect(read(SKILL)).toBe('# mine\n')
  })

  it('does not touch a merge the user has not finished', async () => {
    await pushFromOther({ [SKILL]: '# theirs\n' })
    await commitFiles(hubDir, { [SKILL]: '# mine\n' })
    await git('pull', '--quiet', '--no-rebase').catch(() => {})
    const halfMerged = read(SKILL)

    await expectRefusal('HUB_OPERATION_IN_PROGRESS')

    expect(halfMerged).toContain('<<<<<<<')
    expect(read(SKILL)).toBe(halfMerged)
  })

  it('names what is missing', async () => {
    await git('switch', '--quiet', '--detach')
    await expectRefusal('HUB_BRANCH_MISSING')
    await git('switch', '--quiet', 'main')

    rmSync(serverDir, { recursive: true })
    const error = await expectRefusal('REMOTE_UNAVAILABLE')
    expect(error.message).toContain('nothing changed')

    await git('remote', 'remove', 'origin')
    await expectRefusal('REMOTE_MISSING')
  })

  it('leaves the hub alone while another command works with it', async () => {
    await pushFromOther({ [SKILL]: '# seo 2\n' })
    write(hubDir, SYNC_LOCK_FILE, String(process.pid))

    await expect(pullHub(context)).rejects.toMatchObject({ code: 'LOCK_BUSY' })

    expect(read(SKILL)).toBe('# seo\n')
  })
})

describe('syncAfterPull', () => {
  const now = new Date('2026-12-14T10:00:00Z')

  it('leaves the agents alone when autosync is off', async () => {
    write(hubDir, 'agents-hub.yaml', 'version: 1\nworkspaces: {}\nsync: { auto: false }\n')

    expect(await syncAfterPull(context, now)).toEqual({ kind: 'turned-off' })
  })

  it('returns the error of a config that came broken', async () => {
    write(hubDir, 'agents-hub.yaml', 'version: 1\nworkspaces: {}\nfuture: true\n')

    expect(await syncAfterPull(context, now)).toMatchObject({
      kind: 'failed',
      error: { code: 'CONFIG_INVALID' },
    })
  })
})
