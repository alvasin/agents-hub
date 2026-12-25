import * as clack from '@clack/prompts'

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
