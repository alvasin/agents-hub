import type { Command } from 'commander'
import { HubError } from '../../platform/errors'
import type { CliIo } from './cli-io'
import type { GlobalOptions } from './create-context'

export const EXIT_OK = 0
export const EXIT_ERROR = 1

// Returns the exit code. Expected errors become a message; bugs keep their stack.
type CommandAction<Options> = (
  options: Options & GlobalOptions,
  // Positional arguments with their defaults applied.
  args: unknown[],
) => Promise<number>

export function runCommand<Options>(
  io: CliIo,
  setExitCode: (code: number) => void,
  action: CommandAction<Options>,
): (...args: unknown[]) => Promise<void> {
  return async (...args) => {
    const command = args.at(-1) as Command
    const options = command.optsWithGlobals<Options & GlobalOptions>()

    try {
      setExitCode(await action(options, command.processedArgs))
    } catch (error) {
      if (!(error instanceof HubError)) {
        throw error
      }

      reportError(io, error, options)
      setExitCode(EXIT_ERROR)
    }
  }
}

export function reportError(io: CliIo, error: HubError, options: GlobalOptions): void {
  if (error.code === 'CLI_MISSING_ARGUMENT') {
    io.stderr(`error: ${error.message}`)
    return
  }

  if (options.json === true) {
    const { code, message, details } = error
    io.stdout(JSON.stringify({ error: { code, message, details } }, null, 2))
    return
  }

  io.stderr(`${io.theme.error('error:')} ${error.message}`)
}
