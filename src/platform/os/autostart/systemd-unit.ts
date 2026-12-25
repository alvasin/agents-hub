import type { AutostartCommand } from './autostart'

// The same time in which Windows brings the program back.
const RESTART_DELAY_SECONDS = 300

// Restart=always: watch ends without an error when the tool was updated, and the new version has to
// start then. StartLimitIntervalSec=0: never give up, a hub on a missing drive may come back.
// KillMode=mixed: only watch gets the signal, so a sync that is running can finish.
export function buildSystemdUnit({ program, args, env = {} }: AutostartCommand): string {
  const variables = Object.entries(env).map(
    ([name, value]) => `Environment=${quote(`${name}=${value}`)}`,
  )
  // Variables are expanded in the arguments, but not in the program itself.
  const command = [quote(program), ...args.map((arg) => quote(arg).replaceAll('$', '$$$$'))]

  return [
    '# Written by agents-hub. "agents-hub settings autosync off" removes it.',
    '[Unit]',
    'Description=agents-hub autosync',
    'StartLimitIntervalSec=0',
    '',
    '[Service]',
    'Type=exec',
    ...variables,
    `ExecStart=${command.join(' ')}`,
    'Restart=always',
    `RestartSec=${RESTART_DELAY_SECONDS}`,
    'KillMode=mixed',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
}

function quote(text: string): string {
  const escaped = text
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('%', '%%')

  return `"${escaped}"`
}
