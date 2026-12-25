import { describe, expect, it, vi } from 'vitest'
import { getOsAdapter } from '../../platform/os/os-adapter'
import { createProcessIo } from '../runtime/cli-io'
import type { Prompts } from '../runtime/prompts'
import { addSkillSource } from './add'
import { chooseSkill } from './search'

vi.mock('./add', () => ({ addSkillSource: vi.fn(async () => 0) }))

const result = {
  skillId: 'review',
  repo: 'owner/repo',
  url: 'https://github.com/owner/repo',
  description: 'A useful review skill',
  installs: 1234,
  isInstalled: false,
}

describe('search details', () => {
  it('opens the card URL and can then install the skill', async () => {
    const io = createProcessIo()
    const choices = ['0', 'open', 'install']
    const select = vi.fn<Prompts['select']>(async () => choices.shift())
    io.prompts = { ...io.prompts, select, note: vi.fn() }
    io.stdout = vi.fn()
    const openUrl = vi.fn()
    const os = { ...getOsAdapter('linux'), openUrl }

    expect(await chooseSkill(io, {}, [result], os)).toBe(0)
    expect(openUrl).toHaveBeenCalledWith(result.url)
    expect(addSkillSource).toHaveBeenCalledWith(io, {}, result.repo, [result.skillId])
    expect(select.mock.calls.map(([message]) => message)).toEqual([
      'Choose a skill to install',
      'Choose an action',
      'Choose an action',
    ])
  })

  it('truncates long hints with an ellipsis', async () => {
    const io = createProcessIo()
    const choices = ['0', undefined]
    const select = vi.fn<Prompts['select']>(async () => choices.shift())
    io.prompts = { ...io.prompts, select, note: vi.fn() }
    io.stdout = vi.fn()

    await chooseSkill(io, {}, [{ ...result, description: 'a'.repeat(80) }], getOsAdapter('linux'))

    expect(select.mock.calls[0]?.[1][0]?.hint).toBe(`${'a'.repeat(69)}…`)
  })

  it('opens a skill and returns to the results before cancellation', async () => {
    const io = createProcessIo()
    const choices = ['0', 'open', 'back', undefined]
    const select = vi.fn<Prompts['select']>(async () => choices.shift())
    const note = vi.fn()
    const stdout = vi.fn()
    io.prompts = { ...io.prompts, select, note }
    io.stdout = stdout
    const openUrl = vi.fn()
    const os = { ...getOsAdapter('linux'), openUrl }

    expect(await chooseSkill(io, {}, [result], os)).toBe(0)
    expect(openUrl).toHaveBeenCalledWith(result.url)
    expect(note).toHaveBeenCalledWith(
      expect.arrayContaining([
        'A useful review skill',
        'Repository: owner/repo',
        'Installs: 1,234',
        'URL: https://github.com/owner/repo',
      ]),
      'review',
    )
    expect(select.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({ hint: result.description }),
    ])
    expect(select.mock.calls.map(([message]) => message)).toEqual([
      'Choose a skill to install',
      'Choose an action',
      'Choose an action',
      'Choose a skill to install',
    ])
    expect(stdout).toHaveBeenCalledWith('Cancelled.')
  })
})
