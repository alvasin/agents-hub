import { spawn } from 'node:child_process'
import { HubError } from '../errors'

export function openUrl(command: string, url: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new HubError('OS_INVALID_URL', 'Cannot open an invalid URL', { url })
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HubError('OS_INVALID_URL', 'Only HTTP and HTTPS URLs can be opened', { url })
  }

  const child = spawn(command, [parsed.href], { detached: true, stdio: 'ignore' })
  child.on('error', () => {})
  child.unref()
}
