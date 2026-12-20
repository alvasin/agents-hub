import { describe, expect, it } from 'vitest'
import { buildSkillMenuOptions } from './skill-menu-options'
import { createTheme } from './theme'

const theme = createTheme(false)

function agentSkill(name: string, targetId: string, agent: string) {
  return { name, dir: `/home/${targetId}/${name}`, targetId, agent }
}

describe('skill menu options', () => {
  it('puts built-in skills first and groups the rest under headings', () => {
    const options = buildSkillMenuOptions({
      skills: [
        { name: 'seo', dir: '/hub/seo', origin: { kind: 'local' } },
        { name: 'agents-hub', dir: '/hub/agents-hub', origin: { kind: 'builtin' } },
      ],
      selector: '*',
      agentSkills: [
        agentSkill('docs', 'claude-code', 'claude-code'),
        agentSkill('docx', 'claude-code', 'claude-code'),
        agentSkill('imagegen', 'codex', 'codex'),
      ],
      theme,
    })

    expect(options.map((option) => [option.label, option.isDisabled === true])).toEqual([
      ['Integrated skills', true],
      ['agents-hub', false],
      ['Hub skills', true],
      ['seo', false],
      ['claude-code skills', true],
      ['docs', false],
      ['docx', false],
      ['codex skills', true],
      ['imagegen', false],
    ])
  })

  it('paints built-in skills with the accent color', () => {
    const options = buildSkillMenuOptions({
      skills: [{ name: 'agents-hub', dir: '/hub/agents-hub', origin: { kind: 'builtin' } }],
      selector: '*',
      agentSkills: [],
      theme: createTheme(true),
    })

    expect(options[1]?.label).toBe('\u001b[36magents-hub\u001b[39m')
  })

  it('skips the headings of empty groups', () => {
    const options = buildSkillMenuOptions({
      skills: [{ name: 'seo', dir: '/hub/seo', origin: { kind: 'local' } }],
      selector: [],
      agentSkills: [],
      theme,
    })

    expect(options.map((option) => option.label)).toEqual(['Hub skills', 'seo  (disabled)'])
  })
})
