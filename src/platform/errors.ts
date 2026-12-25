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

  // JSON.stringify leaves out the message of an Error.
  toJSON(): { code: string; message: string; details: HubErrorDetails } {
    return { code: this.code, message: this.message, details: this.details }
  }
}

const FILE_ACCESS_FAILED = 'FILE_ACCESS_FAILED'

// What the surroundings can cause at any time: a wrong config, a locked file, a full disk.
// Anything else is a bug and is thrown again, so that it never looks like a normal result.
export function toExpectedError(error: unknown): HubError {
  if (error instanceof HubError) {
    return error
  }

  if (isSystemError(error)) {
    return new HubError(FILE_ACCESS_FAILED, error.message, { reason: error.code, path: error.path })
  }

  throw error
}

function isSystemError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'syscall' in error
}
