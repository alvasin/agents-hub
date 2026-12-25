import { access, constants, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { type FindProgram, splitSearchPath } from './program'

export const findUnixProgram: FindProgram = async (name, searchPath) => {
  for (const dir of splitSearchPath(searchPath)) {
    const file = join(dir, name)
    if (await isExecutableFile(file)) {
      return { file, leadingArgs: [] }
    }
  }

  return undefined
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)

    return (await stat(path)).isFile()
  } catch {
    return false
  }
}
