import { countCommits, findCommit, findCommonCommit } from '../hub-repository'
import { remoteHistoryUnrelated } from '../remote-errors'

export async function compareWithRemote(
  hubDir: string,
  branch: string,
  head: string | undefined,
): Promise<{ baseCommit: string | undefined; incomingCommits: number }> {
  const remoteCommit = await findCommit(hubDir, `refs/remotes/origin/${branch}`)
  if (remoteCommit === undefined) {
    return { baseCommit: undefined, incomingCommits: 0 }
  }

  const baseCommit =
    head === undefined ? undefined : await findCommonCommit(hubDir, head, remoteCommit)
  if (baseCommit === undefined) {
    throw remoteHistoryUnrelated()
  }

  return {
    baseCommit,
    incomingCommits: await countCommits(hubDir, [remoteCommit, `^${baseCommit}`]),
  }
}
