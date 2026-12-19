export type SkillOrigin =
  { kind: 'local' } | { kind: 'builtin' } | { kind: 'remote'; source: string }

export interface SkillFolder {
  name: string
  dir: string
  description?: string
}

export interface Skill extends SkillFolder {
  origin: SkillOrigin
}

export interface SkillRoot {
  dir: string
  origin: SkillOrigin
}
