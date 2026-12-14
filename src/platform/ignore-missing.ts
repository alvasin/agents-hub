// For .catch() on file system calls: a missing path becomes undefined, any other error is rethrown.
export function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code === 'ENOENT') {
    return undefined
  }

  throw error
}
