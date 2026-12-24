import { readdir } from 'node:fs/promises'
import { inspectPath } from '../../platform/links/inspect'

// Why a skill folder of an agent does not go to the hub.
export type KeptOutReason = 'link' | 'git-clone' | 'secrets'

// Another tool updates links and clones in place, and secrets must not get into the hub's
// git repository.
export async function findKeptOutReason(skillDir: string): Promise<KeptOutReason | undefined> {
  if ((await inspectPath(skillDir)).kind === 'link') {
    return 'link'
  }

  const names = await readdir(skillDir)
  if (names.includes('.git')) {
    return 'git-clone'
  }
  if (names.includes('.env')) {
    return 'secrets'
  }

  return undefined
}
