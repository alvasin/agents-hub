import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach } from 'vitest'

// Gives every test its own empty folder and removes it afterwards.
export function useTempDir(name: string): () => string {
  let dir = ''

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), `agents-hub-${name}-`))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  return () => dir
}
