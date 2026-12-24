import { type FSWatcher, watch } from 'node:fs'
import { stat } from 'node:fs/promises'
import { ignoreMissing } from './ignore-missing'
import type { Logger } from './log/logger'

export interface WatchedFolder {
  path: string
  // Entries of the folder whose changes do not matter.
  ignoredNames?: string[]
}

export interface FolderWatcher {
  // Watches exactly these folders from now on. Returns true when the set is not the same as
  // before, also when a folder was replaced with another one under the same name.
  update(folders: WatchedFolder[]): Promise<boolean>
  close(): void
}

// Reports changes of direct children only. A missing folder is skipped until the next update.
export function createFolderWatcher(onChange: () => void, logger: Logger): FolderWatcher {
  let watchers: FSWatcher[] = []
  let currentKey = ''
  let hasBrokenWatcher = false

  function close(): void {
    for (const watcher of watchers) {
      watcher.close()
    }

    watchers = []
  }

  function watchFolder({ path, ignoredNames = [] }: WatchedFolder): void {
    try {
      const watcher = watch(path, (_event, name) => {
        const isIgnored = name !== null && ignoredNames.includes(name)
        if (!isIgnored) {
          onChange()
        }
      })
      // Windows reports an error when the watched folder itself is deleted.
      watcher.on('error', (error) => {
        logger.debug(`stopped watching ${path}: ${String(error)}`)
        watcher.close()
        hasBrokenWatcher = true
        onChange()
      })
      watchers.push(watcher)
    } catch (error) {
      logger.warn(`cannot watch ${path}: ${String(error)}`)
      hasBrokenWatcher = true
    }
  }

  return {
    async update(folders) {
      const states = await Promise.all(
        folders.map(async (folder) => ({ folder, id: await readFolderId(folder.path) })),
      )
      const key = JSON.stringify(states.map(({ folder, id }) => [folder, id ?? null]))
      const isSameSet = key === currentKey
      if (isSameSet && !hasBrokenWatcher) {
        return false
      }

      close()
      currentKey = key
      hasBrokenWatcher = false
      for (const { folder, id } of states) {
        if (id !== undefined) {
          watchFolder(folder)
        }
      }

      return !isSameSet
    },
    close,
  }
}

// Tells a folder from a new one at the same path: the system watches the folder, not the path.
// The creation time is there because Linux gives a freed inode to the next folder.
async function readFolderId(path: string): Promise<string | undefined> {
  const stats = await stat(path, { bigint: true }).catch(ignoreMissing)
  if (stats === undefined) {
    return undefined
  }

  return `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`
}
