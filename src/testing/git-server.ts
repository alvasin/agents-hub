import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { getIsolatedGitEnvironment } from '../platform/git'

export interface GitServer {
  url: string
  // Everyone can read when true; otherwise the server asks to sign in, as GitHub does.
  isPublic: boolean
  close(): Promise<void>
}

// A real git server on this computer, for what a folder cannot show: who may read a repository.
export async function startGitServer(rootDir: string, isPublic: boolean): Promise<GitServer> {
  const server = createServer((request, response) => {
    const canEnter = gitServer.isPublic || request.headers.authorization !== undefined
    if (!canEnter) {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' }).end()
      return
    }

    runGitBackend(rootDir, request, response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const { port } = server.address() as AddressInfo
  const gitServer: GitServer = {
    url: `http://127.0.0.1:${port}`,
    isPublic,
    async close() {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    },
  }

  return gitServer
}

function runGitBackend(rootDir: string, request: IncomingMessage, response: ServerResponse): void {
  const { pathname, search } = new URL(request.url ?? '/', 'http://localhost')
  const backend = spawn('git', ['http-backend'], {
    env: {
      ...getIsolatedGitEnvironment(),
      GIT_PROJECT_ROOT: rootDir,
      GIT_HTTP_EXPORT_ALL: '1',
      GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
      PATH_INFO: pathname,
      QUERY_STRING: search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers['content-type'] ?? '',
      CONTENT_LENGTH: request.headers['content-length'] ?? '',
      HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '',
      REMOTE_USER: 'test',
    },
  })
  const chunks: Buffer[] = []

  backend.stdin.on('error', () => {})
  request.pipe(backend.stdin)
  backend.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
  backend.on('close', () => {
    const output = Buffer.concat(chunks)
    const headerEnd = output.indexOf('\r\n\r\n')
    const headers = output.toString('latin1', 0, headerEnd).split('\r\n')

    for (const header of headers) {
      const [name = '', value = ''] = header.split(': ')
      if (name === 'Status') {
        response.statusCode = Number.parseInt(value, 10)
      } else {
        response.setHeader(name, value)
      }
    }
    response.end(output.subarray(headerEnd + 4))
  })
}
