import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createEmptyManifest, MANIFEST_FILE, readManifest } from './manifest'

const tempDir = useTempDir('manifest')

beforeEach(() => {
  mkdirSync(join(tempDir(), '.hub'))
})

function writeManifest(text: string): void {
  writeFileSync(join(tempDir(), MANIFEST_FILE), text)
}

describe('readManifest', () => {
  it('starts empty when the hub has not synced yet', async () => {
    expect(await readManifest(tempDir())).toEqual(createEmptyManifest())
  })

  it('reads entries of every kind', async () => {
    const manifest = {
      version: 1,
      targets: {
        codex: {
          home: '/home/me/.codex',
          entries: [
            { kind: 'file', path: '/home/me/.codex/AGENTS.md', hash: 'a1' },
            { kind: 'link', path: '/home/me/.codex/skills/seo', target: '/hub/skills/seo' },
            {
              kind: 'copy',
              path: '/home/me/.codex/skills/git',
              target: '/hub/skills/git',
              hash: 'b2',
            },
          ],
        },
      },
    }
    writeManifest(JSON.stringify(manifest))

    expect(await readManifest(tempDir())).toEqual(manifest)
  })

  it('stops on a broken manifest instead of starting over', async () => {
    writeManifest('{ not json')
    await expect(readManifest(tempDir())).rejects.toMatchObject({ code: 'SYNC_MANIFEST_INVALID' })

    writeManifest(
      JSON.stringify({
        version: 1,
        targets: { codex: { home: '/x', entries: [{ kind: 'file' }] } },
      }),
    )
    await expect(readManifest(tempDir())).rejects.toMatchObject({ code: 'SYNC_MANIFEST_INVALID' })
  })
})
