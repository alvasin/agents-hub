import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HubError } from '../platform/errors'
import { ignoreMissing } from '../platform/ignore-missing'
import type { OsAdapter } from '../platform/os/os-adapter'
import { type PathEnvironment, resolvePath } from '../platform/paths'
import { writeFileAtomic } from '../platform/write-file-atomic'

export const HUB_DIR_ENV = 'AGENTS_HUB_DIR'
export const HUB_PATH_FILE = 'hub-path'

export interface HubLookup {
  // Value of --hub, if given.
  flag?: string
  cwd: string
  environment: PathEnvironment
  os: OsAdapter
}

// The most explicit choice wins: the flag, then the variable, then the path saved by init.
export async function findHubDir(lookup: HubLookup): Promise<string> {
  const { flag, cwd, environment } = lookup

  if (flag !== undefined) {
    return resolvePath(flag, cwd, environment)
  }

  const envHubDir = environment.env[HUB_DIR_ENV]
  if (envHubDir !== undefined && envHubDir !== '') {
    return resolvePath(envHubDir, cwd, environment)
  }

  const pathFile = getHubPathFile(lookup)
  const savedText = await readFile(pathFile, 'utf8').catch(ignoreMissing)
  const savedHubDir = savedText?.trim()
  if (savedHubDir !== undefined && savedHubDir !== '') {
    return resolvePath(savedHubDir, cwd, environment)
  }

  throw hubNotFound(pathFile)
}

export function getHubPathFile(lookup: Pick<HubLookup, 'environment' | 'os'>): string {
  return join(lookup.os.getConfigDir(lookup.environment), HUB_PATH_FILE)
}

function hubNotFound(pathFile: string): HubError {
  return new HubError(
    'HUB_NOT_FOUND',
    `Hub folder not found. Run "agents-hub init" to create one, or pass --hub <dir> or set ${HUB_DIR_ENV}.`,
    { pathFile },
  )
}

export async function saveHubLocation(
  hubDir: string,
  lookup: Pick<HubLookup, 'environment' | 'os'>,
): Promise<string> {
  const pathFile = getHubPathFile(lookup)
  await writeFileAtomic(pathFile, `${hubDir}\n`)

  return pathFile
}
