import { mkdir } from 'node:fs/promises'
import { runGit } from '../../platform/git'

export async function createGitRepository(hubDir: string): Promise<void> {
  await mkdir(hubDir, { recursive: true })

  await runGit(['init', '--quiet'], hubDir)
}
