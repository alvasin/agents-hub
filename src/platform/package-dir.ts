import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ignoreMissing } from './ignore-missing'

// The bundle (dist/main.js) and the sources (src/...) sit at different depths,
// so the package folder is found by walking up to package.json.
export async function findPackageDir(moduleUrl: string): Promise<string> {
  let dir = dirname(fileURLToPath(moduleUrl))

  while (true) {
    const packageFile = await stat(join(dir, 'package.json')).catch(ignoreMissing)
    if (packageFile !== undefined) {
      return dir
    }

    const parent = dirname(dir)
    if (parent === dir) {
      throw new Error(`package.json not found above ${fileURLToPath(moduleUrl)}`)
    }

    dir = parent
  }
}
