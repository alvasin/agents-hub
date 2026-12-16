import { describe, expect, it, vi } from 'vitest'
import { openUrl } from './open-url'

vi.mock('node:child_process', () => ({ spawn: vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })) }))

describe('openUrl', () => {
  it('rejects non-web URLs before spawning', () => {
    expect(() => openUrl('open', 'file:///secret')).toThrow(
      expect.objectContaining({ code: 'OS_INVALID_URL' }),
    )
    expect(() => openUrl('open', 'invalid')).toThrow(
      expect.objectContaining({ code: 'OS_INVALID_URL' }),
    )
  })
})
