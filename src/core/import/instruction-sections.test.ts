import { describe, expect, it } from 'vitest'
import { createKnownSections, pickNewSections, rememberSections } from './instruction-sections'

const FILE = 'instructions/claude-code.md'

function compare(hubText: string, text: string) {
  const known = createKnownSections()
  rememberSections(known, hubText, FILE)

  return pickNewSections(text, known)
}

describe('pickNewSections', () => {
  it('leaves out equal sections although the file titles differ', () => {
    const picked = compare(
      '# Claude rules\n\n## Style\n\nShort answers.\n\n## Git\n\nNo force push.\n',
      '# Codex rules\n\n## Style\n\nShort answers.\n\n## Tests\n\nRun them.\n',
    )

    expect(picked).toEqual({
      text: '# Codex rules\n\n## Tests\n\nRun them.',
      repeatedCount: 1,
      conflicts: [],
      repeatedFile: FILE,
    })
  })

  it('keeps both texts of a section that differs and reports it', () => {
    const text = '## Style\n\nLong answers.'

    const picked = compare('## Style\n\nShort answers.', text)

    expect(picked.text).toBe(text)
    expect(picked.conflicts).toEqual([{ heading: 'Style', file: FILE }])
  })

  it('keeps an equal section that stands under another heading', () => {
    const text = '## Python\n\n### Style\n\nFour spaces.'

    expect(compare('## Go\n\n### Style\n\nFour spaces.', text).text).toBe(text)
  })

  it('keeps the parent heading of a new subsection', () => {
    const picked = compare(
      '## Git\n\nNo force push.\n\n## Tests\n\nRun them.',
      '## Git\n\nNo force push.\n\n### Commits\n\nIn English.\n\n## Tests\n\nRun them.',
    )

    expect(picked.text).toBe('## Git\n\n### Commits\n\nIn English.')
  })

  it('does not take a comment in a code block for a heading', () => {
    const text = '## Run\n\n```sh\n# install\npnpm install\n```\n\nThen test.'

    const picked = compare('## Run\n\n```sh\n# install\npnpm install\n```', text)

    expect(picked.text).toBe(text)
    expect(picked.repeatedCount).toBe(0)
  })

  it('closes a code block only with a matching fence', () => {
    const text = '## Docs\n\n````md\n```sh\n# install\n```\n````'

    expect(compare(text, text).repeatedCount).toBe(1)
  })

  it('has nothing to add when the hub has every section', () => {
    const picked = compare('## A\n\nOne.\n\n## B\n\nTwo.', '# Title\n\n## B\n\nTwo.\n')

    expect(picked).toMatchObject({ text: '', repeatedFile: FILE })
  })
})
