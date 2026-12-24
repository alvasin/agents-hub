interface Section {
  // The headings from the top of the file down to this section, without the file's title.
  headings: string[]
  level: number
  headingLine?: string
  bodyLines: string[]
}

// Sections the agents of one workspace already get, and the hub file that holds each of them.
export interface KnownSections {
  fileByContent: Map<string, string>
  fileByHeadings: Map<string, string>
}

export interface SectionConflict {
  heading: string
  // The hub file with a different text under the same heading.
  file: string
}

export interface NewSections {
  // Empty when the hub has every section already.
  text: string
  repeatedCount: number
  conflicts: SectionConflict[]
  // A hub file that holds the repeated sections.
  repeatedFile?: string
}

export function createKnownSections(): KnownSections {
  return { fileByContent: new Map(), fileByHeadings: new Map() }
}

export function rememberSections(known: KnownSections, text: string, file: string): void {
  for (const section of splitSections(text)) {
    if (!hasBody(section)) {
      continue
    }

    setIfMissing(known.fileByContent, getContentKey(section), file)
    setIfMissing(known.fileByHeadings, getHeadingsKey(section), file)
  }
}

// Leaves out sections the hub has word for word under the same headings. Sections that only
// look alike stay: choosing between two wordings is up to the user.
export function pickNewSections(text: string, known: KnownSections): NewSections {
  const kept: string[] = []
  const conflicts: SectionConflict[] = []
  let repeatedCount = 0
  let repeatedFile: string | undefined
  // Level of the nearest kept section below. Walking from the end shows whether a heading
  // still has something under it.
  let keptLevelBelow = 0

  for (const section of splitSections(text).reverse()) {
    const sameFile = known.fileByContent.get(getContentKey(section))
    const isRepeated = hasBody(section) && sameFile !== undefined
    const isKept = hasBody(section) && !isRepeated
    const hasKeptChildren = keptLevelBelow > section.level
    if (isRepeated) {
      repeatedCount += 1
      repeatedFile = sameFile
    }

    if (isKept) {
      kept.unshift(...getLines(section))
      const file = known.fileByHeadings.get(getHeadingsKey(section))
      const heading = section.headings.at(-1)
      if (file !== undefined && heading !== undefined) {
        conflicts.unshift({ heading, file })
      }
    } else if (hasKeptChildren && section.headingLine !== undefined) {
      kept.unshift(section.headingLine, '')
    }

    if (isKept || hasKeptChildren) {
      keptLevelBelow = section.level
    }
  }

  if (repeatedCount === 0) {
    return { text, repeatedCount, conflicts }
  }

  return { text: kept.join('\n').trim(), repeatedCount, conflicts, repeatedFile }
}

function splitSections(text: string): Section[] {
  const lines = text.split(/\r?\n/)
  const sections: Section[] = [{ headings: [], level: 0, bodyLines: [] }]
  let parents: { level: number; heading: string }[] = []
  let openFence: string | undefined

  for (const line of lines) {
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence !== undefined) {
      openFence = getNextFence(openFence, fence, line)
    }

    const marks = openFence === undefined ? /^(#{1,6})\s+\S/.exec(line)?.[1] : undefined
    if (marks === undefined) {
      sections.at(-1)?.bodyLines.push(line)
      continue
    }

    const level = marks.length
    const heading = line.slice(level).trim()
    parents = [...parents.filter((parent) => parent.level < level), { level, heading }]
    const headings = parents.map((parent) => parent.heading)
    sections.push({ headings, level, headingLine: line, bodyLines: [] })
  }

  return withoutTitle(sections)
}

// A fence closes with the same character, at least as many times, and nothing after it.
function getNextFence(open: string | undefined, fence: string, line: string): string | undefined {
  if (open === undefined) {
    return fence
  }

  const isClosing =
    fence[0] === open[0] && fence.length >= open.length && line.trim().length === fence.length
  return isClosing ? undefined : open
}

// "# Claude rules" and "# Codex rules" name the file, so they must not make equal sections differ.
function withoutTitle(sections: Section[]): Section[] {
  const topLevel = sections.filter((section) => section.level === 1)
  const isTitle = topLevel.length === 1 && sections[1]?.level === 1
  if (!isTitle) {
    return sections
  }

  return sections.map((section) => ({ ...section, headings: section.headings.slice(1) }))
}

function hasBody(section: Section): boolean {
  return section.bodyLines.some((line) => line.trim() !== '')
}

function getLines({ headingLine, bodyLines }: Section): string[] {
  return headingLine === undefined ? bodyLines : [headingLine, ...bodyLines]
}

function getHeadingsKey(section: Section): string {
  return section.headings.join('\n')
}

function getContentKey(section: Section): string {
  const body = section.bodyLines.map((line) => line.trimEnd()).join('\n')

  return `${getHeadingsKey(section)}\n\n${body.replace(/^\n+|\n+$/g, '')}`
}

function setIfMissing(map: Map<string, string>, key: string, value: string): void {
  if (!map.has(key)) {
    map.set(key, value)
  }
}
