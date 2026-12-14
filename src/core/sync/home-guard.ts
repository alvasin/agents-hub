import { isAbsolute, relative, sep } from 'node:path'
import { pathOutsideHome } from './sync-errors'

// The single check that keeps sync from writing or removing anything outside the target's home.
export function checkInsideHome(
  targetId: string,
  home: string,
  entries: Array<{ path: string }>,
): void {
  for (const entry of entries) {
    if (!isInsideHome(home, entry.path)) {
      throw pathOutsideHome(targetId, entry.path, home)
    }
  }
}

function isInsideHome(home: string, path: string): boolean {
  const relativePath = relative(home, path)

  const isHomeItself = relativePath === ''
  const goesUp = relativePath === '..' || relativePath.startsWith(`..${sep}`)
  const isOnAnotherDrive = isAbsolute(relativePath)

  return !isHomeItself && !goesUp && !isOnAnotherDrive
}
