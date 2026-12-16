import { describe, expect, it } from 'vitest'
import { fetchSkillDetails } from './skill-details'

const skill = { repo: 'owner/repo', skillId: 'review', url: 'https://example.com' }

describe('fetchSkillDetails', () => {
  it('finds a description in the second location', async () => {
    const urls: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      urls.push(String(input))
      if (urls.length === 1) {
        return new Response('', { status: 404 })
      }

      return new Response('---\nname: review\ndescription: Useful review\n---\n')
    }
    expect(await fetchSkillDetails(skill, new AbortController().signal, fetchImpl)).toEqual({
      description: 'Useful review',
      url: 'https://github.com/owner/repo/tree/HEAD/review',
    })
    expect(urls).toHaveLength(2)
  })

  it('accepts a matching root skill', async () => {
    const fetchImpl: typeof fetch = async (input) =>
      String(input).endsWith('/HEAD/SKILL.md')
        ? new Response('---\nname: review\ndescription: Root skill\n---\n')
        : new Response('', { status: 404 })
    expect(await fetchSkillDetails(skill, new AbortController().signal, fetchImpl)).toEqual({
      description: 'Root skill',
      url: 'https://github.com/owner/repo/tree/HEAD',
    })
  })

  it('rejects an unrelated root skill and handles failures', async () => {
    const fetchImpl: typeof fetch = async (input) =>
      String(input).endsWith('/HEAD/SKILL.md')
        ? new Response('---\nname: other\ndescription: Wrong\n---\n')
        : new Response('', { status: 404 })
    expect(await fetchSkillDetails(skill, new AbortController().signal, fetchImpl)).toEqual({
      url: skill.url,
    })
    expect(
      await fetchSkillDetails(skill, new AbortController().signal, async () => {
        throw new Error('offline')
      }),
    ).toEqual({ url: skill.url })
  })
})
