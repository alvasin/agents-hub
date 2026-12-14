// For .catch() on file system calls: a missing path becomes undefined, any other error is rethrown.
// ENOTDIR counts as missing: on Unix a path under a file reports it, Windows reports ENOENT.
export function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  const isMissing = error.code === 'ENOENT' || error.code === 'ENOTDIR'
  if (isMissing) {
    return undefined
  }

  throw error
}
