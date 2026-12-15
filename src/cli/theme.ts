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

export type Theme = Record<ColorRole, (text: string) => string>

export function createTheme(hasColor: boolean): Theme {
  const paint = (role: ColorRole) => (text: string) => {
    if (!hasColor) {
      return text
    }

    // The CLI already decided whether color is wanted, so the stream check is off.
    return styleText(ROLE_COLORS[role], text, { validateStream: false })
  }

  return {
    accent: paint('accent'),
    success: paint('success'),
    warning: paint('warning'),
    error: paint('error'),
    muted: paint('muted'),
  }
}
