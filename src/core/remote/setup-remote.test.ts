import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runGit } from '../../platform/git'
import { createBareRepo, GIT_TEST_TIMEOUT, writeTestGitConfig } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { saveMachineSettings } from '../machine-settings'
import { setupRemote } from './setup-remote'

const tempDir = useTempDir('remote')
let hubDir: string
let serverDir: string

beforeEach(async () => {
  hubDir = join(tempDir(), 'hub')
  serverDir = join(tempDir(), 'server.git')
  mkdirSync(hubDir)
  writeFileSync(join(hubDir, 'agents-hub.yaml'), 'version: 1\nworkspaces: {}\n')
  writeTestGitConfig(join(tempDir(), 'gitconfig'))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(tempDir(), 'gitconfig'))
  await createBareRepo(serverDir)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('setupRemote', { timeout: GIT_TEST_TIMEOUT }, () => {
  it('creates the repository with sync hooks and connects it once', async () => {
    const context = createTestContext(hubDir)

    expect(await setupRemote(context, serverDir, { dryRun: true })).toMatchObject({ created: true })
    expect(existsSync(join(hubDir, '.git'))).toBe(false)

    expect(await setupRemote(context, serverDir)).toEqual({
      url: serverDir,
      visibility: 'local',
      created: true,
    })
    expect(existsSync(join(hubDir, '.git', 'hooks', 'post-merge'))).toBe(true)
    expect((await runGit(['config', 'remote.origin.url'], hubDir)).trim()).toBe(serverDir)
    expect(await runGit(['branch', '--list'], serverDir)).toBe('')

    expect(await setupRemote(context, serverDir)).toMatchObject({ created: false })
  })

  it.each([
    { isAutosyncOn: false, auto: true },
    { isAutosyncOn: true, auto: false },
  ])(
    'follows the autosync choice of this computer: $isAutosyncOn',
    async ({ isAutosyncOn, auto }) => {
      writeFileSync(
        join(hubDir, 'agents-hub.yaml'),
        `version: 1\nworkspaces: {}\nsync:\n  auto: ${auto}\n`,
      )
      const environment = { homeDir: join(tempDir(), 'home'), env: {} }
      const context = { ...createTestContext(hubDir), environment }
      await saveMachineSettings({ isDebug: false, isAutosyncOn }, context)

      await setupRemote(context, serverDir)

      expect(existsSync(join(hubDir, '.git', 'hooks', 'post-merge'))).toBe(isAutosyncOn)
    },
  )

  it('does not replace another remote', async () => {
    const context = createTestContext(hubDir)
    await setupRemote(context, serverDir)

    await expect(setupRemote(context, join(tempDir(), 'other.git'))).rejects.toMatchObject({
      code: 'REMOTE_EXISTS',
      details: { url: serverDir },
    })
  })

  it('leaves the hub alone when the repository cannot be reached', async () => {
    const context = createTestContext(hubDir)

    await expect(setupRemote(context, join(tempDir(), 'missing.git'))).rejects.toMatchObject({
      code: 'REMOTE_UNAVAILABLE',
    })
    expect(existsSync(join(hubDir, '.git'))).toBe(false)
  })

  it('refuses a hub inside another repository', async () => {
    await runGit(['init', '--quiet'], tempDir())

    await expect(setupRemote(createTestContext(hubDir), serverDir)).rejects.toMatchObject({
      code: 'HUB_INSIDE_REPOSITORY',
    })
  })

  it('refuses an address with a password without repeating it', async () => {
    const password = 'my-own-word'
    const result = setupRemote(createTestContext(hubDir), `https://me:${password}@example.test/hub`)

    await expect(result).rejects.toMatchObject({ code: 'REMOTE_URL_HAS_PASSWORD' })
    await expect(result).rejects.not.toThrow(password)
  })
})
