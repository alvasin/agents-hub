import { styleText } from 'node:util'

// Standard terminal colors only, so the user's terminal theme decides the exact shades.
const ROLE_COLORS = {
  accent: 'cyan',
  success: 'green',
  warning: 'yellow',
  error: 'red',
  muted: 'gray',
} satisfies Record<string, Parameters<typeof styleText>[0]>

export type ColorRole = keyof typeof ROLE_COLORS

// Each agent's brand color, so its own skills are easy to tell apart. The standard 16 colors
// have no orange, hence 256-color codes. An agent without an entry stays uncolored.
const AGENT_COLORS: Record<string, number> = {
  'claude-code': 208,
  codex: 250,
  'gemini-cli': 33,
  'copilot-cli': 141,
  opencode: 222,
}

export type Theme = Record<ColorRole, (text: string) => string> & {
  agent: (agentId: string, text: string) => string
}

export function createTheme(hasColor: boolean): Theme {
  const paint = (role: ColorRole) => (text: string) => {
    if (!hasColor) {
      return text
    }

    // The CLI already decided whether color is wanted, so the stream check is off.
    return styleText(ROLE_COLORS[role], text, { validateStream: false })
  }

  const paintAgent = (agentId: string, text: string) => {
    const color = AGENT_COLORS[agentId]
    if (!hasColor || color === undefined) {
      return text
    }

    return `\u001b[38;5;${color}m${text}\u001b[39m`
  }

  return {
    agent: paintAgent,
    accent: paint('accent'),
    success: paint('success'),
    warning: paint('warning'),
    error: paint('error'),
    muted: paint('muted'),
  }
}
