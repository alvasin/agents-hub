import { describe, expect, it } from 'vitest'
import { updateSelector } from './skill-selector'

describe('updateSelector', () => {
  it('disables and re-enables skills across selector forms', () => {
    expect(updateSelector('*', ['seo'], false)).toEqual({ exclude: ['seo'] })
    expect(updateSelector({ exclude: ['seo'] }, ['seo'], true)).toBe('*')
    expect(updateSelector(['seo', 'git'], ['seo'], false)).toEqual(['git'])
    expect(updateSelector(['git'], ['seo'], true)).toEqual(['git', 'seo'])
  })
})
