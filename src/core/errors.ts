export type HubErrorCode =
  | 'CONFIG_NOT_FOUND'
  | 'CONFIG_INVALID_YAML'
  | 'CONFIG_INVALID'
  | 'CONFIG_DUPLICATE_TARGET'
  | 'CONFIG_UNKNOWN_WORKSPACE'
  | 'SKILL_NOT_FOUND'
  | 'INSTRUCTION_NOT_FOUND'

export type HubErrorDetails = Record<string, unknown>

// Expected errors shown to the user. The code is stable for --json; the message is for people.
export class HubError extends Error {
  readonly code: HubErrorCode
  readonly details: HubErrorDetails

  constructor(code: HubErrorCode, message: string, details: HubErrorDetails = {}) {
    super(message)
    this.name = 'HubError'
    this.code = code
    this.details = details
  }
}
