import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DesiredEntry } from '../../adapters/agent-adapter'
import { inspectPath } from '../../platform/links/inspect'
import { useTempDir } from '../../testing/temp-dir'
import { testAdapter } from '../../testing/test-adapter'
import { createTestContext } from '../../testing/test-context'
import type { HubContext } from '../context'
import { BACKUPS_DIR, getBackupRunName } from '../state/backup'
import { createEmptyManifest, type Manifest, readManifest, writeManifest } from '../state/manifest'
import { type ApplyOptions, applyPlan } from './apply-plan'
import { planTarget } from './plan-target'

const tempDir = useTempDir('sync-apply')
let hubDir: string
let home: string
let seoDir: string
let reviewDir: string
let context: HubContext
const options: ApplyOptions = { now: new Date('2026-12-14T10:20:30Z') }

beforeEach(() => {
  hubDir = join(tempDir(), 'hub')
  home = join(tempDir(), 'home')
  seoDir = join(hubDir, 'skills', 'seo')
  reviewDir = join(hubDir, 'skills', 'review')

  mkdirSync(seoDir, { recursive: true })
  writeFileSync(join(seoDir, 'SKILL.md'), '# seo')
  mkdirSync(reviewDir, { recursive: true })
  writeFileSync(join(reviewDir, 'SKILL.md'), '# review')
  mkdirSync(home)

  context = createTestContext(hubDir)
})

function desiredFor(skillDirs: string[]): DesiredEntry[] {
  const skills = skillDirs.map((dir) => ({ name: dir.split(/[\\/]/).at(-1) ?? '', dir }))

  return testAdapter.desiredState({
    targetId: 'agent',
    home,
    instructions: [{ path: '/hub/instructions/AGENTS.md', content: '# base' }],
    skills,
    options: {},
    configuredAgents: [],
    isAutoSync: false,
  })
}

async function sync(desired: DesiredEntry[], applyOptions = options) {
  const manifest = await readManifest(hubDir)
  const plan = await planTarget('agent', home, desired, manifest, context)

  return applyPlan(plan, manifest, context, applyOptions)
}

async function plannedOperations(desired: DesiredEntry[]): Promise<string[]> {
  const plan = await planTarget('agent', home, desired, await readManifest(hubDir), context)

  return plan.operations.map((operation) => operation.op)
}

describe('applyPlan', () => {
  it('puts the desired state on disk, and the next plan only keeps it', async () => {
    const { result } = await sync(desiredFor([seoDir]))

    expect(result.done.map((operation) => operation.op)).toEqual(['create', 'create'])
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe('@/hub/instructions/AGENTS.md')
    expect(await inspectPath(join(home, 'skills', 'seo'))).toMatchObject({ kind: 'link' })
    expect(await plannedOperations(desiredFor([seoDir]))).toEqual(['keep', 'keep'])
  })

  it('backs up a foreign file before replacing it', async () => {
    writeFileSync(join(home, 'AGENTS.md'), '# my original')

    await sync(desiredFor([]))

    const backupPath = join(
      hubDir,
      BACKUPS_DIR,
      getBackupRunName(options.now),
      'agent',
      'AGENTS.md',
    )
    expect(readFileSync(backupPath, 'utf8')).toBe('# my original')
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe('@/hub/instructions/AGENTS.md')
  })

  it('replaces an adopted folder after a backup', async () => {
    const original = join(home, 'skills', 'seo')
    mkdirSync(original, { recursive: true })
    writeFileSync(join(original, 'SKILL.md'), '# my seo')
    await writeManifest(hubDir, {
      version: 1,
      targets: { agent: { home, entries: [{ kind: 'adopted', path: original }] } },
    })

    await sync(desiredFor([seoDir]))

    const backup = join(hubDir, BACKUPS_DIR, getBackupRunName(options.now), 'agent', 'skills')
    expect(readFileSync(join(backup, 'seo', 'SKILL.md'), 'utf8')).toBe('# my seo')
    expect(await inspectPath(original)).toMatchObject({ kind: 'link' })
  })

  it('forgets an adopted original that is no longer desired without removing it', async () => {
    const original = join(home, 'skills', 'mine')
    mkdirSync(original, { recursive: true })
    await writeManifest(hubDir, {
      version: 1,
      targets: { agent: { home, entries: [{ kind: 'adopted', path: original }] } },
    })

    const { manifest } = await sync(desiredFor([]))

    expect(existsSync(original)).toBe(true)
    expect(manifest.targets.agent?.entries.map((entry) => entry.kind)).toEqual(['file'])
  })

  it('removes links that are no longer desired and drops them from the manifest', async () => {
    await sync(desiredFor([seoDir, reviewDir]))

    const { manifest } = await sync(desiredFor([seoDir]))

    expect(existsSync(join(home, 'skills', 'review'))).toBe(false)
    expect(existsSync(join(reviewDir, 'SKILL.md'))).toBe(true)
    expect(manifest.targets.agent?.entries.map((entry) => entry.path)).toEqual([
      join(home, 'AGENTS.md'),
      join(home, 'skills', 'seo'),
    ])
  })

  it('records a copy when the link cannot be created and retries the link later', async () => {
    const failingLink = async () => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    }

    const { result, manifest } = await sync(desiredFor([seoDir]), {
      ...options,
      createLink: failingLink,
    })

    expect(result.copies).toEqual([{ path: join(home, 'skills', 'seo'), reason: 'EPERM' }])
    expect(manifest.targets.agent?.entries[1]).toMatchObject({ kind: 'copy' })

    await sync(desiredFor([seoDir]))

    expect(await inspectPath(join(home, 'skills', 'seo'))).toMatchObject({ kind: 'link' })
  })

  it('keeps going after a failed operation and saves what was done', async () => {
    // A file inside the would-be skills folder makes the link creation fail.
    writeFileSync(join(home, 'skills'), 'not a folder')

    const { result } = await sync(desiredFor([seoDir]))

    expect(result.failures.map((failure) => failure.path)).toEqual([join(home, 'skills', 'seo')])
    expect(result.done.map((operation) => operation.entry.path)).toEqual([join(home, 'AGENTS.md')])

    const saved = await readManifest(hubDir)
    expect(saved.targets.agent?.entries.map((entry) => entry.path)).toEqual([
      join(home, 'AGENTS.md'),
    ])
  })

  it('adopts a foreign link that already points to the right skill', async () => {
    mkdirSync(join(home, 'skills'))
    symlinkSync(seoDir, join(home, 'skills', 'seo'), context.os.linkType)

    const { result } = await sync(desiredFor([seoDir]))

    expect(result.done.map((operation) => operation.op)).toEqual(['create'])
    const saved = await readManifest(hubDir)
    expect(saved.targets.agent?.entries).toContainEqual({
      kind: 'link',
      path: join(home, 'skills', 'seo'),
      target: seoDir,
    })
  })

  it('reports skipped entries with their reason', async () => {
    mkdirSync(join(home, 'skills', 'seo'), { recursive: true })

    const { result } = await sync(desiredFor([seoDir]))

    expect(result.skipped).toEqual([{ path: join(home, 'skills', 'seo'), reason: 'foreign-dir' }])
  })

  it('moves entries of a previous home to "previous"', async () => {
    await sync(desiredFor([seoDir]))
    const oldHome = home
    home = join(tempDir(), 'new-home')

    const { manifest } = await sync(desiredFor([seoDir]))

    expect(manifest.targets.agent?.home).toBe(home)
    expect(manifest.targets.agent?.previous?.[0]?.home).toBe(oldHome)
    expect(existsSync(join(oldHome, 'skills', 'seo'))).toBe(true)
  })
})

describe('manifest file', () => {
  it('is written so it can be read back', async () => {
    const { manifest } = await sync(desiredFor([seoDir]))

    const saved: Manifest = await readManifest(hubDir)
    expect(saved).toEqual(manifest)
    expect(saved).not.toEqual(createEmptyManifest())
  })
})
