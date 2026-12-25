import { lstat, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import {
  type FindProgram,
  type ProgramCommand,
  programNotStartable,
  splitSearchPath,
} from './program'

// The line of an npm or pnpm shim that starts the real program:
//   "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
//   node  "%~dp0\..\codex\bin\codex.js" %*
const SHIM_TARGET_PATTERN = /"%(?:~dp0|dp0%)\\([^"%]+)"\s+%\*/

const SCRIPT_EXTENSIONS = ['.js', '.cjs', '.mjs']

export const findWindowsProgram: FindProgram = async (name, searchPath) => {
  for (const dir of splitSearchPath(searchPath)) {
    const executable = join(dir, `${name}.exe`)
    if (await isFile(executable)) {
      return { file: executable, leadingArgs: [] }
    }

    const shim = join(dir, `${name}.cmd`)
    if (await isFile(shim)) {
      return resolveShim(name, dir, shim)
    }
  }

  return undefined
}

// Node starts a .cmd file only through a shell, which would parse the arguments. The shim just
// names another file, so that file is started directly.
async function resolveShim(name: string, dir: string, shim: string): Promise<ProgramCommand> {
  const target = SHIM_TARGET_PATTERN.exec(await readFile(shim, 'utf8'))?.[1]
  if (target === undefined) {
    throw programNotStartable(name, shim)
  }

  const file = join(dir, target)
  const extension = extname(file).toLowerCase()
  const isKnownKind = extension === '.exe' || SCRIPT_EXTENSIONS.includes(extension)
  if (!isKnownKind || !(await isFile(file))) {
    throw programNotStartable(name, shim)
  }

  if (extension === '.exe') {
    return { file, leadingArgs: [] }
  }

  return { file: process.execPath, leadingArgs: [file] }
}

// lstat, because installers also put links here, and stat fails on aliases of Store apps.
async function isFile(path: string): Promise<boolean> {
  try {
    return !(await lstat(path)).isDirectory()
  } catch {
    return false
  }
}
