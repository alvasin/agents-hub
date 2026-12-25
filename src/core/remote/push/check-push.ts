import { join, posix, win32 } from 'node:path'
import { runGit, runGitQuery } from '../../../platform/git'
import { readGitBlobs } from '../../../platform/git-blobs'
import { isInsideDir } from '../../../platform/paths'
import type { HubConfig } from '../../config/load-config'
import type { HubContext } from '../../context'
import { IGNORED_ENTRIES } from '../../init/init-hub'
import { findSecrets, hideSecrets, isSecretFile, type SecretKind } from '../../secrets/find-secrets'
import { findHubSkills } from '../../skills/hub-skills'
import {
  listUnpushedFiles,
  listUnpushedMessages,
  NESTED_REPOSITORY_MODE,
  type TreeFile,
} from '../hub-repository'

export interface SecretFinding {
  kind: SecretKind
  path: string
  line?: number
  // Set when the secret is in an unsent commit rather than in the current files.
  commit?: string
}

// Unlike a secret, the user cannot decide to send these.
export interface HubProblem {
  kind: 'machine-file' | 'not-ignored' | 'skill-clone'
  path: string
  commit?: string
}

export interface PushWarning {
  kind: 'git-clone' | 'absolute-path' | 'large-file' | 'gitignore-updated' | 'unrelated-branch'
  // The name of the branch for 'unrelated-branch'.
  path: string
}

export interface CheckedFile extends TreeFile {
  commit?: string
}

export interface ContentCheck {
  secrets: SecretFinding[]
  problems: HubProblem[]
  warnings: PushWarning[]
}

const COMMIT_MESSAGE_PATH = 'commit message'
const LARGE_FILE_BYTES = 50 * 1024 * 1024
const MAX_CHECKED_BYTES = 256 * 1024 * 1024
const LFS_POINTER_START = 'version https://git-lfs.github.com/spec/'

// Checks exactly what the server would receive: the new files and every version of a file in
// the commits it does not have yet.
export async function checkContent(
  hubDir: string,
  newFiles: TreeFile[],
  commit: string | undefined,
): Promise<ContentCheck> {
  const files: CheckedFile[] = [...newFiles]
  const secrets: SecretFinding[] = []

  if (commit !== undefined) {
    files.push(...(await listUnpushedFiles(hubDir, commit)))

    for (const { commit: id, message } of await listUnpushedMessages(hubDir, commit)) {
      for (const match of findSecrets(message)) {
        secrets.push({ ...match, path: COMMIT_MESSAGE_PATH, commit: id })
      }
    }
  }

  const contentFindings = await checkFiles(hubDir, files)

  return {
    secrets: keepFirstOfEach([...contentFindings.secrets, ...secrets]),
    problems: keepFirstOfEach(findMachineFiles(files)),
    warnings: contentFindings.warnings,
  }
}

export function getFindingKey(finding: SecretFinding | HubProblem): string {
  const line = 'line' in finding ? finding.line : undefined

  return JSON.stringify([finding.kind, finding.path, line])
}

export function findMachineFiles(files: CheckedFile[]): HubProblem[] {
  return files
    .filter((file) => IGNORED_ENTRIES.some((entry) => isSameOrInside(file.path, entry)))
    .map(({ path, commit }) => ({ kind: 'machine-file', path, commit }))
}

// A line such as "!.hub/" further down brings the files back.
export async function findUnignoredEntries(hubDir: string): Promise<HubProblem[]> {
  const problems: HubProblem[] = []

  for (const entry of IGNORED_ENTRIES) {
    const samplePath = entry.endsWith('/') ? `${entry}file` : entry
    const args = ['check-ignore', '--quiet', '--no-index', samplePath]
    const isIgnored = (await runGitQuery(args, hubDir)) !== undefined
    if (!isIgnored) {
      problems.push({ kind: 'not-ignored', path: entry })
    }
  }

  return problems
}

// git would store a nested repository as an empty reference, so these stay out of the commit.
export async function findNestedClones(hubDir: string): Promise<string[]> {
  const args = ['ls-files', '--others', '--exclude-standard', '-z']
  const paths = (await runGit(args, hubDir)).split('\0')

  return paths
    .filter((path) => path.endsWith('/') && !isSameOrInside(path, '.hub/'))
    .map((path) => path.slice(0, -1))
}

export async function checkNestedClones(
  clones: string[],
  config: HubConfig,
  context: HubContext,
): Promise<Pick<ContentCheck, 'problems' | 'warnings'>> {
  if (clones.length === 0) {
    return { problems: [], warnings: [] }
  }

  const namedSkills = new Set(
    Object.values(config.workspaces).flatMap(({ skills }) => (Array.isArray(skills) ? skills : [])),
  )
  const skills = await findHubSkills(config.sources.local, [], [], context)
  const problems: HubProblem[] = []
  const warnings: PushWarning[] = []

  for (const path of clones) {
    const cloneDir = join(context.hubDir, path)
    const isNamed = skills.some((skill) => {
      const isInClone = skill.dir === cloneDir || isInsideDir(cloneDir, skill.dir)
      return isInClone && namedSkills.has(skill.name)
    })

    if (isNamed) {
      problems.push({ kind: 'skill-clone', path })
    } else {
      warnings.push({ kind: 'git-clone', path })
    }
  }

  return { problems, warnings }
}

// Another computer has no such folder.
export function findAbsolutePaths(config: HubConfig): PushWarning[] {
  const paths = [
    ...config.sources.local,
    ...config.sources.remote.flatMap((source) => ('git' in source ? [source.git] : [])),
    ...Object.values(config.workspaces).flatMap((workspace) => workspace.instructions),
  ]

  return paths
    .filter((path) => isAbsoluteAnywhere(path) || path.startsWith('file://'))
    .map((path) => ({ kind: 'absolute-path', path: hideSecrets(path) }))
}

async function checkFiles(
  hubDir: string,
  files: CheckedFile[],
): Promise<Pick<ContentCheck, 'secrets' | 'warnings'>> {
  const secrets: SecretFinding[] = []
  const largePaths = new Set<string>()
  const filesById = new Map<string, CheckedFile[]>()

  for (const file of files) {
    const place = { path: hideSecrets(file.path), commit: file.commit }
    if (isSecretFile(file.path)) {
      secrets.push({ kind: 'secret-file', ...place })
    }
    for (const { kind } of findSecrets(file.path)) {
      secrets.push({ kind, ...place })
    }

    const hasContent = file.mode !== NESTED_REPOSITORY_MODE
    if (hasContent) {
      filesById.set(file.id, [...(filesById.get(file.id) ?? []), file])
    }
  }

  await readGitBlobs(hubDir, [...filesById.keys()], MAX_CHECKED_BYTES, (blob) => {
    const matches = checkBlob(blob.content)
    for (const file of filesById.get(blob.id) ?? []) {
      const path = hideSecrets(file.path)
      secrets.push(...matches.map((match) => ({ ...match, path, commit: file.commit })))
      if (blob.size > LARGE_FILE_BYTES) {
        largePaths.add(path)
      }
    }
  })

  return { secrets, warnings: [...largePaths].map((path) => ({ kind: 'large-file', path })) }
}

function checkBlob(content: Buffer | undefined): { kind: SecretKind; line?: number }[] {
  if (content === undefined) {
    return [{ kind: 'unchecked-file' }]
  }

  // Dropping zero bytes makes UTF-16 readable: PowerShell writes it by default.
  const text = content.toString('latin1').replaceAll('\0', '')
  if (text.startsWith(LFS_POINTER_START)) {
    return [{ kind: 'unchecked-file' }]
  }

  return findSecrets(text)
}

// Current files come first, so a finding points to a commit only when it is not in them.
function keepFirstOfEach<Finding extends SecretFinding | HubProblem>(
  findings: Finding[],
): Finding[] {
  const inCurrentFiles = findings.filter((finding) => finding.commit === undefined)
  const inCommits = findings.filter((finding) => finding.commit !== undefined)
  const unique = new Map<string, Finding>()

  for (const finding of [...inCurrentFiles, ...inCommits]) {
    const key = getFindingKey(finding)
    if (!unique.has(key)) {
      unique.set(key, finding)
    }
  }

  return [...unique.values()]
}

// Case-insensitive: Windows and macOS treat ".HUB" as the same folder.
function isSameOrInside(path: string, entry: string): boolean {
  const lowerPath = path.toLowerCase()

  return entry.endsWith('/') ? lowerPath.startsWith(entry) : lowerPath === entry
}

function isAbsoluteAnywhere(path: string): boolean {
  return posix.isAbsolute(path) || win32.isAbsolute(path)
}
