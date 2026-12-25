import { rm } from 'node:fs/promises'
import { connect, createServer, type Server } from 'node:net'
import { HubError } from '../errors'
import { withLock } from '../lock'
import type { Logger } from '../log/logger'

export interface InstanceAddress {
  // A named pipe on Windows, a socket file elsewhere.
  path: string
  // A socket file stays on disk after a crash; a named pipe disappears with its process.
  isFile: boolean
}

export interface Instance {
  release(): Promise<void>
}

// Takes a place that only one process at a time can have, or returns undefined when it is taken.
// The system frees it when the process dies, unlike a PID file, whose PID may later belong to
// another program.
export async function claimInstance(
  address: InstanceAddress,
  logger: Logger,
): Promise<Instance | undefined> {
  if (!address.isFile) {
    return listenOnce(address.path)
  }

  // Every start goes through the lock: a socket file that nobody answers on may also belong to
  // a process that is just about to listen.
  try {
    return await withLock(`${address.path}.lock`, logger, () => claimSocketFile(address.path))
  } catch (error) {
    if (error instanceof HubError && error.code === 'LOCK_BUSY') {
      return undefined
    }

    throw error
  }
}

// Only asks: unlike claimInstance it never takes the place, not even for a moment.
export function isInstanceRunning(address: InstanceAddress): Promise<boolean> {
  return isAnswering(address.path)
}

async function claimSocketFile(path: string): Promise<Instance | undefined> {
  if (await isAnswering(path)) {
    return undefined
  }

  await rm(path, { force: true })

  return listenOnce(path)
}

function isAnswering(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      const isAbandoned = error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
      if (isAbandoned) {
        resolve(false)
      } else {
        reject(error)
      }
    })
  })
}

function listenOnce(path: string): Promise<Instance | undefined> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy())

    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        resolve(undefined)
      } else {
        reject(error)
      }
    })
    server.listen(path, () => resolve({ release: () => closeServer(server) }))
  })
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve())
  })
}
