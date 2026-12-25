import { spawn } from 'node:child_process'
import { getIsolatedGitEnvironment } from './git'

export interface GitBlob {
  id: string
  size: number
  // Missing for a blob over the size limit.
  content?: Buffer
}

// Reads many files from the git storage with one process: starting one per file is slow on Windows.
// Rejects unless every requested blob was read, so a caller never mistakes a gap for a clean file.
export function readGitBlobs(
  repositoryDir: string,
  ids: string[],
  maxSize: number,
  onBlob: (blob: GitBlob) => void,
): Promise<void> {
  if (ids.length === 0) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const git = spawn('git', ['--no-replace-objects', 'cat-file', '--batch'], {
      cwd: repositoryDir,
      env: getIsolatedGitEnvironment(),
      windowsHide: true,
    })
    let readCount = 0
    const consume = createBatchReader(maxSize, (blob) => {
      readCount += 1
      onBlob(blob)
    })

    git.on('error', reject)
    git.stdin.on('error', reject)
    git.stderr.resume()
    git.stdout.on('data', (chunk: Buffer) => {
      try {
        consume(chunk)
      } catch (error) {
        git.kill()
        reject(error)
      }
    })
    git.on('close', () => {
      if (readCount === ids.length) {
        resolve()
        return
      }

      reject(new Error(`git returned ${readCount} of ${ids.length} files`))
    })

    git.stdin.end(`${ids.join('\n')}\n`)
  })
}

// The stream repeats "<id> blob <size>\n<content>\n".
function createBatchReader(
  maxSize: number,
  onBlob: (blob: GitBlob) => void,
): (chunk: Buffer) => void {
  let header = ''
  let current: { id: string; size: number; missing: number; parts: Buffer[] } | undefined

  return (chunk) => {
    let rest = chunk

    while (rest.length > 0) {
      if (current === undefined) {
        const lineEnd = rest.indexOf('\n')
        if (lineEnd === -1) {
          header += rest.toString('latin1')
          return
        }

        const { id, size } = parseHeader(header + rest.toString('latin1', 0, lineEnd))
        current = { id, size, missing: size + 1, parts: [] }
        header = ''
        rest = rest.subarray(lineEnd + 1)
        continue
      }

      const part = rest.subarray(0, current.missing)
      current.missing -= part.length
      rest = rest.subarray(part.length)
      const isKept = current.size <= maxSize
      if (isKept) {
        current.parts.push(part)
      }

      if (current.missing === 0) {
        const { id, size, parts } = current
        const content = isKept ? Buffer.concat(parts).subarray(0, size) : undefined
        current = undefined
        onBlob({ id, size, content })
      }
    }
  }
}

function parseHeader(line: string): { id: string; size: number } {
  const [id, type, size] = line.split(' ')
  if (id === undefined || type !== 'blob' || size === undefined) {
    throw new Error(`unexpected answer of git cat-file: ${line}`)
  }

  return { id, size: Number(size) }
}
