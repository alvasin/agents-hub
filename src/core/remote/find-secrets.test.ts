import { describe, expect, it } from 'vitest'
import { findSecrets, hideSecrets, isSecretFile } from './find-secrets'

// Put together at run time, so that no scanner takes this file for a leak.
const BODY = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dF3gH5'
const SECRETS = {
  'private-key': ['-----BEGIN', 'OPENSSH PRIVATE KEY-----'].join(' '),
  'github-token': `ghp${'_'}${BODY}`,
  'gitlab-token': `glpat${'-'}${BODY.slice(0, 20)}`,
  'anthropic-key': `sk-ant${'-'}api03-${BODY}`,
  'openai-key': `sk-proj${'-'}${BODY}`,
  'aws-key': `AKIA${'Q3EGRFSNTB7LWXYZ'}`,
  'slack-token': `xoxb${'-'}1234567890-${BODY}`,
  'google-key': `AIza${BODY.slice(0, 35)}`,
  'npm-token': `npm${'_'}${BODY}`,
  'url-password': `https://me:${BODY}${'@'}example.com/repo.git`,
}

describe('findSecrets', () => {
  it.each(Object.entries(SECRETS))(
    'finds %s and tells the line without the value',
    (kind, value) => {
      const matches = findSecrets(`first line\nkey = "${value}"\n`)

      expect(matches).toEqual([{ kind, line: 2 }])
    },
  )

  it.each([
    'use the prefix ghp_ or sk-ant- for tokens',
    `ghp_${'x'.repeat(36)}`,
    `AKIA${'IOSFODNN7EXAMPLE'}`,
    'postgres://user:password@localhost/db',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the text holds a shell variable
    'https://me:${TOKEN}@example.com',
    'git@github.com:me/hub.git and http://localhost:3000/a@b',
  ])('leaves documentation alone: %s', (text) => {
    expect(findSecrets(text)).toEqual([])
  })

  it('stays fast on a long line without spaces', () => {
    const startedAt = performance.now()

    findSecrets('a1.'.repeat(1_000_000) + '://a:'.repeat(200_000))

    expect(performance.now() - startedAt).toBeLessThan(3_000)
  })
})

describe('hideSecrets', () => {
  it.each(Object.entries(SECRETS))('removes %s from a message', (_kind, value) => {
    const text = hideSecrets(`cannot open ${value}\n${BODY}`)

    expect(text).toContain('cannot open')
    expect(text).toContain('[hidden]')
    expect(text.split('\n')[0]).not.toContain(BODY.slice(0, 16))
  })
})

describe('isSecretFile', () => {
  it.each(['.env', 'skills/a/.env.local', 'skills/a/server.KEY', 'id_ed25519', 'x/auth.json'])(
    'takes %s for a file with secrets',
    (path) => {
      expect(isSecretFile(path)).toBe(true)
    },
  )

  it.each(['.env.example', 'skills/a/.env.sample', 'skills/env/SKILL.md', 'keys.md'])(
    'lets %s through',
    (path) => {
      expect(isSecretFile(path)).toBe(false)
    },
  )
})
