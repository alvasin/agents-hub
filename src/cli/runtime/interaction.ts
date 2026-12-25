import { HubError } from '../../platform/errors'
import type { CliIo } from './cli-io'
import type { GlobalOptions } from './global-options'

export function isInteractive(io: CliIo, options: GlobalOptions): boolean {
  return io.isInteractive && options.json !== true && options.interactive !== false
}

export async function askForMissing(
  io: CliIo,
  options: GlobalOptions,
  value: string | undefined,
  name: string,
): Promise<string | undefined> {
  if (value !== undefined) {
    return value
  }

  if (!isInteractive(io, options)) {
    throw new HubError('CLI_MISSING_ARGUMENT', `missing required argument '${name}'`)
  }

  const answer = await io.prompts.text(`Enter ${name}`)
  if (answer === undefined) {
    io.stdout('Cancelled.')
  }

  return answer
}
