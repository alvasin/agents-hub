import { lstat, readlink, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { ignoreMissing } from '../ignore-missing'

export type PathState =
  | { kind: 'missing' }
  | { kind: 'file' }
  | { kind: 'directory' }
  | { kind: 'link'; target: string; isBroken: boolean }

// Junctions on Windows are reported as symbolic links, so both kinds land in 'link'.
export async function inspectPath(path: string): Promise<PathState> {
  const entry = await lstat(path).catch(ignoreMissing)
  if (entry === undefined) {
    return { kind: 'missing' }
  }

  if (entry.isSymbolicLink()) {
    const rawTarget = await readlink(path)
    const target = resolve(dirname(path), rawTarget)
    const targetEntry = await stat(path).catch(ignoreMissing)
    return { kind: 'link', target, isBroken: targetEntry === undefined }
  }

  if (entry.isDirectory()) {
    return { kind: 'directory' }
  }

  return { kind: 'file' }
}
