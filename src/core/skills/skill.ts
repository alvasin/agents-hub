export type SkillOrigin =
  { kind: 'local' } | { kind: 'builtin' } | { kind: 'remote'; source: string }

export interface Skill {
  name: string
  dir: string
  origin: SkillOrigin
  description?: string
}

export interface SkillRoot {
  dir: string
  origin: SkillOrigin
}
