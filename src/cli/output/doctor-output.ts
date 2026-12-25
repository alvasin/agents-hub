import type { Diagnostic, DiagnosticLevel } from '../../core/diagnose-hub'
import type { ColorRole, Theme } from './theme'

const DIAGNOSTIC_ROLE = {
  ok: 'success',
  warn: 'warning',
  error: 'error',
} satisfies Record<DiagnosticLevel, ColorRole>

export function renderDiagnostics(diagnostics: Diagnostic[], theme: Theme): string[] {
  return diagnostics.map((diagnostic) => {
    const level = theme[DIAGNOSTIC_ROLE[diagnostic.level]](diagnostic.level.padEnd(5))
    if (diagnostic.targetId === undefined) {
      return `${level} ${diagnostic.message}`
    }

    return `${level} ${diagnostic.targetId}: ${diagnostic.message}`
  })
}
