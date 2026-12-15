import { createGithubProvider, getGithubToken } from './github-provider'
import type { SearchProvider, SearchProviderId } from './search-provider'
import { createSkillsShProvider } from './skills-sh-provider'

// The URL variables let tests and mirrors replace the public services.
// By default the catalog is asked first and GitHub is the fallback; a named provider is asked alone.
export function createSearchProviders(
  chosen: SearchProviderId | undefined,
  env: Record<string, string | undefined>,
): SearchProvider[] {
  const skillsSh = createSkillsShProvider(env.AGENTS_HUB_SKILLS_SH_URL)
  const github = createLazyGithubProvider(env, env.AGENTS_HUB_GITHUB_API_URL)

  if (chosen === 'skills.sh') {
    return [skillsSh]
  }
  if (chosen === 'github') {
    return [github]
  }

  return [skillsSh, github]
}

// The token may come from "gh auth token", so it is looked up only when GitHub is really asked.
function createLazyGithubProvider(
  env: Record<string, string | undefined>,
  baseUrl: string | undefined,
): SearchProvider {
  return {
    id: 'github',
    search: async (query, signal) => {
      const token = await getGithubToken(env)
      return createGithubProvider({ token, baseUrl }).search(query, signal)
    },
  }
}
