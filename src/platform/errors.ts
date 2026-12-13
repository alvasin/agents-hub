export type HubErrorDetails = Record<string, unknown>

// Expected errors shown to the user. Each domain owns its codes and builds its errors itself
// (in a *-errors.ts file once there are several). The code is stable for --json; the message is for people.
export class HubError extends Error {
  readonly code: string
  readonly details: HubErrorDetails

  constructor(code: string, message: string, details: HubErrorDetails = {}) {
    super(message)
    this.name = 'HubError'
    this.code = code
    this.details = details
  }
}
