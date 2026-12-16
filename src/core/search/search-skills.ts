import { HubError } from '../../platform/errors'
import type { RemoteSource } from '../config/config-schema'
import { describeSource } from '../sources/restore-sources'
import type { SearchProvider, SearchProviderId, SearchQuery, SearchResult } from './search-provider'
import { fetchSkillDetails } from './skill-details'

const SEARCH_TIMEOUT_MS = 15_000

export interface SearchOptions {
  query: SearchQuery
  // The first provider is asked first; the next one only when it fails.
  providers: SearchProvider[]
  installedSources: RemoteSource[]
  fetchImpl?: typeof fetch
  rawGithubUrl?: string
}

export interface FoundSkill extends SearchResult {
  isInstalled: boolean
}

export interface SearchOutcome {
  provider: SearchProviderId
  // Providers that failed before this one answered, with the reason.
  failed: { provider: SearchProviderId; reason: string }[]
  results: FoundSkill[]
  hasNextPage: boolean
}

export async function searchSkills(options: SearchOptions): Promise<SearchOutcome> {
  const failed: SearchOutcome['failed'] = []
  let lastError: HubError | undefined

  for (const provider of options.providers) {
    try {
      const page = await provider.search(options.query, AbortSignal.timeout(SEARCH_TIMEOUT_MS))
      const signal = AbortSignal.timeout(SEARCH_TIMEOUT_MS)
      const results = await Promise.all(
        page.results.map(async (result) => ({
          ...result,
          ...(await fetchSkillDetails(result, signal, options.fetchImpl, options.rawGithubUrl)),
          isInstalled: isInstalled(result, options.installedSources),
        })),
      )

      return { provider: provider.id, failed, results, hasNextPage: page.hasNextPage }
    } catch (error) {
      // Only an unavailable provider is a reason to ask the next one; a bug must surface.
      if (!(error instanceof HubError)) {
        throw error
      }
      const reason = error.details.reason
      failed.push({
        provider: provider.id,
        reason: typeof reason === 'string' ? reason : error.message,
      })
      lastError = error
    }
  }

  if (lastError === undefined) {
    throw new Error('searchSkills needs at least one provider')
  }
  throw lastError
}

function isInstalled(result: SearchResult, sources: RemoteSource[]): boolean {
  const repo = result.repo.toLowerCase()

  return sources.some((source) => {
    const id = describeSource(source).id.toLowerCase()
    const isSameRepo = id === repo || id === `github.com/${repo}`
    const takesSkill = source.skills === undefined || source.skills.includes(result.skillId)

    return isSameRepo && takesSkill
  })
}
