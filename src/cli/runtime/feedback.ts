import type { CliIo } from './cli-io'
import type { GlobalOptions } from './global-options'
import { isInteractive } from './interaction'

interface ProgressMessages {
  start: string
  success: string
  failure: string
}

export async function withSpinner<T>(
  io: CliIo,
  options: GlobalOptions,
  messages: ProgressMessages,
  action: () => Promise<T>,
  hasFailed: (result: T) => boolean = () => false,
): Promise<T> {
  if (!isInteractive(io, options) || options.quiet === true) {
    return action()
  }

  const spinner = io.prompts.spinner(messages.start)
  let isFailure = true
  try {
    const result = await action()
    isFailure = hasFailed(result)
    return result
  } finally {
    spinner.stop(isFailure ? messages.failure : messages.success, isFailure)
  }
}

export function showSummary(
  io: CliIo,
  options: GlobalOptions,
  lines: string[],
  title: string,
): void {
  if (isInteractive(io, options)) {
    const hasContent = lines.some((line) => line.trim() !== '')
    if (hasContent) {
      io.prompts.note(lines, title)
    }

    return
  }

  for (const line of lines) {
    io.stdout(line)
  }
}
