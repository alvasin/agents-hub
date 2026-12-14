import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { HubError } from './errors'

export interface PathEnvironment {
  homeDir: string
  env: Record<string, string | undefined>
}

// Matches $NAME, ${NAME} and %NAME%. Config files are shared between OSes,
// so all three forms are accepted everywhere.
const VARIABLE_PATTERN = /\$\{(\w+)\}|\$(\w+)|%(\w+)%/g

export function expandPath(input: string, environment: PathEnvironment): string {
  const withHome = expandHome(input, environment.homeDir)

  return withHome.replace(VARIABLE_PATTERN, (_match, braced, plain, percent) => {
    const name: string = braced ?? plain ?? percent
    const value = environment.env[name]
    if (value === undefined) {
      throw new HubError(
        'PATH_VARIABLE_NOT_SET',
        `Environment variable "${name}" used in path "${input}" is not set`,
        { variable: name, path: input },
      )
    }

    return value
  })
}

// Strictly inside: the folder itself does not count.
export function isInsideDir(dir: string, path: string): boolean {
  const relativePath = relative(dir, path)

  const isDirItself = relativePath === ''
  const goesUp = relativePath === '..' || relativePath.startsWith(`..${sep}`)
  const isOnAnotherDrive = isAbsolute(relativePath)

  return !isDirItself && !goesUp && !isOnAnotherDrive
}

export function resolvePath(input: string, baseDir: string, environment: PathEnvironment): string {
  const expanded = expandPath(input, environment)
  if (isAbsolute(expanded)) {
    return resolve(expanded)
  }

  return resolve(baseDir, expanded)
}

function expandHome(input: string, homeDir: string): string {
  const isHomeOnly = input === '~'
  const startsWithHome = input.startsWith('~/') || input.startsWith('~\\')

  if (isHomeOnly) {
    return homeDir
  }

  if (startsWithHome) {
    return join(homeDir, input.slice(2))
  }

  return input
}
