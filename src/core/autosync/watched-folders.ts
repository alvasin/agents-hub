import { dirname, join } from 'node:path'
import { getAdapter } from '../../adapters/registry'
import { resolvePath } from '../../platform/paths'
import type { WatchedFolder } from '../../platform/watch-folders'
import type { HubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { resolveTargetHome } from '../state/target-home'

// The hub's own files here change on every run and never need a sync.
const IGNORED_HUB_NAMES = ['.hub', '.git']

// The tool's own log folder and what a running watcher keeps next to the settings.
const IGNORED_SETTINGS_NAMES = ['logs', 'watch.sock', 'watch.sock.lock', 'watch.sock.lock.takeover']

// Where the user turns autosync off.
export function getSettingsFolder({ os, environment }: HubContext): WatchedFolder {
  return { path: os.getConfigDir(environment), ignoredNames: IGNORED_SETTINGS_NAMES }
}

// Only these folders, not what is inside them: agents see edits of a skill through the link.
export function getWatchedFolders(config: HubConfig, context: HubContext): WatchedFolder[] {
  const { hubDir, environment, os } = context
  const workspaces = Object.values(config.workspaces)
  const instructionDirs = workspaces
    .flatMap((workspace) => workspace.instructions)
    .map((file) => dirname(resolvePath(file, hubDir, environment)))
  const skillDirs = config.sources.local.map((dir) => resolvePath(dir, hubDir, environment))
  const agentSkillDirs = config.targets.map((target) => {
    const adapter = getAdapter(target.agent)

    return join(resolveTargetHome(target.home, adapter, context), adapter.importLayout.skillsDir)
  })

  const folders: WatchedFolder[] = [{ path: hubDir, ignoredNames: IGNORED_HUB_NAMES }]
  for (const path of [...skillDirs, ...instructionDirs, ...agentSkillDirs]) {
    const isListed = folders.some((folder) => os.isSamePath(folder.path, path))
    if (!isListed) {
      folders.push({ path })
    }
  }

  return folders
}
