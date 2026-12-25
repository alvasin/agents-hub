import { expect, it } from 'vitest'
import { formatErrorLine } from './cli-io'

it('erases the spinner line before a warning in a terminal', () => {
  expect(formatErrorLine('warn: careful', true)).toBe('\r\u001b[2Kwarn: careful\n')
})

it('writes plain text when the output is redirected', () => {
  expect(formatErrorLine('warn: careful', false)).toBe('warn: careful\n')
})
