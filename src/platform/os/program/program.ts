import { delimiter, isAbsolute } from 'node:path'
import { HubError } from '../../errors'

// How to start a program without a shell: the file and what goes before its own arguments.
export interface ProgramCommand {
  file: string
  leadingArgs: string[]
}

// Undefined when the program is not on PATH. Relative entries are skipped, so a file in the
// current folder never passes for an installed program.
export type FindProgram = (
  name: string,
  searchPath: string | undefined,
) => Promise<ProgramCommand | undefined>

export function splitSearchPath(searchPath: string | undefined): string[] {
  const dirs = (searchPath ?? '').split(delimiter).map((dir) => dir.replaceAll('"', ''))

  return dirs.filter((dir) => isAbsolute(dir))
}

export function programNotStartable(name: string, path: string): HubError {
  return new HubError(
    'PROGRAM_NOT_STARTABLE',
    `Cannot start "${name}": ${path} is a command file of an unknown kind. Install "${name}" with its own installer or with npm.`,
    { program: name, path },
  )
}
