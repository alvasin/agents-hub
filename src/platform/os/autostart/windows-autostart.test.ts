import { existsSync, readFileSync } from 'node:fs'
import { win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProcessError } from '../../run-process'
import { createWindowsAutostart } from './windows-autostart'

const TASK = 'agents-hub-test'
const SID = 'S-1-5-21-1-2-3-1001'
const COMMAND = {
  program: 'C:\\Program Files\\nodejs\\node.exe',
  args: ['C:\\hub\\cli.js', 'watch'],
}

type Failures = Record<string, { isNotFound: boolean; message: string }>

const OTHER_TASK = '"\\Other task","N/A","Ready"\r\n'

// Stands in for whoami and schtasks: the real ones must never run in tests.
function createFakeWindows(
  failures: Failures = {},
  whoamiOutput = `"pc\\me","${SID}"\r\n`,
  taskList = OTHER_TASK,
) {
  const calls: string[][] = []
  const xmlFiles: { path: string; content: Buffer }[] = []

  const runner = async (program: string, args: string[]): Promise<string> => {
    const tool = win32.basename(program)
    calls.push([tool, ...args])

    const xmlIndex = args.indexOf('/xml')
    if (xmlIndex !== -1) {
      const path = args[xmlIndex + 1] ?? ''
      xmlFiles.push({ path, content: readFileSync(path) })
    }

    const isList = args.includes('/fo') && tool === 'schtasks.exe'
    const failure = failures[isList ? 'list' : (args[0] ?? '')]
    if (failure !== undefined) {
      throw new ProcessError(failure)
    }

    if (isList) {
      return taskList
    }

    return tool === 'whoami.exe' ? whoamiOutput : ''
  }

  return { autostart: createWindowsAutostart(TASK, runner), calls, xmlFiles }
}

function failed(message = 'ERROR: Access is denied.') {
  return { isNotFound: false, message }
}

describe('windows autostart', () => {
  it('creates the task from a temporary file and starts it at once', async () => {
    const { autostart, calls, xmlFiles } = createFakeWindows()

    await autostart.install(COMMAND)

    const xmlPath = xmlFiles[0]?.path ?? ''
    expect(calls).toEqual([
      ['whoami.exe', '/user', '/fo', 'csv', '/nh'],
      ['schtasks.exe', '/create', '/xml', xmlPath, '/tn', TASK, '/f'],
      ['schtasks.exe', '/run', '/tn', TASK],
    ])
    expect(existsSync(win32.dirname(xmlPath))).toBe(false)
  })

  it('writes the task for the current user as UTF-16 with a byte order mark', async () => {
    const { autostart, xmlFiles } = createFakeWindows()

    await autostart.install({ program: 'C:\\Users\\Вася\\node.exe', args: [] })

    const content = xmlFiles[0]?.content ?? Buffer.alloc(0)
    const xml = content.toString('utf16le')
    expect([...content.subarray(0, 2)]).toEqual([0xff, 0xfe])
    expect(xml).toContain('C:\\Users\\Вася\\node.exe')
    expect(xml.split(`<UserId>${SID}</UserId>`)).toHaveLength(3)
  })

  it('stops before creating anything when the user is unknown', async () => {
    const { autostart, calls } = createFakeWindows({}, 'something else')

    await expect(autostart.install(COMMAND)).rejects.toMatchObject({ code: 'AUTOSTART_FAILED' })
    expect(calls).toHaveLength(1)
  })

  it('removes the temporary file and does not start a task that was not created', async () => {
    const { autostart, calls, xmlFiles } = createFakeWindows({ '/create': failed() })

    await expect(autostart.install(COMMAND)).rejects.toMatchObject({
      code: 'AUTOSTART_FAILED',
      message: 'Could not create the autostart task: ERROR: Access is denied.',
    })
    expect(calls.map((call) => call[1])).toEqual(['/user', '/create'])
    expect(existsSync(win32.dirname(xmlFiles[0]?.path ?? ''))).toBe(false)
  })

  it('reports a task that did not start', async () => {
    const { autostart } = createFakeWindows({ '/run': failed() })

    await expect(autostart.install(COMMAND)).rejects.toMatchObject({
      code: 'AUTOSTART_FAILED',
      message: 'Could not start the autostart task: ERROR: Access is denied.',
    })
  })

  it('leaves out a Windows message that cannot be read', async () => {
    const { autostart } = createFakeWindows({ '/create': failed('\uFFFD\uFFFD: x') })

    await expect(autostart.install(COMMAND)).rejects.toMatchObject({
      message: 'Could not create the autostart task: Windows Task Scheduler reported an error',
    })
  })

  it('removes an installed task', async () => {
    const { autostart, calls } = createFakeWindows()

    await autostart.remove()

    expect(calls).toEqual([
      ['schtasks.exe', '/query', '/tn', TASK],
      ['schtasks.exe', '/delete', '/tn', TASK, '/f'],
    ])
  })

  it('has nothing to remove when the task is not there', async () => {
    const { autostart, calls } = createFakeWindows({ '/query': failed() })

    await autostart.remove()

    expect(calls.map((call) => call[1])).toEqual(['/query', '/query'])
  })

  it('reports an existing task that could not be removed', async () => {
    const { autostart } = createFakeWindows({ '/delete': failed() })

    await expect(autostart.remove()).rejects.toMatchObject({ code: 'AUTOSTART_FAILED' })
  })

  it('tells whether the task is there', async () => {
    expect(await createFakeWindows().autostart.isInstalled()).toBe(true)
    expect(await createFakeWindows({ '/query': failed() }).autostart.isInstalled()).toBe(false)
  })

  it('does not take a scheduler that does not answer for a missing task', async () => {
    const { autostart, calls } = createFakeWindows({ '/query': failed(), list: failed() })

    await expect(autostart.isInstalled()).rejects.toMatchObject({ code: 'AUTOSTART_FAILED' })
    await expect(autostart.remove()).rejects.toMatchObject({ code: 'AUTOSTART_FAILED' })
    expect(calls.map((call) => call[1])).not.toContain('/delete')
  })

  it('reports a listed task that cannot be read', async () => {
    const list = `${OTHER_TASK}"\\${TASK}","N/A","Ready"\r\n`
    const { autostart } = createFakeWindows({ '/query': failed() }, undefined, list)

    await expect(autostart.remove()).rejects.toMatchObject({ code: 'AUTOSTART_FAILED' })
  })

  it('does not take a missing schtasks for a missing task', async () => {
    const missing = { isNotFound: true, message: 'spawn schtasks.exe ENOENT' }
    const { autostart } = createFakeWindows({ '/query': missing, list: missing })

    await expect(autostart.isInstalled()).rejects.toMatchObject({ code: 'AUTOSTART_FAILED' })
    await expect(autostart.remove()).rejects.toMatchObject({ code: 'AUTOSTART_FAILED' })
  })
})
