import { describe, expect, it } from 'vitest'
import { runProcess } from './run-process'

describe('runProcess', () => {
  it('returns output larger than the 1 MB default of Node', async () => {
    const size = 3 * 1024 * 1024

    const output = await runProcess(process.execPath, [
      '-e',
      `process.stdout.write('x'.repeat(${size}))`,
    ])

    expect(output.length).toBe(size)
  })
})
