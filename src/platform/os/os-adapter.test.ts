import { describe, expect, it } from 'vitest'
import { getOsAdapter } from './os-adapter'

describe('os adapter', () => {
  it('picks an adapter for every supported system', () => {
    expect(getOsAdapter('win32').name).toBe('windows')
    expect(getOsAdapter('darwin').name).toBe('macos')
    expect(getOsAdapter('linux').name).toBe('linux')
  })

  it('fails with a clear message for an unsupported system', () => {
    expect(() => getOsAdapter('aix')).toThrow(
      expect.objectContaining({
        code: 'OS_UNSUPPORTED',
        message: 'Unsupported operating system: aix',
      }),
    )
  })

  it('uses junctions on Windows and directory symlinks elsewhere', () => {
    expect(getOsAdapter('win32').linkType).toBe('junction')
    expect(getOsAdapter('darwin').linkType).toBe('dir')
    expect(getOsAdapter('linux').linkType).toBe('dir')
  })

  it('finds the config folder on Windows', () => {
    const windows = getOsAdapter('win32')

    const fromAppData = windows.getConfigDir({
      homeDir: 'C:\\Users\\me',
      env: { APPDATA: 'D:\\Data' },
    })
    const withoutAppData = windows.getConfigDir({ homeDir: 'C:\\Users\\me', env: {} })

    expect(fromAppData.replaceAll('\\', '/')).toBe('D:/Data/agents-hub')
    expect(withoutAppData.replaceAll('\\', '/')).toBe('C:/Users/me/AppData/Roaming/agents-hub')
  })

  it('finds the config folder on Unix systems', () => {
    const linux = getOsAdapter('linux')

    const fromXdg = linux.getConfigDir({ homeDir: '/home/me', env: { XDG_CONFIG_HOME: '/cfg' } })
    const withoutXdg = linux.getConfigDir({ homeDir: '/home/me', env: {} })

    expect(fromXdg.replaceAll('\\', '/')).toBe('/cfg/agents-hub')
    expect(withoutXdg.replaceAll('\\', '/')).toBe('/home/me/.config/agents-hub')
  })

  it('compares paths with the case rules of each system', () => {
    expect(getOsAdapter('win32').isSamePath('C:\\Users\\Me', 'c:/users/me/')).toBe(true)
    expect(getOsAdapter('darwin').isSamePath('/Users/Me', '/users/me')).toBe(true)
    expect(getOsAdapter('linux').isSamePath('/home/Me', '/home/me')).toBe(false)
    expect(getOsAdapter('linux').isSamePath('/home/me/', '/home/me')).toBe(true)
  })

  it('keeps the running copy of every config folder on Windows apart', () => {
    const windows = getOsAdapter('win32')

    const first = windows.getInstanceAddress('C:\\Data\\agents-hub')
    const sameFolder = windows.getInstanceAddress('c:/data/agents-hub/')
    const other = windows.getInstanceAddress('C:\\Other\\agents-hub')

    expect(first.path).toMatch(/^\\\\\.\\pipe\\agents-hub-[0-9a-f]{32}$/)
    expect(sameFolder).toEqual(first)
    expect(other).not.toEqual(first)
  })
})
