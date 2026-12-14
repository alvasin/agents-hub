import { cp, mkdir, rm, symlink, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Logger } from '../log/logger'
import type { OsAdapter } from '../os/os-adapter'
import { inspectPath } from './inspect'

// How a folder ended up in place. A new way to place a folder is a new variant here.
export type LinkResult = { method: 'link' } | { method: 'copy'; reason: string }

export type CreateLink = (target: string, linkPath: string) => Promise<void>

export interface LinkOptions {
  linkType: OsAdapter['linkType']
  logger: Logger
  // Replaces the system call in tests that need a link to fail.
  createLink?: CreateLink
}

function createSystemLink(linkType: OsAdapter['linkType']): CreateLink {
  return (target, linkPath) => symlink(target, linkPath, linkType)
}

export async function linkDirectory(
  target: string,
  linkPath: string,
  options: LinkOptions,
): Promise<LinkResult> {
  const { linkType, logger } = options
  const createLink = options.createLink ?? createSystemLink(linkType)

  await mkdir(dirname(linkPath), { recursive: true })

  try {
    await createLink(target, linkPath)
    logger.debug(`link created ${linkPath} -> ${target}`)

    return { method: 'link' }
  } catch (error) {
    const isAlreadyThere = (error as NodeJS.ErrnoException).code === 'EEXIST'
    if (isAlreadyThere) {
      throw error
    }

    const reason = describeLinkError(error)
    logger.warn(`cannot create link ${linkPath} (${reason}), copying instead`)

    await cp(target, linkPath, { recursive: true })
    logger.debug(`copy created ${linkPath} <- ${target}`)

    return { method: 'copy', reason }
  }
}

function describeLinkError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code
  if (code !== undefined) {
    return code
  }

  return String(error)
}

// Removes only the link itself, never the folder it points to.
export async function removeLink(linkPath: string, logger: Logger): Promise<void> {
  const state = await inspectPath(linkPath)
  if (state.kind !== 'link') {
    throw new Error(`Refusing to remove "${linkPath}": it is a ${state.kind}, not a link`)
  }

  await unlink(linkPath)
  logger.debug(`link removed ${linkPath}`)
}

export async function removeCopy(copyPath: string, logger: Logger): Promise<void> {
  const state = await inspectPath(copyPath)
  if (state.kind !== 'directory') {
    throw new Error(`Refusing to remove "${copyPath}": it is a ${state.kind}, not a folder`)
  }

  await rm(copyPath, { recursive: true })
  logger.debug(`copy removed ${copyPath}`)
}
