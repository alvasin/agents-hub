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
    // A sync started by a watcher that a test killed may still be writing here for a moment.
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  return () => dir
}
