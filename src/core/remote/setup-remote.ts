import { HubError } from '../../platform/errors'
import { runGit } from '../../platform/git'
import { ProcessError } from '../../platform/run-process'
import { isAutosyncOn } from '../autosync/autosync-state'
import { loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { hasGitRepository, installSyncHooks } from '../init/git-hooks'
import { createGitRepository } from '../init/git-repository'
import { withSyncLock } from '../sync/sync-lock'
import { asUnavailable, findOrigin } from './hub-repository'
import { gitFailed, hubInsideRepository, remoteExists, remoteUrlHasPassword } from './remote-errors'
import {
  checkVisibility,
  hasPassword,
  readRemoteRecord,
  type Visibility,
  type VisibilityProbe,
} from './remote-visibility'

export interface SetupRemoteOptions {
  dryRun?: boolean
  canPrompt?: boolean
  probe?: VisibilityProbe
}

export interface RemoteSetup {
  url: string
  // unknown: could not be checked now. Push checks it again and sends nothing until it is clear.
  visibility: Visibility | 'unknown'
  // False when the hub already had this remote.
  created: boolean
}

// Connects the hub to an existing repository. Sends nothing.
export async function setupRemote(
  context: HubContext,
  url: string,
  options: SetupRemoteOptions = {},
): Promise<RemoteSetup> {
  try {
    return await connectRemote(context, url, options)
  } catch (error) {
    if (error instanceof ProcessError) {
      throw gitFailed(error.failure.message)
    }

    throw error
  }
}

async function connectRemote(
  context: HubContext,
  url: string,
  options: SetupRemoteOptions,
): Promise<RemoteSetup> {
  const { hubDir } = context
  if (hasPassword(url)) {
    throw remoteUrlHasPassword()
  }

  const config = await loadHubConfig(context)
  const hasRepository = await hasGitRepository(hubDir)
  if (!hasRepository) {
    await assertOutsideRepository(hubDir)
  }

  const origin = hasRepository ? await findOrigin(hubDir) : undefined
  if (origin !== undefined && origin.configuredUrl !== url) {
    throw remoteExists(origin.configuredUrl)
  }

  const canPrompt = options.canPrompt === true
  await runGit(['ls-remote', '--quiet', '--', url], hubDir, { canPrompt }).catch(asUnavailable)
  // The address after url.insteadOf of the user's git config.
  const realUrl = (await runGit(['ls-remote', '--get-url', '--', url], hubDir)).trim()
  const visibility = await checkVisibilityNow(context, realUrl, options.probe)

  const created = origin === undefined
  if (created && options.dryRun !== true) {
    await withSyncLock(context, async () => {
      if (!hasRepository) {
        await createGitRepository(hubDir)
        if (await isAutosyncOn(config, context)) {
          await installSyncHooks(hubDir)
        }
      }

      await runGit(['remote', 'add', '--', 'origin', url], hubDir)
    })
  }

  return { url, visibility, created }
}

// A new repository inside another one would confuse both.
async function assertOutsideRepository(hubDir: string): Promise<void> {
  let repositoryDir: string
  try {
    repositoryDir = (await runGit(['rev-parse', '--show-toplevel'], hubDir)).trim()
  } catch (error) {
    if (error instanceof ProcessError) {
      return
    }

    throw error
  }

  throw hubInsideRepository(hubDir, repositoryDir)
}

async function checkVisibilityNow(
  context: HubContext,
  url: string,
  probe: VisibilityProbe | undefined,
): Promise<RemoteSetup['visibility']> {
  try {
    return await checkVisibility(url, await readRemoteRecord(context.hubDir, url), probe)
  } catch (error) {
    if (error instanceof HubError && error.code === 'REMOTE_VISIBILITY_UNKNOWN') {
      return 'unknown'
    }

    throw error
  }
}
