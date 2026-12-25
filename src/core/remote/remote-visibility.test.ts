import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkVisibility,
  getRepositoryName,
  hasPassword,
  parseRemoteAddress,
  probeAnonymousRead,
  type RemoteRecord,
} from './remote-visibility'

const SSH_ONLY_URL = 'git@git.example.test:me/hub.git'
const noGit = async () => ({ kind: 'no-git-over-https' as const, reason: 'HTTP 404' })

let server: Server | undefined

afterEach(() => {
  server?.close()
  server = undefined
})

async function startServer(status: number, contentType: string): Promise<string> {
  server = createServer((_request, response) => {
    response.writeHead(status, { 'Content-Type': contentType }).end('text')
  })
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))

  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/me/hub.git`
}

describe('parseRemoteAddress', () => {
  it.each([
    ['https://github.com/me/hub.git', 'web', 'https://github.com/me/hub.git'],
    ['https://me@bitbucket.org/me/hub.git', 'web', 'https://bitbucket.org/me/hub.git'],
    ['git@github.com:me/hub.git', 'ssh', 'https://github.com/me/hub.git'],
    ['ssh://git@git.example.test:2222/me/hub', 'ssh', 'https://git.example.test/me/hub'],
    ['file:///srv/hub.git', 'local', undefined],
    ['../hub.git', 'local', undefined],
    ['/srv/hub.git', 'local', undefined],
    ['ext::sh -c something', 'unsupported', undefined],
    ['git://example.test/hub.git', 'unsupported', undefined],
  ])('reads %s as %s', (url, kind, webUrl) => {
    expect(parseRemoteAddress(url)).toEqual(webUrl === undefined ? { kind } : { kind, webUrl })
  })
})

describe('probeAnonymousRead', () => {
  it.each([
    [200, 'application/x-git-upload-pack-advertisement', 'readable'],
    [401, 'text/plain', 'sign-in-required'],
    [404, 'text/html', 'no-git-over-https'],
    [200, 'text/html', 'failed'],
    [403, 'text/html', 'failed'],
    [429, 'text/html', 'failed'],
    [503, 'text/html', 'failed'],
  ])('reads HTTP %i with %s as %s', async (status, contentType, kind) => {
    const url = await startServer(status, contentType)

    expect(await probeAnonymousRead(url)).toMatchObject({ kind })
  })

  it('tells a refused connection from an unknown host', async () => {
    const url = await startServer(200, 'text/plain')
    await new Promise((resolve) => server?.close(resolve))

    expect(await probeAnonymousRead(url)).toMatchObject({ kind: 'no-git-over-https' })
    expect(await probeAnonymousRead('http://hub.invalid/me/hub')).toMatchObject({ kind: 'failed' })
  })
})

describe('checkVisibility', () => {
  it('calls an ssh server without git over https unverified', async () => {
    expect(await checkVisibility(SSH_ONLY_URL, undefined, noGit)).toBe('unverified')
  })

  it.each([
    ['a host known to answer over https', 'git@github.com:me/hub.git', undefined],
    ['an https address', 'https://git.example.test/me/hub.git', undefined],
    [
      'a server that answered before',
      SSH_ONLY_URL,
      { url: SSH_ONLY_URL, visibility: 'private', isAccepted: false } satisfies RemoteRecord,
    ],
  ])('does not call %s unverified', async (_name, url, record) => {
    await expect(checkVisibility(url, record, noGit)).rejects.toMatchObject({
      code: 'REMOTE_VISIBILITY_UNKNOWN',
    })
  })

  it('stops when the answer is unclear', async () => {
    const probe = async () => ({ kind: 'failed' as const, reason: 'timeout' })

    await expect(checkVisibility(SSH_ONLY_URL, undefined, probe)).rejects.toMatchObject({
      code: 'REMOTE_VISIBILITY_UNKNOWN',
    })
  })
})

describe('repository address', () => {
  it.each([
    ['https://github.com/me/my-hub.git', 'my-hub'],
    ['git@host:my-hub', 'my-hub'],
    ['C:\\repos\\my-hub.git\\', 'my-hub'],
  ])('names the repository of %s', (url, name) => {
    expect(getRepositoryName(url)).toBe(name)
  })

  it('finds a password or a token in the address', () => {
    expect(hasPassword(`https://me:${'password'}@example.com/hub`)).toBe(true)
    expect(hasPassword(`https://${'0123456789'.repeat(4)}@example.com/hub`)).toBe(true)
    expect(hasPassword('https://me@example.com/hub')).toBe(false)
    expect(hasPassword('git@example.com:me/hub')).toBe(false)
  })
})
