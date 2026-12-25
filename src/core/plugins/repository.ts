const GITHUB_SHORTHAND_PATTERN = /^[\w.-]+\/[\w.-]+$/
const GITHUB_URL_PATTERN = /^(?:https:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[/:]/i

// Agents write the same GitHub repository in different ways: "owner/repo", https or ssh.
export function isSameRepository(first: string, second: string): boolean {
  return getRepositoryKey(first) === getRepositoryKey(second)
}

function getRepositoryKey(address: string): string {
  const withoutSuffix = address.replace(/\/$/, '').replace(/\.git$/, '')
  if (GITHUB_SHORTHAND_PATTERN.test(withoutSuffix)) {
    return `github:${withoutSuffix.toLowerCase()}`
  }

  if (GITHUB_URL_PATTERN.test(withoutSuffix)) {
    return `github:${withoutSuffix.replace(GITHUB_URL_PATTERN, '').toLowerCase()}`
  }

  return withoutSuffix
}

// The address may come from the settings of an agent and hold a token.
export function hidePassword(address: string): string {
  return address.replace(/^(https?:\/\/)[^@/]+@/, '$1')
}
