import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

// Writes next to the target and renames, so a crash never leaves a half-written file.
export async function writeFileAtomic(path: string, content: string, mode?: number): Promise<void> {
  const tempPath = `${path}.${process.pid}.tmp`

  await mkdir(dirname(path), { recursive: true })

  try {
    await writeFile(tempPath, content, { mode })
    await rename(tempPath, path)
  } catch (error) {
    await rm(tempPath, { force: true })
    throw error
  }
}
