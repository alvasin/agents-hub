import { describe, expect, it } from 'vitest'
import { searchUnavailable } from './search-errors'
import type { SearchProvider, SearchProviderId, SearchResult } from './search-provider'
import { searchSkills } from './search-skills'

const query = { text: 'seo', page: 1, pageSize: 10 }

function answering(id: SearchProviderId, results: SearchResult[]): SearchProvider {
  return { id, search: async () => ({ results, hasNextPage: false }) }
}

function failing(id: SearchProviderId): SearchProvider {
  return {
    id,
    search: async () => {
      throw searchUnavailable(id, 'HTTP 503')
    },
  }
}

const seoAudit = { skillId: 'seo-audit', repo: 'Owner/Marketing', url: 'https://example.com' }
const aiSeo = { skillId: 'ai-seo', repo: 'owner/marketing', url: 'https://example.com' }

describe('searchSkills', () => {
  it('asks the first provider and marks skills the hub already takes', async () => {
    const outcome = await searchSkills({
      query,
      providers: [answering('skills.sh', [seoAudit, aiSeo]), failing('github')],
      fetchImpl: async () => new Response(null, { status: 404 }),
      installedSources: [{ github: 'owner/marketing', skills: ['seo-audit'] }],
    })

    expect(outcome.provider).toBe('skills.sh')
    expect(outcome.failed).toEqual([])
    expect(outcome.results.map((result) => [result.skillId, result.isInstalled])).toEqual([
      ['seo-audit', true],
      ['ai-seo', false],
    ])
  })

  it('counts every skill of a source without a filter, also one added by git URL', async () => {
    const outcome = await searchSkills({
      query,
      providers: [answering('skills.sh', [aiSeo])],
      fetchImpl: async () => new Response(null, { status: 404 }),
      installedSources: [{ git: 'https://github.com/owner/marketing.git' }],
    })

    expect(outcome.results[0]?.isInstalled).toBe(true)
  })

  it('falls back to the next provider and reports the one that failed', async () => {
    const outcome = await searchSkills({
      query,
      providers: [failing('skills.sh'), answering('github', [aiSeo])],
      fetchImpl: async () => new Response(null, { status: 404 }),
      installedSources: [],
    })

    expect(outcome.provider).toBe('github')
    expect(outcome.failed).toEqual([{ provider: 'skills.sh', reason: 'HTTP 503' }])
  })

  it('lets a bug in a provider surface instead of falling back', async () => {
    const broken: SearchProvider = {
      id: 'skills.sh',
      search: async () => {
        throw new TypeError('bug')
      },
    }

    await expect(
      searchSkills({
        query,
        providers: [broken, answering('github', [aiSeo])],
        fetchImpl: async () => new Response(null, { status: 404 }),
        installedSources: [],
      }),
    ).rejects.toThrow('bug')
  })

  it('throws the last error when every provider fails', async () => {
    await expect(
      searchSkills({
        query,
        providers: [failing('skills.sh'), failing('github')],
        fetchImpl: async () => new Response(null, { status: 404 }),
        installedSources: [],
      }),
    ).rejects.toMatchObject({ code: 'SEARCH_UNAVAILABLE', details: { provider: 'github' } })
  })
})
