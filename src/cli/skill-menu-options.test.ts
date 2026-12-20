import { describe, expect, it } from 'vitest'
import { buildSkillMenuOptions } from './skill-menu-options'
import { createTheme } from './theme'

const theme = createTheme(false)

describe('skill menu options', () => {
  it('puts built-in skills first, then the hub skills, each under a heading', () => {
    const options = buildSkillMenuOptions({
      skills: [
        { name: 'seo', dir: '/hub/seo', origin: { kind: 'local' } },
        { name: 'agents-hub', dir: '/hub/agents-hub', origin: { kind: 'builtin' } },
      ],
      selector: '*',
      theme,
    })

    expect(options.map((option) => [option.label, option.isDisabled === true])).toEqual([
      ['Integrated skills', true],
      ['agents-hub', false],
      ['Hub skills', true],
      ['seo', false],
    ])
  })

  it('paints built-in skills with the accent color', () => {
    const options = buildSkillMenuOptions({
      skills: [{ name: 'agents-hub', dir: '/hub/agents-hub', origin: { kind: 'builtin' } }],
      selector: '*',
      theme: createTheme(true),
    })

    expect(options[1]?.label).toBe('\u001b[36magents-hub\u001b[39m')
  })

  it('skips the headings of empty groups', () => {
    const options = buildSkillMenuOptions({
      skills: [{ name: 'seo', dir: '/hub/seo', origin: { kind: 'local' } }],
      selector: [],
      theme,
    })

    expect(options.map((option) => option.label)).toEqual(['Hub skills', 'seo  (disabled)'])
  })
})
