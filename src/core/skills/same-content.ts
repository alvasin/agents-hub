import { hashDirectory } from '../../platform/hash'
import type { Logger } from '../../platform/log/logger'

// Folders that cannot be read count as different: nothing may be replaced on a guess.
export async function hasSameContent(
  first: string,
  second: string,
  logger: Logger,
): Promise<boolean> {
  try {
    return (await hashDirectory(first)) === (await hashDirectory(second))
  } catch (error) {
    logger.debug(`cannot compare ${first} with ${second}: ${String(error)}`)
    return false
  }
}
