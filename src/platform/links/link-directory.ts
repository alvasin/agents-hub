import { cp, mkdir, rm, symlink, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Logger } from '../log/logger'
import { inspectPath } from './inspect'

export type LinkMethod = 'link' | 'copy'

export type CreateLink = (target: string, linkPath: string) => Promise<void>

// 'junction' needs no admin rights on Windows; the type is ignored on other OSes.
const createSystemLink: CreateLink = (target, linkPath) => symlink(target, linkPath, 'junction')

export async function linkDirectory(
  target: string,
  linkPath: string,
  logger: Logger,
  createLink: CreateLink = createSystemLink,
): Promise<LinkMethod> {
  await mkdir(dirname(linkPath), { recursive: true })

  try {
    await createLink(target, linkPath)
    logger.debug(`link created ${linkPath} -> ${target}`)
    return 'link'
  } catch (error) {
    const isAlreadyThere = (error as NodeJS.ErrnoException).code === 'EEXIST'
    if (isAlreadyThere) {
      throw error
    }

    logger.warn(`cannot create link ${linkPath} (${String(error)}), copying instead`)
  }

  await cp(target, linkPath, { recursive: true })
  logger.debug(`copy created ${linkPath} <- ${target}`)

  return 'copy'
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
