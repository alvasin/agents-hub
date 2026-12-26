import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { inspectPath } from '../../platform/links/inspect'
import { commitSkills, createSkillRepo, GIT_TEST_TIMEOUT } from '../../testing/git-repo'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import { createTwoAgentHub, type TwoAgentHub, writeHubConfig } from '../../testing/two-agent-hub'
import { setSkillsEnabled } from '../changes/enable-skills'
import { removeSource } from '../changes/manage-sources'
import { LOCAL_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { diagnoseHub } from '../diagnose-hub'
import { getSkills } from '../skills/get-skills'
import { getCacheDir } from '../sources/git'
import { MANIFEST_FILE, readManifest, writeManifest } from '../state/manifest'
import { syncAfterChange } from './sync-after-change'
import { syncHub } from './sync-hub'

const tempDir = useTempDir('failure-isolation')
const now = new Date('2026-12-25T10:00:00Z')
const options = { dryRun: false, targetIds: [], now }
let hub: TwoAgentHub
let context: HubContext

beforeEach(() => {
  hub = createTwoAgentHub(tempDir())
  const base = createTestContext(hub.hubDir)
  context = { ...base, environment: { homeDir: tempDir(), env: {} } }
})

describe('one agent that cannot be synced', () => {
  it('does not stop an agent of another workspace', async () => {
    breakClaudeWorkspace()

    const { targets: outcomes } = await syncHub(context, options)

    expect(outcomes).toMatchObject([
      {
        kind: 'failed',
        targetId: 'claude-code',
        home: hub.claudeHome,
        error: { code: 'INSTRUCTION_NOT_FOUND' },
      },
      { kind: 'applied', plan: { targetId: 'codex' } },
    ])
    expect((await inspectPath(join(hub.codexHome, 'skills', 'seo'))).kind).toBe('link')
  })

  it('keeps what the hub placed there and what the manifest knows about it', async () => {
    await syncHub(context, options)
    const before = (await readManifest(hub.hubDir)).targets['claude-code']
    breakClaudeWorkspace()

    await syncHub(context, options)

    expect((await readManifest(hub.hubDir)).targets['claude-code']).toEqual(before)
    expect((await inspectPath(join(hub.claudeHome, 'skills', 'seo'))).kind).toBe('link')
  })

  it('is reported when only its plan fails', async () => {
    await pointManifestOutsideClaudeHome()

    const { targets: outcomes } = await syncHub(context, options)

    expect(outcomes).toMatchObject([
      { kind: 'failed', targetId: 'claude-code', error: { code: 'SYNC_PATH_OUTSIDE_HOME' } },
      { kind: 'applied' },
    ])
  })

  it('is an error for doctor, which still checks the others', async () => {
    breakClaudeWorkspace()

    const diagnostics = await diagnoseHub(context, now)

    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        level: 'error',
        code: 'INSTRUCTION_NOT_FOUND',
        targetId: 'claude-code',
      }),
    )
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: 'TARGET_OUT_OF_SYNC', targetId: 'codex' }),
    )
  })
})

describe('a sync that fails after a change in the hub', () => {
  it('is returned together with the change', async () => {
    writeManifestText('not json')

    const { changed, sync } = await setSkillsEnabled(context, undefined, ['seo'], false, now)

    expect(changed).toEqual(['seo'])
    expect(sync).toMatchObject({ kind: 'failed', error: { code: 'SYNC_MANIFEST_INVALID' } })
    expect((await getSkills(context)).selector).toEqual({ exclude: ['seo'] })
  })

  it('is finished by the next sync', async () => {
    await syncHub(context, options)
    const manifest = readFileSync(join(hub.hubDir, MANIFEST_FILE), 'utf8')
    writeManifestText('not json')
    await setSkillsEnabled(context, undefined, ['seo'], false, now)
    writeManifestText(manifest)

    const sync = await syncAfterChange(context, now)

    expect(sync.kind).toBe('synced')
    expect(existsSync(join(hub.codexHome, 'skills', 'seo'))).toBe(false)
  })

  it('does not hide a bug', async () => {
    const broken = { ...context, os: undefined as unknown as HubContext['os'] }

    await expect(syncAfterChange(broken, now)).rejects.toBeInstanceOf(TypeError)
  })
})

it(
  'keeps the downloaded source while an agent may still link to it',
  async () => {
    const repo = join(tempDir(), 'repo')
    await createSkillRepo(repo)
    await commitSkills(repo, { review: '# review' })
    writeHubConfig(
      hub.hubDir,
      'personal: {}',
      `sources:\n  remote:\n    - { git: ${JSON.stringify(repo)}, path: skills }`,
    )
    await syncHub(context, options)
    await pointManifestOutsideClaudeHome()

    const { id } = await removeSource(context, repo, now)

    expect(existsSync(getCacheDir(hub.hubDir, id))).toBe(true)
    expect(existsSync(join(hub.claudeHome, 'skills', 'review', 'SKILL.md'))).toBe(true)
  },
  GIT_TEST_TIMEOUT,
)

// Claude Code moves to a workspace whose instruction file does not exist.
function breakClaudeWorkspace(): void {
  writeHubConfig(hub.hubDir, 'personal: {}\n  broken: { instructions: [missing.md] }')
  const path = join(hub.hubDir, LOCAL_CONFIG_FILE)
  const text = readFileSync(path, 'utf8')
  writeFileSync(
    path,
    text.replace('claude-code, workspace: personal', 'claude-code, workspace: broken'),
  )
}

async function pointManifestOutsideClaudeHome(): Promise<void> {
  const manifest = await readManifest(hub.hubDir)
  const target = manifest.targets['claude-code'] ?? { home: hub.claudeHome, entries: [] }
  const outside = { kind: 'file' as const, path: join(tempDir(), 'outside.md'), hash: 'unused' }

  await writeManifest(hub.hubDir, {
    ...manifest,
    targets: {
      ...manifest.targets,
      'claude-code': { ...target, entries: [...target.entries, outside] },
    },
  })
}

function writeManifestText(text: string): void {
  mkdirSync(join(hub.hubDir, '.hub'), { recursive: true })
  writeFileSync(join(hub.hubDir, MANIFEST_FILE), text)
}
