import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDir } from '../testing/temp-dir'
import { HubError, toExpectedError } from './errors'

const tempDir = useTempDir('errors')

describe('toExpectedError', () => {
  it('turns a file system failure into an error for the user', async () => {
    const path = join(tempDir(), 'missing.md')
    const failure = await readFile(path).catch((error: unknown) => error)

    expect(toExpectedError(failure)).toMatchObject({
      code: 'FILE_ACCESS_FAILED',
      details: { reason: 'ENOENT', path },
    })
  })

  it('lets a bug through', () => {
    expect(() => toExpectedError(new TypeError('bug'))).toThrow(TypeError)
  })
})

it('keeps the message in JSON', () => {
  const error = new HubError('CODE', 'what happened', { name: 'seo' })

  expect(JSON.parse(JSON.stringify(error))).toEqual({
    code: 'CODE',
    message: 'what happened',
    details: { name: 'seo' },
  })
})
