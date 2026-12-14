import { createHash, type Hash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export async function hashFile(path: string): Promise<string> {
  const content = await readFile(path)

  return createHash('sha256').update(content).digest('hex')
}

// Covers file names and contents, so a renamed, added or edited file changes the hash.
export async function hashDirectory(dir: string): Promise<string> {
  const hash = createHash('sha256')

  await addDirectoryToHash(hash, dir, dir)

  return hash.digest('hex')
}

async function addDirectoryToHash(hash: Hash, rootDir: string, dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true })
  const sortedEntries = entries.sort((first, second) => first.name.localeCompare(second.name))

  for (const entry of sortedEntries) {
    const path = join(dir, entry.name)
    const relativePath = relative(rootDir, path).replaceAll('\\', '/')

    if (entry.isDirectory()) {
      hash.update(`dir:${relativePath}\n`)
      await addDirectoryToHash(hash, rootDir, path)
      continue
    }

    hash.update(`file:${relativePath}\n`)
    hash.update(await readFile(path))
    hash.update('\n')
  }
}
