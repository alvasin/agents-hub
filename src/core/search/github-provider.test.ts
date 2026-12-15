import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createGithubProvider, getGithubToken } from './github-provider'

let server: Server | undefined

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) =>
      server?.close((error) => (error ? reject(error) : resolve())),
    )
    server = undefined
  }
})

async function serve(handler: RequestListener): Promise<string> {
  server = createServer(handler)
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const query = { text: 'code review', page: 2, pageSize: 2 }
const signal = new AbortController().signal

function item(path: string, repo = 'owner/project') {
  return {
    path,
    html_url: `https://github.com/${repo}/blob/main/${path}`,
    repository: { full_name: repo },
  }
}

describe('GitHub search', () => {
  it('sends the query and credentials, maps skills, removes duplicates and root skills', async () => {
    let requestUrl = ''
    let headers: Record<string, string | string[] | undefined> = {}
    const baseUrl = await serve((request, response) => {
      requestUrl = request.url ?? ''
      headers = request.headers
      response.end(
        JSON.stringify({
          total_count: 5,
          items: [item('skills/review/SKILL.md'), item('other/review/SKILL.md'), item('SKILL.md')],
        }),
      )
    })

    const page = await createGithubProvider({ token: 'secret', baseUrl }).search(query, signal)

    const url = new URL(requestUrl, baseUrl)
    expect(url.pathname).toBe('/search/code')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'code review filename:SKILL.md',
      per_page: '2',
      page: '2',
    })
    expect(headers).toMatchObject({
      accept: 'application/vnd.github+json',
      authorization: 'Bearer secret',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'agents-hub',
    })
    expect(page).toEqual({
      results: [
        {
          repo: 'owner/project',
          skillId: 'review',
          url: 'https://github.com/owner/project/blob/main/skills/review/SKILL.md',
        },
      ],
      hasNextPage: true,
    })
  })

  it('skips filenames that do not exactly match SKILL.md', async () => {
    const baseUrl = await serve((_request, response) => {
      response.end(
        JSON.stringify({
          total_count: 3,
          items: [item('docs/skill.md'), item('README-SKILL.md'), item('skills/review/SKILL.md')],
        }),
      )
    })

    const page = await createGithubProvider({ token: 'token', baseUrl }).search(query, signal)

    expect(page.results).toEqual([
      {
        repo: 'owner/project',
        skillId: 'review',
        url: 'https://github.com/owner/project/blob/main/skills/review/SKILL.md',
      },
    ])
  })

  it('stops pagination at the total and GitHub limit', async () => {
    const baseUrl = await serve((_request, response) =>
      response.end(JSON.stringify({ total_count: 1200, items: [] })),
    )
    const provider = createGithubProvider({ token: 'token', baseUrl })
    expect(
      (await provider.search({ text: 'x', page: 10, pageSize: 100 }, signal)).hasNextPage,
    ).toBe(false)
    expect((await provider.search({ text: 'x', page: 9, pageSize: 100 }, signal)).hasNextPage).toBe(
      true,
    )
  })

  it('explains missing credentials without making a request', async () => {
    await expect(
      createGithubProvider({ token: undefined }).search(query, signal),
    ).rejects.toMatchObject({
      code: 'SEARCH_UNAVAILABLE',
      details: { reason: 'no GitHub token: set GITHUB_TOKEN or run "gh auth login"' },
    })
  })

  it.each([
    [401, undefined, 'GitHub token is missing or invalid'],
    [403, '0', 'GitHub rate limit hit'],
    [500, undefined, 'HTTP 500'],
  ])('reports HTTP %s failures', async (status, remaining, reason) => {
    const baseUrl = await serve((_request, response) => {
      response.statusCode = status
      if (remaining) response.setHeader('x-ratelimit-remaining', remaining)
      response.end()
    })
    await expect(
      createGithubProvider({ token: 'token', baseUrl }).search(query, signal),
    ).rejects.toMatchObject({ code: 'SEARCH_UNAVAILABLE', details: { reason } })
  })

  it.each(['not json', JSON.stringify({ total_count: 1, items: [{ path: 'bad' }] })])(
    'rejects malformed responses',
    async (body) => {
      const baseUrl = await serve((_request, response) => response.end(body))
      await expect(
        createGithubProvider({ token: 'token', baseUrl }).search(query, signal),
      ).rejects.toMatchObject({
        code: 'SEARCH_UNAVAILABLE',
        details: { reason: 'invalid response' },
      })
    },
  )

  it('reports an aborted request as unavailable', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      createGithubProvider({ token: 'token' }).search(query, controller.signal),
    ).rejects.toMatchObject({
      code: 'SEARCH_UNAVAILABLE',
      details: { reason: 'network request failed' },
    })
  })
})

describe('GitHub token', () => {
  it('uses the environment token without invoking gh', async () => {
    const runner = () => {
      throw new Error('unexpected invocation')
    }
    expect(await getGithubToken({ GITHUB_TOKEN: 'env-token' }, runner)).toBe('env-token')
  })

  it('returns undefined when gh is missing', async () => {
    const runner = async () => {
      throw new Error('not found')
    }
    expect(await getGithubToken({}, runner)).toBeUndefined()
  })
})
