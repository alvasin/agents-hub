import { isInsideDir } from '../../platform/paths'
import { pathOutsideHome } from './state-errors'

// The single check that keeps sync from writing or removing anything outside the target's home.
export function checkInsideHome(
  targetId: string,
  home: string,
  entries: Array<{ path: string }>,
): void {
  for (const entry of entries) {
    if (!isInsideDir(home, entry.path)) {
      throw pathOutsideHome(targetId, entry.path, home)
    }
  }
}
