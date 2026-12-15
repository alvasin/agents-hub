import { z } from 'zod'
import { searchUnavailable } from './search-errors'
import type { SearchPage, SearchProvider, SearchQuery } from './search-provider'

export const SKILLS_SH_URL = 'https://skills.sh'

// The catalog also lists skills hosted outside GitHub; `add github:` cannot install those.
const GITHUB_REPO = /^[\w.-]+\/[\w.-]+$/

const responseSchema = z.object({
  skills: z.array(
    z.object({
      source: z.string(),
      skillId: z.string().min(1),
      installs: z.number().optional(),
    }),
  ),
})

// The API has no offset, so a page is the tail of a longer list; one extra item tells
// whether a next page exists.
export function createSkillsShProvider(baseUrl = SKILLS_SH_URL): SearchProvider {
  return {
    id: 'skills.sh',
    search: async (query, signal) => {
      const skip = (query.page - 1) * query.pageSize
      const url = new URL('/api/search', baseUrl)
      url.searchParams.set('q', query.text)
      url.searchParams.set('limit', String(skip + query.pageSize + 1))

      const data = await fetchJson(url, signal)
      const parsed = responseSchema.safeParse(data)
      if (!parsed.success) {
        throw searchUnavailable('skills.sh', 'unexpected response format')
      }

      return toPage(parsed.data.skills, skip, query)
    },
  }
}

async function fetchJson(url: URL, signal: AbortSignal): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url, { signal, headers: { 'User-Agent': 'agents-hub' } })
  } catch (error) {
    throw searchUnavailable('skills.sh', error instanceof Error ? error.message : String(error))
  }

  if (!response.ok) {
    throw searchUnavailable('skills.sh', `HTTP ${response.status}`)
  }

  return response.json().catch(() => {
    throw searchUnavailable('skills.sh', 'response is not JSON')
  })
}

function toPage(
  skills: z.infer<typeof responseSchema>['skills'],
  skip: number,
  query: SearchQuery,
): SearchPage {
  const installable = skills.filter((skill) => GITHUB_REPO.test(skill.source))
  const results = installable.slice(skip, skip + query.pageSize).map((skill) => ({
    skillId: skill.skillId,
    repo: skill.source,
    url: `${SKILLS_SH_URL}/${skill.source}/${skill.skillId}`,
    installs: skill.installs,
  }))

  return { results, hasNextPage: installable.length > skip + query.pageSize }
}
