import { chmod, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import { writeFileAtomic } from '../../platform/write-file-atomic'

// After a pull or a branch switch the hub may list other skills or instructions.
export const SYNC_HOOK_NAMES = ['post-merge', 'post-checkout']
const HOOK_MARKER = '# agents-hub auto-sync'

export type HookChange = 'installed' | 'removed' | 'unchanged' | 'foreign'

export interface HookResult {
  name: string
  path: string
  change: HookChange
}

export async function hasGitRepository(hubDir: string): Promise<boolean> {
  const state = await inspectPath(join(hubDir, '.git'))

  return state.kind === 'directory'
}

// A hook the user wrote is never replaced: the hub reports it and leaves it alone.
export async function installSyncHooks(hubDir: string): Promise<HookResult[]> {
  const results: HookResult[] = []

  for (const name of SYNC_HOOK_NAMES) {
    const path = getHookPath(hubDir, name)
    const current = await readFile(path, 'utf8').catch(ignoreMissing)
    const script = renderHook(hubDir)

    if (current === script) {
      results.push({ name, path, change: 'unchanged' })
      continue
    }

    const isForeign = current !== undefined && !current.includes(HOOK_MARKER)
    if (isForeign) {
      results.push({ name, path, change: 'foreign' })
      continue
    }

    await writeFileAtomic(path, script)
    await chmod(path, 0o755)
    results.push({ name, path, change: 'installed' })
  }

  return results
}

export async function removeSyncHooks(hubDir: string, isDryRun = false): Promise<HookResult[]> {
  const results: HookResult[] = []

  for (const name of SYNC_HOOK_NAMES) {
    const path = getHookPath(hubDir, name)
    const current = await readFile(path, 'utf8').catch(ignoreMissing)
    const isOurs = current?.includes(HOOK_MARKER) === true

    if (isOurs) {
      if (!isDryRun) {
        await unlink(path)
      }
      results.push({ name, path, change: 'removed' })
    } else {
      results.push({ name, path, change: 'unchanged' })
    }
  }

  return results
}

function getHookPath(hubDir: string, name: string): string {
  return join(hubDir, '.git', 'hooks', name)
}

// Git runs hooks with sh on every OS, Git for Windows included. A missing CLI must not
// break the git command itself.
function renderHook(hubDir: string): string {
  // Single quotes keep sh from expanding $ or backticks in the path.
  const hubPath = hubDir.replaceAll('\\', '/').replaceAll("'", "'\\''")

  return [
    '#!/bin/sh',
    HOOK_MARKER,
    'if command -v agents-hub >/dev/null 2>&1; then',
    `  agents-hub --hub '${hubPath}' sync --auto --quiet || true`,
    'fi',
    '',
  ].join('\n')
}
