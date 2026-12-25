import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { ProcessError, runProcess } from '../../run-process'
import type { Autostart, AutostartCommand } from './autostart'
import { autostartFailed } from './autostart-errors'
import { buildTaskXml } from './windows-task-xml'

type Runner = typeof runProcess

export function createWindowsAutostart(taskName: string, runner: Runner = runProcess): Autostart {
  return {
    install: async (command) => {
      const userId = await getUserId(runner)

      await createTask(taskName, command, userId, runner)
      await runTool(runner, 'schtasks', ['/run', '/tn', taskName], 'start the autostart task')
    },
    remove: async () => {
      if (!(await hasTask(taskName, runner))) {
        return
      }

      const args = ['/delete', '/tn', taskName, '/f']
      await runTool(runner, 'schtasks', args, 'remove the autostart task')
    },
    isInstalled: () => hasTask(taskName, runner),
  }
}

async function createTask(
  taskName: string,
  command: AutostartCommand,
  userId: string,
  runner: Runner,
): Promise<void> {
  const action = 'create the autostart task'
  const dir = await mkdtemp(join(tmpdir(), 'agents-hub-autostart-'))

  try {
    const xmlFile = join(dir, 'task.xml')
    // schtasks reads non-ASCII text correctly only from UTF-16 with a byte order mark.
    await writeFile(xmlFile, `\uFEFF${buildTaskXml(command, userId)}`, 'utf16le')

    await runTool(runner, 'schtasks', ['/create', '/xml', xmlFile, '/tn', taskName, '/f'], action)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// A query for one task fails the same way when the task is missing and when the scheduler does not
// answer. Only the full list tells them apart.
async function hasTask(taskName: string, runner: Runner): Promise<boolean> {
  const action = 'check the autostart task'

  try {
    await runner(getToolPath('schtasks'), ['/query', '/tn', taskName])
    return true
  } catch (error) {
    const list = await runTool(runner, 'schtasks', ['/query', '/fo', 'csv', '/nh'], action)
    if (list.includes(`"\\${taskName}"`)) {
      throw toAutostartError(error, action)
    }

    return false
  }
}

// The SID instead of the name: whoami prints non-ASCII names in a console code page.
async function getUserId(runner: Runner): Promise<string> {
  const action = 'find the current Windows user'
  const output = await runTool(runner, 'whoami', ['/user', '/fo', 'csv', '/nh'], action)

  const sid = output.match(/"(S-1-[\d-]+)"\s*$/)?.[1]
  if (sid === undefined) {
    throw autostartFailed(action, 'whoami gave an unexpected answer')
  }

  return sid
}

async function runTool(
  runner: Runner,
  tool: string,
  args: string[],
  action: string,
): Promise<string> {
  try {
    return await runner(getToolPath(tool), args)
  } catch (error) {
    throw toAutostartError(error, action)
  }
}

// A full path, because Git Bash puts its own whoami first in PATH.
function getToolPath(tool: string): string {
  return win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', `${tool}.exe`)
}

function toAutostartError(error: unknown, action: string): unknown {
  if (!(error instanceof ProcessError)) {
    return error
  }

  // Localized Windows messages come in a console code page and may be unreadable as UTF-8.
  const isReadable = !error.message.includes('\uFFFD')
  const reason = isReadable ? error.message : 'Windows Task Scheduler reported an error'

  return autostartFailed(action, reason)
}
