export type SearchProviderId = 'skills.sh' | 'github'

export interface SearchQuery {
  text: string
  // 1-based.
  page: number
  pageSize: number
}

export interface SearchResult {
  skillId: string
  // GitHub "owner/repo"; installation always goes through `add github:<repo>`.
  repo: string
  url: string
  installs?: number
  description?: string
}

export interface SearchPage {
  results: SearchResult[]
  hasNextPage: boolean
}

export interface SearchProvider {
  id: SearchProviderId
  search: (query: SearchQuery, signal: AbortSignal) => Promise<SearchPage>
}
