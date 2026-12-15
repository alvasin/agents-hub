import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createSkillsShProvider } from './skills-sh-provider'

let server: Server | undefined
let requests: URL[]

// A local stand-in for skills.sh that answers every request with the given status and body.
async function startCatalog(status: number, body: string): Promise<string> {
  requests = []
  server = createServer((request, response) => {
    requests.push(new URL(request.url ?? '/', 'http://localhost'))
    response.writeHead(status, { 'Content-Type': 'application/json' })
    response.end(body)
  })
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))

  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

function catalog(count: number): string {
  const skills = Array.from({ length: count }, (_, index) => ({
    id: `owner/repo/skill-${index + 1}`,
    source: 'owner/repo',
    skillId: `skill-${index + 1}`,
    name: `skill-${index + 1}`,
    installs: 100 - index,
  }))

  return JSON.stringify({ query: 'seo', skills, count })
}

const signal = new AbortController().signal

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve))
  server = undefined
})

describe('skills.sh provider', () => {
  it('returns the first page and asks for one more item to know about the next', async () => {
    const provider = createSkillsShProvider(await startCatalog(200, catalog(3)))

    const page = await provider.search({ text: 'seo', page: 1, pageSize: 2 }, signal)

    expect(requests[0]?.searchParams.get('q')).toBe('seo')
    expect(requests[0]?.searchParams.get('limit')).toBe('3')
    expect(page.hasNextPage).toBe(true)
    expect(page.results).toEqual([
      {
        skillId: 'skill-1',
        repo: 'owner/repo',
        url: 'https://skills.sh/owner/repo/skill-1',
        installs: 100,
      },
      {
        skillId: 'skill-2',
        repo: 'owner/repo',
        url: 'https://skills.sh/owner/repo/skill-2',
        installs: 99,
      },
    ])
  })

  it('serves a later page from the tail of a longer list', async () => {
    const provider = createSkillsShProvider(await startCatalog(200, catalog(3)))

    const page = await provider.search({ text: 'seo', page: 2, pageSize: 2 }, signal)

    expect(requests[0]?.searchParams.get('limit')).toBe('5')
    expect(page.results.map((result) => result.skillId)).toEqual(['skill-3'])
    expect(page.hasNextPage).toBe(false)
  })

  it('skips skills hosted outside GitHub', async () => {
    const skills = [
      { source: 'seo-audit-pro.surge.sh', skillId: 'seo-audit' },
      { source: 'owner/repo', skillId: 'seo' },
    ]
    const provider = createSkillsShProvider(await startCatalog(200, JSON.stringify({ skills })))

    const page = await provider.search({ text: 'seo', page: 1, pageSize: 10 }, signal)

    expect(page.results.map((result) => result.repo)).toEqual(['owner/repo'])
  })

  it('fails with SEARCH_UNAVAILABLE on an HTTP error', async () => {
    const provider = createSkillsShProvider(await startCatalog(503, '{}'))

    await expect(
      provider.search({ text: 'seo', page: 1, pageSize: 10 }, signal),
    ).rejects.toMatchObject({
      code: 'SEARCH_UNAVAILABLE',
      details: { provider: 'skills.sh', reason: 'HTTP 503' },
    })
  })

  it('fails with SEARCH_UNAVAILABLE when the response format changes', async () => {
    const provider = createSkillsShProvider(await startCatalog(200, '{"results":[]}'))

    await expect(
      provider.search({ text: 'seo', page: 1, pageSize: 10 }, signal),
    ).rejects.toMatchObject({
      code: 'SEARCH_UNAVAILABLE',
      details: { reason: 'unexpected response format' },
    })
  })
})
