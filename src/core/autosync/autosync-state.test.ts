import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestContext } from '../../testing/test-context'
import type { HubContext } from '../context'
import { saveMachineSettings } from '../machine-settings'
import { isAutosyncOn } from './autosync-state'

const tempDir = useTempDir('autosync-state')
let context: HubContext

beforeEach(() => {
  context = createTestContext(tempDir())
  context.environment = { homeDir: tempDir(), env: {} }
})

function configWith(auto: boolean) {
  return { sync: { auto, collect: true } }
}

describe('isAutosyncOn', () => {
  it('follows sync.auto until a choice is made on this computer', async () => {
    expect(await isAutosyncOn(configWith(true), context)).toBe(true)
    expect(await isAutosyncOn(configWith(false), context)).toBe(false)

    await saveMachineSettings({ isDebug: true }, context)

    expect(await isAutosyncOn(configWith(true), context)).toBe(true)
    expect(await isAutosyncOn(configWith(false), context)).toBe(false)
  })

  it('prefers the choice made on this computer', async () => {
    await saveMachineSettings({ isDebug: false, isAutosyncOn: false }, context)
    expect(await isAutosyncOn(configWith(true), context)).toBe(false)

    await saveMachineSettings({ isDebug: false, isAutosyncOn: true }, context)
    expect(await isAutosyncOn(configWith(false), context)).toBe(true)
  })
})
