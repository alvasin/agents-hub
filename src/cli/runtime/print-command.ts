import type { CliIo } from './cli-io'
import type { GlobalOptions } from './global-options'

export function printCommand(io: CliIo, args: string[]): void {
  io.stdout(io.theme.muted(`→ agents-hub ${args.map(quoteArgument).join(' ')}`))
}

export function globalCommandOptions(options: GlobalOptions): string[] {
  const args: string[] = []
  if (options.hub !== undefined) {
    args.push('--hub', options.hub)
  }
  if (options.verbose === true) {
    args.push('--verbose')
  }

  return args
}

export function quoteArgument(value: string): string {
  if (/^[a-zA-Z0-9_./:@=-]+$/.test(value)) {
    return value
  }

  return `'${value.replaceAll("'", "'\\''")}'`
}
