import { execFile } from 'node:child_process'

// Node stops a program after 1 MB of output by default.
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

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
  const options = { cwd, env, windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES }

  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout, stderr) => {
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

export interface FinishedProcess {
  stdout: string
  stderr: string
  isTimedOut: boolean
}

// Resolves whatever the exit code is, for programs that explain a failure in their output.
export function runToExit(
  command: string,
  args: string[],
  timeLimitMs: number,
): Promise<FinishedProcess> {
  const options = {
    windowsHide: true,
    timeout: timeLimitMs,
    killSignal: 'SIGKILL',
    maxBuffer: MAX_OUTPUT_BYTES,
  } as const

  return new Promise((resolve) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      const isTimedOut = error?.killed === true
      resolve({ stdout, stderr: stderr || (error?.message ?? ''), isTimedOut })
    })
  })
}
