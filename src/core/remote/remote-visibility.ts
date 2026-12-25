import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { ignoreMissing } from '../../platform/ignore-missing'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { findSecrets } from '../secrets/find-secrets'
import { remoteVisibilityUnknown } from './remote-errors'

// Local to this computer and outside git, like everything in .hub.
export const REMOTE_RECORD_FILE = join('.hub', 'remote.json')

const PROBE_TIMEOUT_MS = 15_000
const GIT_ADVERTISEMENT_TYPE = 'application/x-git-upload-pack-advertisement'

// These always answer over https, so silence means a network problem, not an ssh-only server.
const HTTPS_HOSTS = ['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org']

const recordSchema = z.strictObject({
  url: z.string(),
  visibility: z.enum(['public', 'private', 'unverified', 'local']),
  // The user agreed to send to a repository that others can or may see.
  isAccepted: z.boolean(),
})

export type RemoteRecord = z.infer<typeof recordSchema>

// unverified: the server has no git over https, so only the user knows who can see it.
export type Visibility = RemoteRecord['visibility']

export type RemoteAddress =
  | { kind: 'local' }
  | { kind: 'web'; webUrl: string }
  | { kind: 'ssh'; webUrl: string }
  | { kind: 'unsupported' }

type ProbeAnswer =
  | { kind: 'readable' }
  | { kind: 'sign-in-required' }
  // The server answered, or refused the connection itself: there is no git over https there.
  | { kind: 'no-git-over-https'; reason: string }
  | { kind: 'failed'; reason: string }

export type VisibilityProbe = (webUrl: string) => Promise<ProbeAnswer>

export function parseRemoteAddress(url: string): RemoteAddress {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase()
  switch (scheme) {
    case 'http':
    case 'https':
      // fetch refuses an address with a user name, and the anonymous check needs none.
      return { kind: 'web', webUrl: url.replace(/^(https?:\/\/)[^/@]*@/i, '$1') }
    case 'file':
      return { kind: 'local' }
    case 'ssh':
      return toSshAddress(URL.parse(url)?.hostname, URL.parse(url)?.pathname)
    case undefined:
      break
    default:
      return { kind: 'unsupported' }
  }

  // git reads "host:path" as ssh unless a slash comes before the colon.
  const [, host, path] = /^([^/\\:]+):(.*)$/s.exec(url) ?? []
  const isLocalPath = isAbsolute(url) || host === undefined || path === undefined
  if (isLocalPath) {
    return { kind: 'local' }
  }

  const isRemoteHelper = path.startsWith(':')
  if (isRemoteHelper) {
    return { kind: 'unsupported' }
  }

  return toSshAddress(host.slice(host.lastIndexOf('@') + 1), path)
}

export function getRepositoryName(url: string): string {
  const path = url.replace(/[\\/]+$/, '').replace(/\.git$/, '')

  return path.slice(Math.max(...['/', '\\', ':'].map((mark) => path.lastIndexOf(mark))) + 1)
}

export function hasPassword(url: string): boolean {
  const password = URL.parse(url)?.password ?? ''

  return password !== '' || findSecrets(url).length > 0
}

// Throws when the answer is unclear: a repository that may be public right now gets nothing.
export async function checkVisibility(
  url: string,
  record: RemoteRecord | undefined,
  probe: VisibilityProbe = probeAnonymousRead,
): Promise<Visibility> {
  const address = parseRemoteAddress(url)
  if (address.kind === 'local') {
    return 'local'
  }
  if (address.kind === 'unsupported') {
    throw remoteVisibilityUnknown(url, 'only https and ssh addresses can be checked')
  }

  const answer = await probe(address.webUrl)
  switch (answer.kind) {
    case 'readable':
      return 'public'
    case 'sign-in-required':
      return 'private'
    case 'failed':
      throw remoteVisibilityUnknown(url, answer.reason)
    case 'no-git-over-https':
      break
  }

  const hasAnsweredBefore = record?.visibility === 'public' || record?.visibility === 'private'
  const isKnownToAnswer =
    hasAnsweredBefore || HTTPS_HOSTS.includes(new URL(address.webUrl).hostname)
  if (address.kind === 'ssh' && !isKnownToAnswer) {
    return 'unverified'
  }

  throw remoteVisibilityUnknown(url, answer.reason)
}

// Asks for the list of branches the way git does, but without any saved sign-in. Not done with
// git: its settings, .netrc and url.insteadOf could sign in silently and make a private
// repository look public, and its messages do not tell a refusal from a network error reliably.
export async function probeAnonymousRead(webUrl: string): Promise<ProbeAnswer> {
  const target = `${webUrl.replace(/\/+$/, '')}/info/refs?service=git-upload-pack`

  let response: Response
  try {
    response = await fetch(target, {
      // Some servers answer git clients only.
      headers: { 'User-Agent': 'git/2.0 (agents-hub)' },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    await response.body?.cancel()
  } catch (error) {
    return describeProbeError(error)
  }

  const isGitAnswer = response.headers.get('content-type') === GIT_ADVERTISEMENT_TYPE
  if (response.status === 200 && isGitAnswer) {
    return { kind: 'readable' }
  }
  // git signs in only after this status, so a private repository has to answer with it.
  if (response.status === 401) {
    return { kind: 'sign-in-required' }
  }

  const reason = `the server answered with HTTP ${response.status} instead of git data`
  if (response.status === 404 || response.status === 410) {
    return { kind: 'no-git-over-https', reason }
  }

  return { kind: 'failed', reason }
}

// The record of another address says nothing about this one.
export async function readRemoteRecord(
  hubDir: string,
  url: string,
): Promise<RemoteRecord | undefined> {
  const text = await readFile(join(hubDir, REMOTE_RECORD_FILE), 'utf8').catch(ignoreMissing)
  if (text === undefined) {
    return undefined
  }

  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    // Without a readable record the user is asked again.
    return undefined
  }

  const { data: record } = recordSchema.safeParse(data)
  if (record?.url !== url) {
    return undefined
  }

  return record
}

export async function writeRemoteRecord(hubDir: string, record: RemoteRecord): Promise<void> {
  await writeFileAtomic(join(hubDir, REMOTE_RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`)
}

function toSshAddress(host: string | undefined, path: string | undefined): RemoteAddress {
  const webUrl = URL.parse(`https://${host}/${(path ?? '').replace(/^\/+/, '')}`)
  if (!host || webUrl === null) {
    return { kind: 'unsupported' }
  }

  return { kind: 'ssh', webUrl: webUrl.href }
}

function describeProbeError(error: unknown): ProbeAnswer {
  const cause = error instanceof Error ? error.cause : undefined
  // One host may have several addresses; all of them have to refuse.
  const causes: unknown[] = cause instanceof AggregateError ? cause.errors : [cause]
  const codes = causes.map((item) => (item as NodeJS.ErrnoException | undefined)?.code)
  const reason = `no connection to the server (${codes[0] ?? 'timeout'})`

  if (codes.every((code) => code === 'ECONNREFUSED')) {
    return { kind: 'no-git-over-https', reason }
  }

  return { kind: 'failed', reason }
}
