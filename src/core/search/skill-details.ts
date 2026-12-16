import { parseSkillFrontmatter } from '../skills/skill-frontmatter'
import type { SearchResult } from './search-provider'

const REQUEST_TIMEOUT_MS = 4_000
const RAW_GITHUB_URL = 'https://raw.githubusercontent.com'

export async function fetchSkillDetails(
  result: SearchResult,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  baseUrl = RAW_GITHUB_URL,
): Promise<{ description?: string; url: string }> {
  for (const path of candidatePaths(result.skillId)) {
    if (signal.aborted) {
      break
    }

    const file = path ? `${path}/SKILL.md` : 'SKILL.md'
    const url = `${baseUrl.replace(/\/$/, '')}/${result.repo}/HEAD/${file}`
    const frontmatter = await fetchFrontmatter(url, signal, fetchImpl)
    if (frontmatter === undefined) {
      continue
    }

    const isRootOfOtherSkill = path === '' && frontmatter.name !== result.skillId
    if (isRootOfOtherSkill) {
      continue
    }

    const folder = path ? `/${path}` : ''
    return {
      description: frontmatter.description,
      url: `https://github.com/${result.repo}/tree/HEAD${folder}`,
    }
  }

  return { url: result.url }
}

function candidatePaths(skillId: string): string[] {
  return [`skills/${skillId}`, skillId, '']
}

async function fetchFrontmatter(url: string, signal: AbortSignal, fetchImpl: typeof fetch) {
  try {
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    const response = await fetchImpl(url, { signal: requestSignal })
    if (!response.ok) {
      return undefined
    }

    return parseSkillFrontmatter(await response.text())
  } catch {
    // A missing description must never cause a search to fail.
    return undefined
  }
}
