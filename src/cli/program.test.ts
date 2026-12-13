import { describe, expect, it } from 'vitest'
import packageJson from '../../package.json' with { type: 'json' }
import { createProgram } from './program'

describe('createProgram', () => {
  it('reports the package version', () => {
    const program = createProgram()

    expect(program.version()).toBe(packageJson.version)
  })

  it('is named agents-hub', () => {
    const program = createProgram()

    expect(program.name()).toBe('agents-hub')
  })
})
