import { copyFile, rm, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { runGit } from '../../../platform/git'
import { ignoreMissing } from '../../../platform/ignore-missing'

const PUSH_INDEX_FILE = join('.hub', 'push-index')

// In seconds. Not 0: git takes it for an unknown time.
const OLD_INDEX_TIME = 1

// Collects the files in a separate index: until the push is approved, the user's own staged
// changes stay as they are, and what is checked is byte for byte what gets committed.
export async function writeHubTree(hubDir: string, leftOut: string[]): Promise<string> {
  const indexFile = join(hubDir, PUSH_INDEX_FILE)
  const env = { GIT_INDEX_FILE: indexFile }
  const excluded = leftOut.map((path) => `:(exclude,literal)${path}`)

  try {
    // git compares the content of files newer than the index and trusts size and time of the rest.
    // An old time makes it compare them all: a quick edit after a commit may change neither.
    await copyFile(join(hubDir, '.git', 'index'), indexFile)
      .then(() => utimes(indexFile, OLD_INDEX_TIME, OLD_INDEX_TIME))
      .catch(ignoreMissing)
    await runGit(['add', '--all', '--', '.', ...excluded], hubDir, { env })

    return (await runGit(['write-tree'], hubDir, { env })).trim()
  } finally {
    await rm(indexFile, { force: true })
  }
}
