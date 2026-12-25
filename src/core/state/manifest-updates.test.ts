import { describe, expect, it } from 'vitest'
import { getOsAdapter } from '../../platform/os/os-adapter'
import { createEmptyManifest, type Manifest } from './manifest'
import { dropEntry, putEntry, setTargetHome } from './manifest-updates'

const { isSamePath } = getOsAdapter()

function manifestWithLink(): Manifest {
  const manifest = setTargetHome(createEmptyManifest(), 'codex', '/home/.codex', isSamePath)

  return putEntry(
    manifest,
    'codex',
    { kind: 'link', path: '/home/.codex/skills/seo', target: '/hub/skills/seo' },
    isSamePath,
  )
}

describe('manifest updates', () => {
  it('replaces an entry with the same path instead of adding a second one', () => {
    const manifest = putEntry(
      manifestWithLink(),
      'codex',
      { kind: 'link', path: '/home/.codex/skills/seo', target: '/hub/skills/seo-v2' },
      isSamePath,
    )

    expect(manifest.targets.codex?.entries).toEqual([
      { kind: 'link', path: '/home/.codex/skills/seo', target: '/hub/skills/seo-v2' },
    ])
  })

  it('drops an entry and leaves the original manifest untouched', () => {
    const original = manifestWithLink()

    const updated = dropEntry(
      original,
      'codex',
      { kind: 'link', path: '/home/.codex/skills/seo', target: '/hub/skills/seo' },
      isSamePath,
    )

    expect(updated.targets.codex?.entries).toEqual([])
    expect(original.targets.codex?.entries).toHaveLength(1)
  })

  it('moves entries to "previous" when the home changes', () => {
    const updated = setTargetHome(manifestWithLink(), 'codex', '/work/.codex', isSamePath)

    expect(updated.targets.codex).toEqual({
      home: '/work/.codex',
      entries: [],
      previous: [
        {
          home: '/home/.codex',
          entries: [{ kind: 'link', path: '/home/.codex/skills/seo', target: '/hub/skills/seo' }],
        },
      ],
    })
  })
})
