import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../testing/temp-dir'
import { hashDirectory, hashFile, hashText } from './hash'

const tempDir = useTempDir('hash')
let dir: string

beforeEach(() => {
  dir = join(tempDir(), 'skill')
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), '# skill')
  writeFileSync(join(dir, 'scripts', 'run.sh'), 'echo run')
})

describe('hash', () => {
  it('gives a file the same hash as its text', async () => {
    expect(await hashFile(join(dir, 'SKILL.md'))).toBe(hashText('# skill'))
  })

  it('changes the folder hash when a file is edited or renamed', async () => {
    const original = await hashDirectory(dir)
    expect(await hashDirectory(dir)).toBe(original)

    writeFileSync(join(dir, 'scripts', 'run.sh'), 'echo edited')
    const edited = await hashDirectory(dir)
    expect(edited).not.toBe(original)

    renameSync(join(dir, 'scripts', 'run.sh'), join(dir, 'scripts', 'start.sh'))
    expect(await hashDirectory(dir)).not.toBe(edited)
  })
})
