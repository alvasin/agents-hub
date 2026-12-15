import { z } from 'zod'
import { runProcess } from '../../platform/run-process'
import { searchUnavailable } from './search-errors'
import type { SearchProvider, SearchQuery, SearchResult } from './search-provider'

// GitHub code search exposes at most 1000 results.
const GITHUB_RESULT_LIMIT = 1000

const responseSchema = z.object({
  total_count: z.number().int().nonnegative(),
  items: z.array(
    z.object({
      path: z.string(),
      html_url: z.string().url(),
      repository: z.object({ full_name: z.string().regex(/^[^/]+\/[^/]+$/) }),
    }),
  ),
})

type GithubResponse = z.infer<typeof responseSchema>

export async function getGithubToken(
  env: NodeJS.ProcessEnv,
  runner: typeof runProcess = runProcess,
): Promise<string | undefined> {
  if (env.GITHUB_TOKEN) {
    return env.GITHUB_TOKEN
  }

  try {
    const token = (await runner('gh', ['auth', 'token'])).trim()
    return token || undefined
  } catch {
    return undefined
  }
}

async function fetchSearch(
  query: SearchQuery,
  signal: AbortSignal,
  token: string,
  baseUrl: string,
): Promise<GithubResponse> {
  const url = new URL(`${baseUrl}/search/code`)
  url.searchParams.set('q', `${query.text} filename:SKILL.md`)
  url.searchParams.set('per_page', String(query.pageSize))
  url.searchParams.set('page', String(query.page))

  let response: Response
  try {
    response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'agents-hub',
      },
      signal,
    })
  } catch {
    throw searchUnavailable('github', 'network request failed')
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      const reason =
        response.headers.get('x-ratelimit-remaining') === '0'
          ? 'GitHub rate limit hit'
          : 'GitHub token is missing or invalid'
      throw searchUnavailable('github', reason)
    }

    throw searchUnavailable('github', `HTTP ${response.status}`)
  }

  try {
    return responseSchema.parse(await response.json())
  } catch {
    throw searchUnavailable('github', 'invalid response')
  }
}

function toResults(items: GithubResponse['items']): SearchResult[] {
  const results: SearchResult[] = []
  const seen = new Set<string>()
  for (const item of items) {
    // A SKILL.md at the repository root is not found by skill discovery, so it cannot be added.
    const parts = item.path.split('/')
    const isSkillFile = parts.at(-1) === 'SKILL.md'
    const skillId = parts.at(-2)
    if (!isSkillFile || skillId === undefined) {
      continue
    }

    const repo = item.repository.full_name

    const key = `${repo}/${skillId}`
    if (seen.has(key)) {
      continue
    }

    seen.add(key)
    results.push({ repo, skillId, url: item.html_url })
  }

  return results
}

export function createGithubProvider(options: {
  token: string | undefined
  baseUrl?: string
}): SearchProvider {
  return {
    id: 'github',
    async search(query, signal) {
      if (!options.token) {
        throw searchUnavailable(
          'github',
          'no GitHub token: set GITHUB_TOKEN or run "gh auth login"',
        )
      }

      const body = await fetchSearch(
        query,
        signal,
        options.token,
        options.baseUrl ?? 'https://api.github.com',
      )
      return {
        results: toResults(body.items),
        hasNextPage: query.page * query.pageSize < Math.min(body.total_count, GITHUB_RESULT_LIMIT),
      }
    },
  }
}
