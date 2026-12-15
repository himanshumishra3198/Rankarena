/**
 * Types and copy for the skill tree.
 *
 * Mirrors `backend/src/routes/skillTree.ts`. The two things worth noticing
 * are `confidence` and `coverage`: a mastery score alone cannot say how much
 * evidence stands behind it, nor how much of a concept is still unmet, and
 * those are the facts the tree exists to add to the mastery list.
 */

export type ConceptState = 'NOT_ASSESSED' | 'LEARNING' | 'DEVELOPING' | 'PROFICIENT' | 'MASTERED'
export type Confidence = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH'

export const STATE_LABEL: Record<ConceptState, string> = {
  NOT_ASSESSED: 'Not assessed',
  LEARNING: 'Learning',
  DEVELOPING: 'Developing',
  PROFICIENT: 'Proficient',
  MASTERED: 'Mastered',
}

export const CONFIDENCE_LABEL: Record<Confidence, string> = {
  NONE: 'No evidence yet',
  LOW: 'Thin evidence',
  MEDIUM: 'Reasonable evidence',
  HIGH: 'Well established',
}

/** Said in full where there is room, because the word alone is not obvious. */
export const CONFIDENCE_NOTE: Record<Confidence, string> = {
  NONE: 'You have not been asked about this concept yet.',
  LOW: 'This score rests on very few questions, so treat it lightly.',
  MEDIUM: 'Enough questions to be a fair reading.',
  HIGH: 'Enough questions, recently enough, to rely on.',
}

export interface SkillNode {
  conceptId: string
  label: string
  subject: string
  topic: string | null
  masteryScore: number
  level: { level: number; name: string }
  attempts: number
  accuracy: number | null
  avgTimeSeconds: number
  lastAttemptedAt: string | null
  nextRevisionAt: string | null
  questionsAvailable: number
  questionsSeen: number
  byDifficulty: { EASY: number; MEDIUM: number; HARD: number }
  state: ConceptState
  confidence: Confidence
  coverage: number | null
  lowConfidenceMastery: boolean
  revisionDue: boolean
  nextStep: string | null
}

export interface SectionSummary {
  total: number
  assessed: number
  mastered: number
  revisionDue: number
  lowConfidence: number
  averageMastery: number | null
  questionsAvailable: number
  questionsSeen: number
}

/**
 * A curriculum grouping — "these belong to the same part of the syllabus".
 *
 * Emphatically not a prerequisite: nothing is gated, the order inside a
 * category carries no meaning, and the tree must never draw these edges as
 * dependencies. See `backend/src/lib/skilltree/curriculum.ts`.
 */
export interface LearningCategory {
  id: string
  label: string
  conceptIds: string[]
  summary: SectionSummary
}

export interface SkillTreeResponse {
  exam: string
  examLabel: string
  confidenceRules: { lowBelow: number; highAtOrAbove: number; staleAfterDays: number }
  masteryLevels: { level: number; name: string; min: number; max: number }[]
  overall: SectionSummary & { concepts: number }
  sections: {
    subject: string
    concepts: SkillNode[]
    categories: LearningCategory[]
    summary: SectionSummary
  }[]
}

/**
 * How healthy a leaf looks, from the engine's own state.
 *
 * Four bands and no numbers: an unassessed concept is neutral because
 * nothing has been measured — never a withered leaf, which would read as a
 * zero. Revision is deliberately not part of this: it is a separate signal
 * drawn as a ring, because "due" says nothing about how well a concept is
 * known.
 */
export type LeafTone = 'neutral' | 'early' | 'growing' | 'strong'

export function leafTone(n: SkillNode): LeafTone {
  if (n.attempts === 0 || n.state === 'NOT_ASSESSED') return 'neutral'
  if (n.state === 'MASTERED') return 'strong'
  if (n.state === 'PROFICIENT' || n.state === 'DEVELOPING') return 'growing'
  return 'early'
}

/** Where a node's "practise this" link goes. Reuses the problemset. */
export function practiceHref(n: SkillNode, difficulty?: 'EASY' | 'MEDIUM' | 'HARD'): string {
  const p = new URLSearchParams({ subject: n.subject })
  if (n.topic) p.set('topic', n.topic)
  if (difficulty) p.set('difficulty', difficulty)
  return `/practice?${p.toString()}`
}

export function relativeDay(iso: string | null): string | null {
  if (!iso) return null
  const days = Math.round((Date.now() - new Date(iso).getTime()) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 30) return `${days} days ago`
  const months = Math.round(days / 30)
  return months === 1 ? 'a month ago' : `${months} months ago`
}
