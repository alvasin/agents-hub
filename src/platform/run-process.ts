import { execFile } from 'node:child_process'

// Node stops a program after 1 MB of output by default.
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

export interface ProcessFailure {
  // True when the program itself is not installed.
  isNotFound: boolean
  message: string
  // Missing when the program did not start or was killed.
  exitCode?: number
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
  canUseTerminal = false,
): Promise<string> {
  // A hidden window would also hide a password prompt of the program, and it would wait forever.
  const options = { cwd, env, windowsHide: !canUseTerminal, maxBuffer: MAX_OUTPUT_BYTES }

  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error === null) {
        resolve(stdout)
        return
      }

      const { code } = error as { code?: unknown }
      const isNotFound = code === 'ENOENT'
      const exitCode = typeof code === 'number' ? code : undefined
      const output = stderr.trim()
      const message = output === '' ? error.message : output
      reject(new ProcessError({ isNotFound, message, exitCode }))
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
