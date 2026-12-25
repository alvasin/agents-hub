import { describe, expect, it } from 'vitest'
import { hidePassword, isSameRepository } from './repository'

describe('marketplace repository', () => {
  it.each([
    'https://github.com/Team/tools.git',
    'https://github.com/team/tools',
    'git@github.com:team/tools.git',
    'ssh://git@github.com/team/tools.git',
  ])('knows team/tools in the form %s', (address) => {
    expect(isSameRepository('team/tools', address)).toBe(true)
  })

  it('tells different repositories apart', () => {
    expect(isSameRepository('team/tools', 'team/other')).toBe(false)
    expect(isSameRepository('team/tools', 'https://gitlab.com/team/tools.git')).toBe(false)
  })

  it('hides a token before an address is shown', () => {
    expect(hidePassword('https://user:token@gitlab.com/a.git')).toBe('https://gitlab.com/a.git')
  })
})
