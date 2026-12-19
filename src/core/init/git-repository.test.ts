import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { createGitRepository } from './git-repository'
import { initHub } from './init-hub'

const tempDir = useTempDir('git-repository')

describe('createGitRepository', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('initializes the hub repository and lets initHub install sync hooks', {
    timeout: GIT_TEST_TIMEOUT,
  }, async () => {
    const hubDir = join(tempDir(), 'hub')
    vi.stubEnv('GIT_DIR', join(tempDir(), 'other.git'))

    await createGitRepository(hubDir)
    const context = createTestContext(hubDir)
    const result = await initHub({ ...context, environment: { homeDir: tempDir(), env: {} } })

    expect(result.hooks?.map(({ name, change }) => [name, change])).toEqual([
      ['post-merge', 'installed'],
      ['post-checkout', 'installed'],
    ])
    expect(readFileSync(join(hubDir, '.git', 'hooks', 'post-merge'), 'utf8')).toContain(
      'sync --auto --quiet',
    )
  })

  it('reports a missing git executable as GIT_NOT_FOUND', async () => {
    // Windows spells it Path, and its environment keys are case-insensitive.
    const pathKeys = Object.keys(process.env).filter((key) => key.toUpperCase() === 'PATH')
    for (const key of pathKeys) {
      vi.stubEnv(key, tempDir())
    }

    await expect(createGitRepository(tempDir())).rejects.toMatchObject({ code: 'GIT_NOT_FOUND' })
  })
})
