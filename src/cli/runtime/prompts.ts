import * as clack from '@clack/prompts'
import { HubError } from '../../platform/errors'
import type { CliIo } from './cli-io'
import type { GlobalOptions } from './create-context'

export interface Spinner {
  stop(message: string, isFailure?: boolean): void
}

export interface SelectOption {
  value: string
  label: string
  // Shown next to the focused option only.
  hint?: string
  // Shown but never focused, e.g. a group heading.
  isDisabled?: boolean
}

export interface Prompts {
  confirm(message: string, options?: { defaultValue?: boolean }): Promise<boolean | undefined>
  spinner(message: string): Spinner
  note(lines: string[], title: string): void
  text(message: string, options?: { defaultValue?: string }): Promise<string | undefined>
  select(message: string, options: SelectOption[]): Promise<string | undefined>
  multiselect(
    message: string,
    options: SelectOption[],
    initialValues: string[],
  ): Promise<string[] | undefined>
}

export const prompts: Prompts = {
  async confirm(message, options) {
    const answer = await clack.confirm({ message, initialValue: options?.defaultValue ?? true })
    return clack.isCancel(answer) ? undefined : answer
  },
  spinner(message) {
    const spinner = clack.spinner()
    spinner.start(message)
    return {
      stop(text, isFailure) {
        if (isFailure === true) {
          spinner.error(text)
          return
        }

        spinner.stop(text)
      },
    }
  },
  note(lines, title) {
    clack.note(lines.join('\n'), title)
  },
  async text(message, options) {
    const defaultValue = options?.defaultValue
    const answer = await clack.text({
      message,
      placeholder: defaultValue,
      defaultValue,
      validate(value) {
        const isDefaultAccepted = !value && defaultValue !== undefined
        if (isDefaultAccepted) {
          return undefined
        }

        return value?.trim() ? undefined : 'Enter a value.'
      },
    })
    return clack.isCancel(answer) ? undefined : answer
  },
  async select(message, options) {
    const clackOptions = options.map(({ isDisabled, ...option }) => ({
      ...option,
      disabled: isDisabled,
    }))
    const answer = await clack.select({ message, options: clackOptions })
    return clack.isCancel(answer) ? undefined : answer
  },
  async multiselect(message, options, initialValues) {
    const answer = await clack.multiselect({ message, options, initialValues, required: false })
    return clack.isCancel(answer) ? undefined : answer
  },
}

export function quoteArgument(value: string): string {
  if (/^[a-zA-Z0-9_./:@=-]+$/.test(value)) {
    return value
  }

  return `'${value.replaceAll("'", "'\\''")}'`
}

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

export function printCommand(io: CliIo, args: string[]): void {
  io.stdout(io.theme.muted(`→ agents-hub ${args.map(quoteArgument).join(' ')}`))
}
