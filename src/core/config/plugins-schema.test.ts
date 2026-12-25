import { describe, expect, it } from 'vitest'
import { pluginsSchema } from './plugins-schema'

describe('plugins in the config', () => {
  it('reads GitHub and git marketplaces', () => {
    const plugins = pluginsSchema.parse({
      marketplaces: {
        official: { github: 'anthropics/claude-plugins-official' },
        team: { git: 'https://gitlab.com/team/sub/plugins.git' },
        ssh: { git: 'git@gitlab.com:team/plugins.git' },
        port: { git: 'ssh://git@git.team.dev:2222/plugins.git' },
      },
      install: ['figma@official'],
    })

    expect(plugins).toEqual({
      marketplaces: {
        official: 'anthropics/claude-plugins-official',
        team: 'https://gitlab.com/team/sub/plugins.git',
        ssh: 'git@gitlab.com:team/plugins.git',
        port: 'ssh://git@git.team.dev:2222/plugins.git',
      },
      install: ['figma@official'],
    })
  })

  it.each(['--yes', '-x@tools', 'figma', 'figma@--scope', 'figma@tools extra', 'a@b@c'])(
    'refuses the plugin "%s"',
    (id) => {
      expect(pluginsSchema.safeParse({ install: [id] }).success).toBe(false)
    },
  )

  it.each([
    ['an option instead of a repository', { github: '--ref/x' }],
    ['a relative path', { github: 'team/..' }],
    ['a local folder', { git: './plugins.git' }],
    ['an option instead of an address', { git: '--upload-pack=x.git' }],
    ['a host that looks like an option', { git: 'ssh://-oProxyCommand=x/plugins.git' }],
    ['a token in the address', { git: 'https://user:token@gitlab.com/team/plugins.git' }],
    ['another protocol', { git: 'ext::sh -c x.git' }],
    ['an address without .git', { git: 'https://gitlab.com/team/plugins' }],
    ['an unknown field', { github: 'team/tools', ref: 'v2' }],
  ])('refuses %s', (_case, source) => {
    expect(pluginsSchema.safeParse({ marketplaces: { tools: source } }).success).toBe(false)
  })

  it('refuses a marketplace name that looks like an option', () => {
    const marketplaces = { '-tools': { github: 'team/tools' } }

    expect(pluginsSchema.safeParse({ marketplaces }).success).toBe(false)
  })
})
