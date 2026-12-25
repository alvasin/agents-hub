import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { renderSearch } from './search-output'
import { createTheme } from './theme'

const ESC = '\u001b['

describe('theme', () => {
  it('leaves text unchanged when color is off', () => {
    const theme = createTheme(false)

    expect(theme.error('error:')).toBe('error:')
  })

  it('paints text with the role color when color is on', () => {
    const theme = createTheme(true)

    expect(theme.error('error:')).toBe(`${ESC}31merror:${ESC}39m`)
    expect(theme.accent('hub')).toBe(`${ESC}36mhub${ESC}39m`)
  })

  it('keeps search columns aligned when color is on', () => {
    const outcome = {
      provider: 'skills.sh' as const,
      failed: [],
      hasNextPage: false,
      results: [
        { skillId: 'seo', repo: 'a/b', url: '', installs: 1500, isInstalled: false },
        { skillId: 'long-name', repo: 'a/b', url: '', isInstalled: true },
      ],
    }

    const plain = renderSearch(outcome, 'seo', 1, createTheme(false))
    const painted = renderSearch(outcome, 'seo', 1, createTheme(true))

    expect(painted.map((line) => stripVTControlCharacters(line))).toEqual(plain)
  })

  it('paints an agent in its brand color and leaves unknown agents plain', () => {
    const theme = createTheme(true)

    expect(theme.agent('claude-code', 'x')).toBe('\u001b[38;5;208mx\u001b[39m')
    expect(theme.agent('unknown', 'x')).toBe('x')
    expect(createTheme(false).agent('claude-code', 'x')).toBe('x')
  })
})
