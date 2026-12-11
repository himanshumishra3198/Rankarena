/**
 * Types and copy for Intelligent Upsolving.
 *
 * Mirrors what `backend/src/routes/recovery.ts` sends. Kept apart from
 * `drills.ts` because the two features answer different questions even
 * though they share a room's worth of markup: a drill asks what to practise
 * next, a recovery session asks what went wrong on one particular paper.
 */

export type RecoverySourceType = 'CONTEST' | 'MOCK'
export type RecoveryItemKind = 'RETRY' | 'TRANSFER'
export type RecoveryReason = 'INCORRECT' | 'SKIPPED' | 'SLOW_CORRECT' | 'REPEATED'
export type RecoveryStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'EXPIRED'
export type DrillResult = 'CORRECT' | 'INCORRECT' | 'SKIPPED'

/** Why this question is in the session, said to the candidate. */
export const REASON_LABEL: Record<RecoveryReason, string> = {
  INCORRECT: 'You answered this one wrongly',
  SKIPPED: 'You left this one blank',
  SLOW_CORRECT: 'You got this right, but it cost you time',
  REPEATED: 'You missed this concept more than once',
}

/** What each kind of item is actually for. */
export const KIND_LABEL: Record<RecoveryItemKind, string> = {
  RETRY: 'The question from your paper',
  TRANSFER: 'A question you have not seen',
}

export const KIND_NOTE: Record<RecoveryItemKind, string> = {
  RETRY: 'Work it through again, then read the explanation. This one does not change your mastery — you have already seen it.',
  TRANSFER: 'Same concept, new question. This is the one that counts.',
}

export interface RecoveryQuestion {
  questionId: string
  questionType: string
  subject: string
  topic: string | null
  difficulty: 'EASY' | 'MEDIUM' | 'HARD'
  text: string
  imageUrl: string | null
  optionA: string
  optionB: string
  optionC: string
  optionD: string
  structuredData?: unknown
  passage?: { id: string; title: string; content: string; tableData?: unknown } | null
  /** Present only once the item has been answered. */
  correctOption?: string | null
  answerConfig?: unknown
  solution?: string | null
  hasSolution?: boolean
}

export interface RecoveryItem {
  id: string
  position: number
  kind: RecoveryItemKind
  reason: RecoveryReason
  conceptId: string
  conceptLabel: string
  originQuestionId: string | null
  difficulty: 'EASY' | 'MEDIUM' | 'HARD'
  answered: boolean
  result: DrillResult | null
  yourAnswer: unknown
  timeTakenSeconds: number | null
  masteryDelta: number | null
  gone: boolean
  question: RecoveryQuestion | null
}

export interface UncoveredOpportunity {
  questionId: string
  conceptId: string
  conceptLabel: string
  reason: RecoveryReason
  why: string
}

export interface GenerationPlan {
  opportunitiesFound: number
  opportunitiesUsed: number
  recoverableMarks: number
  uncovered: UncoveredOpportunity[]
  bySubject: { subject: string; opportunities: number }[]
}

export interface RecoverySession {
  id: string
  exam: string
  sourceType: RecoverySourceType
  sourceId: string
  status: RecoveryStatus
  language: 'EN' | 'HI'
  itemCount: number
  recoverableMarks: number
  plan: GenerationPlan | null
  startedAt: string | null
  completedAt: string | null
  answered: number
  items: RecoveryItem[]
}

export interface MasteryMovement {
  conceptId: string
  label: string
  subject: string
  before: number
  after: number
  delta: number
  level: string
}

export interface SubmitRecoveryResponse {
  duplicate: boolean
  kind: RecoveryItemKind
  result: DrillResult
  correct: boolean
  reveal: { correctOption: string | null; answerConfig: unknown }
  solution: string | null
  mastery: MasteryMovement | null
  masteryWithheldBecause: string | null
  answered: number
  total: number
  finished: boolean
}

export interface RecoveryResultResponse extends RecoverySession {
  summary: {
    retriesAnswered: number
    retriesCorrect: number
    transfersAnswered: number
    transfersCorrect: number
    conceptsRecovered: number
    concepts: { conceptId: string; label: string; attempted: number; correct: number; delta: number }[]
  }
}

/** What the result page says about a session, in one line. */
export function recoveryHeadline(s: RecoveryResultResponse['summary']): string {
  if (s.transfersAnswered === 0) return 'No new questions answered yet.'
  if (s.transfersCorrect === s.transfersAnswered) {
    return s.transfersAnswered === 1
      ? 'You got the new question right.'
      : `You got all ${s.transfersAnswered} new questions right.`
  }
  if (s.transfersCorrect === 0) {
    return 'None of the new questions came out right — these concepts need more work.'
  }
  return `${s.transfersCorrect} of ${s.transfersAnswered} new questions came out right.`
}

export function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n)
}
