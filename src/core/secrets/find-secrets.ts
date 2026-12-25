export type SecretKind =
  | 'secret-file'
  | 'private-key'
  | 'github-token'
  | 'gitlab-token'
  | 'anthropic-key'
  | 'openai-key'
  | 'aws-key'
  | 'slack-token'
  | 'google-key'
  | 'npm-token'
  | 'url-password'
  // Too large to read, or its real content is kept outside git (Git LFS).
  | 'unchecked-file'

// Never carries the value itself, so it is safe to print and to log.
export interface SecretMatch {
  kind: SecretKind
  line: number
}

const HIDDEN_TEXT = '[hidden]'

// Only prefixes that belong to one service. "Looks random" is a guess, and in a public
// repository a wrong guess could not be bypassed.
const TOKEN_PATTERNS = [
  ['private-key', /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----/g],
  ['github-token', /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{36,})/g],
  ['gitlab-token', /(?<![A-Za-z0-9])glpat-[\w-]{20,}/g],
  ['anthropic-key', /(?<![A-Za-z0-9])sk-ant-[\w-]{20,}/g],
  ['openai-key', /(?<![A-Za-z0-9])sk-(?:proj|svcacct|admin)-[\w-]{20,}/g],
  ['aws-key', /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])/g],
  ['slack-token', /(?<![A-Za-z0-9])xox[a-z]-[\w-]{10,}/g],
  ['google-key', /(?<![A-Za-z0-9])AIza[\w-]{35}/g],
  ['npm-token', /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}/g],
] satisfies [SecretKind, RegExp][]

// "user:password@", or an old GitHub token of 40 hex digits in place of the user name.
// Lengths are limited so that a long line without spaces stays fast.
const URL_PASSWORD_PATTERN =
  /(?<=:\/\/)(?:[^\s/:@"'`<>]{0,200}:([^\s/@"'`<>]{1,500})|([0-9a-f]{40}))(?=@)/g

const PLACEHOLDER_WORDS = ['password', 'passwd', 'pass', 'pwd', 'secret', 'token', 'changeme']

const SECRET_FILE_NAMES = ['.env', 'id_rsa', 'id_ed25519', 'auth.json', '.credentials.json']
const SECRET_FILE_ENDINGS = ['.pem', '.key', '.p12', '.pfx']
const SAMPLE_ENV_ENDINGS = ['.example', '.sample', '.template']

export function isSecretFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (name.startsWith('.env.')) {
    return !SAMPLE_ENV_ENDINGS.some((ending) => name.endsWith(ending))
  }

  return SECRET_FILE_NAMES.includes(name) || SECRET_FILE_ENDINGS.some((end) => name.endsWith(end))
}

export function findSecrets(text: string): SecretMatch[] {
  const matches: SecretMatch[] = []

  for (const [kind, pattern] of TOKEN_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      if (!isExampleToken(match[0])) {
        matches.push({ kind, line: getLine(text, match.index) })
      }
    }
  }

  for (const match of text.matchAll(URL_PASSWORD_PATTERN)) {
    if (!isPlaceholder(match[1] ?? match[2] ?? '')) {
      matches.push({ kind: 'url-password', line: getLine(text, match.index) })
    }
  }

  return matches
}

// For text written by git or a hook, which may quote what it complains about.
export function hideSecrets(text: string): string {
  let result = text.replaceAll(URL_PASSWORD_PATTERN, HIDDEN_TEXT)

  for (const [kind, pattern] of TOKEN_PATTERNS) {
    if (kind !== 'private-key') {
      result = result.replaceAll(pattern, HIDDEN_TEXT)
    }
  }

  // The key itself follows its header, so everything after the header goes.
  const keyStart = result.search(/-----BEGIN [A-Z0-9 ]{0,60}PRIVATE KEY/)
  if (keyStart !== -1) {
    return `${result.slice(0, keyStart)}${HIDDEN_TEXT}`
  }

  return result
}

// Documentation examples: AWS uses keys that end with EXAMPLE, others write ghp_xxxx.
function isExampleToken(token: string): boolean {
  return token.endsWith('EXAMPLE') || /(.)\1{15,}$/.test(token)
}

function isPlaceholder(password: string): boolean {
  const isTemplate = /^[$%{[*]/.test(password)
  const isRepeatedCharacter = /^(.)\1*$/.test(password)

  return isTemplate || isRepeatedCharacter || PLACEHOLDER_WORDS.includes(password.toLowerCase())
}

function getLine(text: string, index: number): number {
  let line = 1
  for (let at = text.indexOf('\n'); at !== -1 && at < index; at = text.indexOf('\n', at + 1)) {
    line += 1
  }

  return line
}
