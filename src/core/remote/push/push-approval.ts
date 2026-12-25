import { findSecrets } from '../../secrets/find-secrets'
import type { RemoteRecord, Visibility } from '../remote-visibility'
import type { HubProblem, SecretFinding } from './check-push'
import { pushBlocked } from './push-errors'

// What the user agreed to. The flags cover what they name; the snapshot covers everything that
// was shown, and stops counting as soon as any of it changes.
export interface PushApproval {
  allowPublic?: boolean
  allowUnverified?: boolean
  // Paths relative to the hub, as shown in the findings.
  allowedPaths?: string[]
  snapshot?: string
}

export function isVisibilityAccepted(
  visibility: Visibility,
  record: RemoteRecord | undefined,
  approval: PushApproval,
): boolean {
  // An answer about an unverified repository does not cover one that turned out to be public.
  const isRemembered = record?.visibility === visibility && record.isAccepted

  switch (visibility) {
    case 'local':
    case 'private':
      return true
    case 'public':
      return isRemembered || approval.allowPublic === true
    case 'unverified':
      return isRemembered || approval.allowUnverified === true
  }
}

export function findUnconfirmed(secrets: SecretFinding[], approval: PushApproval): SecretFinding[] {
  const allowedPaths = (approval.allowedPaths ?? []).map((path) =>
    path.replaceAll('\\', '/').replace(/^\.\//, ''),
  )

  return secrets.filter((secret) => !allowedPaths.includes(secret.path))
}

export function assertNotBlocked(
  problems: HubProblem[],
  secrets: SecretFinding[],
  visibility: Visibility,
): void {
  const isPublic = visibility === 'public'
  const hasBlockedSecrets = isPublic && secrets.length > 0
  if (problems.length > 0 || hasBlockedSecrets) {
    throw pushBlocked([...problems, ...secrets], isPublic)
  }
}

export function assertMessageHasNoSecrets(message: string | undefined): void {
  const matches = findSecrets(message ?? '')
  if (matches.length > 0) {
    throw pushBlocked(
      matches.map((match) => ({ ...match, path: '--message' })),
      false,
    )
  }
}
