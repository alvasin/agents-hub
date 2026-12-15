import { execFile } from 'node:child_process'

export interface ProcessFailure {
  // True when the program itself is not installed.
  isNotFound: boolean
  message: string
}

export class ProcessError extends Error {
  readonly failure: ProcessFailure

  constructor(failure: ProcessFailure) {
    super(failure.message)
    this.name = 'ProcessError'
    this.failure = failure
  }
}

// Runs a program without a shell, so arguments are never parsed as shell syntax.
export function runProcess(
  command: string,
  args: string[],
  cwd?: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env, windowsHide: true }, (error, stdout, stderr) => {
      if (error === null) {
        resolve(stdout)
        return
      }

      const isNotFound = (error as NodeJS.ErrnoException).code === 'ENOENT'
      const output = stderr.trim()
      const message = output === '' ? error.message : output
      reject(new ProcessError({ isNotFound, message }))
    })
  })
}
