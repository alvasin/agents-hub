import { mkdir } from 'node:fs/promises'
import { ProcessError, runProcess } from '../../platform/run-process'
import { getIsolatedGitEnvironment } from '../sources/git'
import { gitNotFound } from '../sources/source-errors'

export async function createGitRepository(hubDir: string): Promise<void> {
  await mkdir(hubDir, { recursive: true })

  try {
    await runProcess('git', ['init', '--quiet'], hubDir, getIsolatedGitEnvironment())
  } catch (error) {
    if (error instanceof ProcessError && error.failure.isNotFound) {
      throw gitNotFound()
    }

    throw error
  }
}
