import { cp, mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

// Puts a copy of a skill folder into the hub, in place of what is there. An interrupted copy
// must not look like a skill of the hub, so the folder gets its name last.
export async function copyFolder(source: string, destination: string): Promise<void> {
  const parentDir = dirname(destination)
  const partialDir = join(parentDir, `.collecting-${basename(destination)}`)

  await mkdir(parentDir, { recursive: true })
  await rm(partialDir, { recursive: true, force: true })

  try {
    await cp(source, partialDir, { recursive: true, dereference: true })
    await rm(destination, { recursive: true, force: true })
    await rename(partialDir, destination)
  } catch (error) {
    await rm(partialDir, { recursive: true, force: true })
    throw error
  }
}
