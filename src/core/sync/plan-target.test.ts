import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DesiredEntry } from '../../adapters/agent-adapter'
import { hashDirectory, hashText } from '../../platform/hash'
import { useTempDir } from '../../testing/temp-dir'
import { testAdapter } from '../../testing/test-adapter'
import { createTestContext, createTestLogger, type TestLogger } from '../../testing/test-context'
import type { HubContext } from '../context'
import { createEmptyManifest, type Manifest, type ManifestEntry } from '../state/manifest'
import { planTarget } from './plan-target'

const tempDir = useTempDir('sync-plan')
let home: string
let instructionsFile: string
let seoDir: string
let reviewDir: string
let testLogger: TestLogger
let context: HubContext

beforeEach(() => {
  const hubDir = join(tempDir(), 'hub')
  home = join(tempDir(), 'home')
  instructionsFile = join(hubDir, 'instructions', 'AGENTS.md')
  seoDir = join(hubDir, 'skills', 'seo')
  reviewDir = join(hubDir, 'skills', 'review')

  mkdirSync(join(hubDir, 'instructions'), { recursive: true })
  writeFileSync(instructionsFile, '# base')
  mkdirSync(seoDir, { recursive: true })
  writeFileSync(join(seoDir, 'SKILL.md'), '# seo')
  mkdirSync(reviewDir, { recursive: true })
  writeFileSync(join(reviewDir, 'SKILL.md'), '# review')
  mkdirSync(join(home, 'skills'), { recursive: true })

  testLogger = createTestLogger()
  context = createTestContext(hubDir, testLogger)
})

function desiredFor(skillDirs: string[]): DesiredEntry[] {
  const skills = skillDirs.map((dir) => ({ name: dir.split(/[\\/]/).at(-1) ?? '', dir }))

  return testAdapter.desiredState({
    targetId: 'agent',
    home,
    instructions: [{ path: instructionsFile, content: '# base' }],
    skills,
    options: {},
    configuredAgents: [],
    isAutoSync: false,
  })
}

function linkTo(target: string, path: string): void {
  symlinkSync(target, path, context.os.linkType)
}

// Puts the desired state on disk the way the apply step will, and returns its manifest.
function applyByHand(desired: DesiredEntry[]): Manifest {
  const entries: ManifestEntry[] = desired.map((entry) => {
    if (entry.kind === 'file') {
      writeFileSync(entry.path, entry.content)
      return { kind: 'file', path: entry.path, hash: hashText(entry.content) }
    }

    if (entry.kind === 'json-item') {
      throw new Error('JSON items are covered by apply-plan tests')
    }

    linkTo(entry.target, entry.path)
    return { kind: 'link', path: entry.path, target: entry.target }
  })

  const manifest = createEmptyManifest()
  manifest.targets.agent = { home, entries }

  return manifest
}

async function plan(desired: DesiredEntry[], manifest = createEmptyManifest()) {
  const result = await planTarget('agent', home, desired, manifest, context)

  return result.operations.map((operation) => {
    const path = 'entry' in operation ? operation.entry.path : operation.path
    const name = path.slice(home.length + 1).replaceAll('\\', '/')

    if (operation.op === 'skip') {
      return `${operation.op} ${name} (${operation.reason})`
    }

    if (operation.op === 'update' && operation.backup) {
      return `${operation.op} ${name} (backup)`
    }

    return `${operation.op} ${name}`
  })
}

describe('planTarget', () => {
  it('creates everything in an empty home', async () => {
    expect(await plan(desiredFor([seoDir]))).toEqual(['create AGENTS.md', 'create skills/seo'])
  })

  it('keeps what the hub already created and nobody changed', async () => {
    const desired = desiredFor([seoDir])
    const manifest = applyByHand(desired)

    expect(await plan(desired, manifest)).toEqual(['keep AGENTS.md', 'keep skills/seo'])
  })

  it('updates our file when the workspace instructions change', async () => {
    const manifest = applyByHand(desiredFor([seoDir]))
    const desired = desiredFor([seoDir]).map((entry) => {
      if (entry.kind === 'file') {
        return { ...entry, content: '@another.md' }
      }

      return entry
    })

    expect(await plan(desired, manifest)).toEqual(['update AGENTS.md', 'keep skills/seo'])
  })

  it('leaves our file alone when the user edited it', async () => {
    const desired = desiredFor([seoDir])
    const manifest = applyByHand(desired)
    writeFileSync(join(home, 'AGENTS.md'), '# my own notes')

    expect(await plan(desired, manifest)).toEqual([
      'skip AGENTS.md (user-modified)',
      'keep skills/seo',
    ])
  })

  it('replaces a foreign file only with a backup', async () => {
    writeFileSync(join(home, 'AGENTS.md'), '# written before the hub')

    expect(await plan(desiredFor([]))).toEqual(['update AGENTS.md (backup)'])
  })

  it('skips foreign folders and links, but takes over a link that is already correct', async () => {
    mkdirSync(join(home, 'skills', 'seo'))
    linkTo(seoDir, join(home, 'skills', 'review'))

    expect(await plan(desiredFor([seoDir, reviewDir]))).toEqual([
      'create AGENTS.md',
      'skip skills/seo (foreign-dir)',
      'skip skills/review (foreign-link)',
    ])

    rmSync(join(home, 'skills', 'review'))
    linkTo(reviewDir, join(home, 'skills', 'review'))

    expect(await plan(desiredFor([reviewDir]))).toEqual(['create AGENTS.md', 'keep skills/review'])
  })

  it('skips a broken foreign link and recreates a broken one of ours', async () => {
    const manifest = applyByHand(desiredFor([seoDir]))
    linkTo(join(tempDir(), 'gone'), join(home, 'skills', 'review'))
    rmSync(seoDir, { recursive: true })

    expect(await plan(desiredFor([seoDir, reviewDir]), manifest)).toEqual([
      'keep AGENTS.md',
      'update skills/seo',
      'skip skills/review (foreign-broken-link)',
    ])
  })

  it('removes what is no longer desired and forgets what is already gone', async () => {
    const manifest = applyByHand(desiredFor([seoDir, reviewDir]))
    rmSync(join(home, 'skills', 'review'))

    expect(await plan(desiredFor([]), manifest)).toEqual([
      'keep AGENTS.md',
      'remove skills/seo',
      'forget skills/review',
    ])
  })

  it('retries a link for an untouched copy and keeps a copy the user edited', async () => {
    const copyPath = join(home, 'skills', 'seo')
    cpSync(seoDir, copyPath, { recursive: true })
    const copyEntry: ManifestEntry = {
      kind: 'copy',
      path: copyPath,
      target: seoDir,
      hash: await hashDirectory(copyPath),
    }
    const manifest = createEmptyManifest()
    manifest.targets.agent = { home, entries: [copyEntry] }

    const desired = desiredFor([seoDir]).filter((entry) => entry.kind === 'link')

    expect(await plan(desired, manifest)).toEqual(['update skills/seo'])

    writeFileSync(join(copyPath, 'SKILL.md'), '# seo, edited')

    expect(await plan(desired, manifest)).toEqual(['skip skills/seo (user-modified)'])
  })

  it('refuses paths outside the home before touching anything', async () => {
    const outside: DesiredEntry = { kind: 'file', path: join(home, '..', 'evil.md'), content: '' }

    await expect(plan([outside])).rejects.toMatchObject({ code: 'SYNC_PATH_OUTSIDE_HOME' })

    const manifest = createEmptyManifest()
    manifest.targets.agent = {
      home,
      entries: [{ kind: 'file', path: join(tempDir(), 'hub', 'x.md'), hash: '' }],
    }

    await expect(plan([], manifest)).rejects.toMatchObject({ code: 'SYNC_PATH_OUTSIDE_HOME' })
  })

  it('leaves entries of a previous home alone and warns about them', async () => {
    const manifest = createEmptyManifest()
    const oldEntries: ManifestEntry[] = [
      { kind: 'link', path: join(tempDir(), 'old-home', 'skills', 'seo'), target: seoDir },
    ]
    manifest.targets.agent = { home: join(tempDir(), 'old-home'), entries: oldEntries }

    const result = await planTarget('agent', home, desiredFor([seoDir]), manifest, context)

    expect(result.operations.map((operation) => operation.op)).toEqual(['create', 'create'])
    expect(result.leftBehind?.entries).toEqual(oldEntries)
    expect(testLogger.messages('warn')).toHaveLength(1)
  })
})
