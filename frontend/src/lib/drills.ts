import type { Exam, Section, Difficulty, QuestionType } from './types'
import type { Language } from './language'
import type { AnswerKeyFields } from './answers'

/**
 * What the daily drill screens share.
 *
 * The API's shapes, as types, plus the handful of labels and format helpers
 * the card, the room, the summary and the analytics page all need. The
 * question itself deliberately reuses the platform's existing types —
 * `AnswerKeyFields`, `QuestionType`, `Section` — so a drill question renders
 * through the same `QuestionContent` and `AnswerInput` components a contest
 * and a mock test do, and a new answer format lands in all four at once.
 */

export type DrillStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'EXPIRED'
export type DrillResult = 'CORRECT' | 'INCORRECT' | 'SKIPPED'
export type SelectionReason =
  | 'WEAKNESS'
  | 'REVISION'
  | 'EXPLORATION'
  | 'PROGRESSION'
  | 'DIAGNOSTIC'
  | 'FILLER'

export interface MasteryLevel {
  level: number
  name: string
}

/** One concept today's drill is training, as the card lists it. */
export interface DrillFocus {
  conceptId: string
  label: string
  subject: Section
  reason: SelectionReason
  questions: number
  masteryScore: number | null
}

/** The dashboard card's figures. */
export interface DrillSummary {
  id: string
  exam: Exam
  drillDate: string
  status: DrillStatus
  language: Language
  totalQuestions: number
  answeredCount: number
  estimatedMinutes: number
  startedAt: string | null
  completedAt: string | null
  diagnostic: boolean
  focus: DrillFocus[]
  /** The pool could not fill the configured question count. */
  short: boolean
  /** The pool was exhausted and recently-seen questions were reused. */
  cooldownRelaxed: boolean
  streak: number
  longestStreak: number
  totalDrillsCompleted: number
  /** Questions per section, largest first. Empty on drills built before this existed. */
  spread?: { subject: string; questions: number }[]
}

export interface DrillTodayResponse {
  available: boolean
  reason?: 'DISABLED' | 'NO_QUESTIONS'
  exam: Exam
  drillDate: string
  drill: DrillSummary | null
}

/**
 * A drill question as the room receives it.
 *
 * The answer-key fields are present only once the question has been answered
 * — the server strips them, and the solution, from anything still to come. So
 * they are optional here, and the client must never assume them: `answered`
 * is the discriminator.
 */
export interface DrillQuestion extends AnswerKeyFields {
  id: string
  questionType: QuestionType
  exam?: Exam
  text: string
  imageUrl?: string | null
  optionA: string
  optionB: string
  optionC: string
  optionD: string
  subject: Section
  topic: string | null
  difficulty: Difficulty
  structuredData?: { statements: string[]; conclusions: string[] } | null
  passage?: {
    id: string
    title: string
    content: string
    type: 'TEXT' | 'TABLE'
    tableData?: { headers: string[]; rows: string[][] } | null
    translated?: boolean
  } | null
  /** Present once answered. */
  solution?: string | null
  /** Present before answering: whether an explanation is coming. */
  hasSolution?: boolean
  language?: Language
  translated?: boolean
  /** Only ever set on a type-in question, which drills do not use. */
  inputKind?: 'NUMERIC' | 'TEXT' | null
  /** Marks and negative marks do not exist in a drill — nothing is scored. */
  marks?: number
  negativeMarks?: number
}

export interface DrillAttempt {
  answer: unknown
  result: DrillResult
  timeTakenSeconds: number
  masteryDelta: number
  answeredAt?: string
}

/** Where the candidate stands on one concept, as the engine has it. */
export interface ConceptStanding {
  conceptId: string
  label: string
  subject: Section
  masteryScore: number
  level: MasteryLevel
  state: ConceptState
  stateLabel: string
  totalAttempts: number
  correctAttempts: number
  incorrectAttempts: number
}

/**
 * Why this question, in the candidate's terms.
 *
 * Written by the server from the stored record. `detail` is null whenever
 * there is no evidence worth citing — the client must render the headline
 * alone rather than filling the gap with something encouraging.
 */
export interface QuestionFocus {
  headline: string
  detail: string | null
}

export interface DrillRoomQuestion {
  position: number
  questionId: string
  selectionReason: SelectionReason
  conceptId: string
  conceptLabel: string
  difficulty: Difficulty
  availableLanguages: Language[]
  answered: boolean
  question: DrillQuestion
  concept: ConceptStanding
  focus: QuestionFocus
  bookmarked: boolean
  /** Admin-authored, and usually absent. Only ever present once answered. */
  tip: string | null
  /** What the engine did with the answer. Only ever present once answered. */
  outcomeNote: string | null
  attempt?: DrillAttempt
}

export interface DrillRoomResponse extends DrillSummary {
  language: Language
  /** Summed from the answers, so a drill left open does not accrue time. */
  answeredSeconds: number
  /** What the rest of the session holds, or null when it is finished. */
  nextUp: string | null
  questions: DrillRoomQuestion[]
}

export interface MasteryMovement {
  conceptId: string
  label: string
  subject: Section
  before: number
  after: number
  delta: number
  level: MasteryLevel
  difficultyChange: 'UP' | 'DOWN' | 'SAME'
  nextRevisionAt: string | null
}

export interface DrillCompletion {
  currentStreak: number
  longestStreak: number
  totalDrillsCompleted: number
  newAchievements: string[]
}

/** The response to one answer or skip. */
export interface SubmitResponse {
  duplicate: boolean
  result: DrillResult
  correct: boolean
  reveal: { correctOption: string | null; correctOptions: string[] | null }
  solution: string | null
  tip: string | null
  outcomeNote: string | null
  conceptState: { state: ConceptState; label: string }
  mastery: MasteryMovement
  answeredCount: number
  totalQuestions: number
  drillStatus: DrillStatus
  completion: DrillCompletion | null
  timeTakenSeconds: number
}

export interface DrillResultResponse {
  id: string
  exam: Exam
  drillDate: string
  status: DrillStatus
  language: Language
  totalQuestions: number
  answered: number
  correct: number
  wrong: number
  skipped: number
  accuracy: number
  /** Over the questions actually attempted — a skip is not a wrong answer. */
  accuracyAnswered: number | null
  attemptedCount: number
  totalSeconds: number
  averageSeconds: number
  diagnostic: boolean
  streak: number
  longestStreak: number
  totalDrillsCompleted: number
  masteryChanges: {
    conceptId: string
    label: string
    subject: Section
    delta: number
    correct: number
    total: number
    masteryScore: number | null
    level: MasteryLevel
  }[]
  needsPractice: {
    conceptId: string
    label: string
    subject: Section
    missed: number
    nextRevisionAt: string | null
  }[]
  /** Milestones this drill unlocked, by the date stamped on each badge. */
  achievementsEarned: {
    code: string
    label: string
    description: string
    icon: string
    unlockedAt: string
  }[]
  /** What the next drill will open with, forecast from the mastery rows. */
  nextFocus: {
    conceptId: string
    label: string
    subject: Section
    kind: 'REINFORCEMENT' | 'REVISION'
    masteryScore: number
  }[]
  questions: {
    position: number
    questionId: string
    conceptId: string
    conceptLabel: string
    selectionReason: SelectionReason
    difficulty: Difficulty
    availableLanguages: Language[]
    question: DrillQuestion
    attempt: DrillAttempt | null
  }[]
}

export interface DrillHistoryRow {
  id: string
  drillDate: string
  status: DrillStatus
  totalQuestions: number
  language: Language
  answered: number
  correct: number
  wrong: number
  skipped: number
  accuracy: number | null
  totalSeconds: number
  diagnostic: boolean
  focus: string[]
  completedAt: string | null
}

export interface DrillStatsResponse {
  exam: Exam
  streak: number
  longestStreak: number
  totalDrillsCompleted: number
  /**
   * Sessions by state. `totalDrillsCompleted` alone reads as "you have done
   * nothing" to somebody with two sessions open and neither finished.
   */
  sessions: { completed: number; inProgress: number; expired: number; notStarted: number }
  totalQuestionsAttempted: number
  totalCorrect: number
  totalSkipped: number
  bestAccuracy: number
  lastCompletedDate: string | null
  conceptsTouched: number
  conceptsMastered: number
  conceptsDue: number
  activity: Record<string, number>
  accuracyOverTime: { date: string; accuracy: number; questions: number }[]
  difficultyOverTime: { date: string; EASY: number; MEDIUM: number; HARD: number }[]
  subjectMastery: {
    subject: Section
    concepts: number
    averageMastery: number
    attempts: number
    accuracy: number | null
  }[]
  achievements: {
    code: string
    label: string
    description: string
    icon: string
    unlockedAt: string | null
  }[]
  masteryLevels: { level: number; name: string; min: number; max: number }[]
}

export type ConceptState = 'NEEDS_WORK' | 'DUE' | 'MASTERED' | 'NEW' | 'LEARNING'

export interface ConceptMastery {
  conceptId: string
  label: string
  subject: Section
  topic: string | null
  masteryScore: number
  level: MasteryLevel
  currentDifficulty?: Difficulty
  totalAttempts?: number
  correctAttempts?: number
  incorrectAttempts?: number
  skippedAttempts?: number
  consecutiveCorrect?: number
  consecutiveIncorrect?: number
  accuracy?: number | null
  avgTimeSeconds?: number
  lastAttemptedAt?: string | null
  nextRevisionAt?: string | null
  revisionStage?: number
  state: ConceptState
  questionsAvailable: number
}

export interface MasteryResponse {
  exam: Exam
  weakThreshold: number
  strongThreshold: number
  concepts: ConceptMastery[]
  unexplored: ConceptMastery[]
  masteryLevels: { level: number; name: string; min: number; max: number }[]
}

// ── Labels ─────────────────────────────────────────────────────────────────

/**
 * Why a question is in today's drill, in the candidate's own terms.
 *
 * The engine's category names are internal: "WEAKNESS" is accurate and reads
 * like an accusation. These are what the screens show.
 */
export const REASON_LABEL: Record<SelectionReason, string> = {
  DIAGNOSTIC: 'Finding your level',
  WEAKNESS: 'Weakness reinforcement',
  REVISION: 'Scheduled revision',
  PROGRESSION: 'Level-up challenge',
  EXPLORATION: 'New concept',
  FILLER: 'Extra practice',
}

export const REASON_COLOR: Record<SelectionReason, string> = {
  WEAKNESS: '#f87171',
  REVISION: '#60a5fa',
  EXPLORATION: '#a78bfa',
  PROGRESSION: '#34d399',
  DIAGNOSTIC: '#fbbf24',
  FILLER: '#94a3b8',
}

export const CONCEPT_STATE_LABEL: Record<ConceptState, string> = {
  NEEDS_WORK: 'Needs work',
  DUE: 'Due for revision',
  MASTERED: 'Mastered',
  LEARNING: 'Learning',
  NEW: 'Not started',
}

export const CONCEPT_STATE_COLOR: Record<ConceptState, string> = {
  NEEDS_WORK: '#f87171',
  DUE: '#fbbf24',
  MASTERED: '#34d399',
  LEARNING: '#60a5fa',
  NEW: '#697891',
}

/** The five bands, for a meter's colour. */
export function masteryColor(score: number): string {
  if (score >= 81) return '#34d399'
  if (score >= 61) return '#4ade80'
  if (score >= 41) return '#fbbf24'
  if (score >= 21) return '#fb923c'
  return '#f87171'
}

/** "+5", "-3", "0" — a mastery movement, signed. */
export function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n)
}

/** "10m 24s", the way the summary reads it. */
export function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rest = s % 60
  return rest ? `${m}m ${rest}s` : `${m}m`
}

/** "8 Dec", for a history row. */
export function drillDateLabel(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

/** "Today", "Yesterday", or the date. */
export function relativeDay(day: string, today: string): string {
  if (day === today) return 'Today'
  const yesterday = new Date(`${today}T00:00:00Z`)
  yesterday.setUTCDate(yesterday.getUTCDate() - 1)
  if (day === yesterday.toISOString().slice(0, 10)) return 'Yesterday'
  return drillDateLabel(day)
}

/**
 * Today, in the same timezone the server cuts the drill day in.
 *
 * The browser's own date is not good enough: a candidate in London at 8pm is
 * already on tomorrow's drill in IST, and a card that disagreed with the
 * server about which day it is would show "Today" against yesterday's drill.
 */
export function istToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

/** The verb on the card's button, and the route it leads to. */
/** The four things a session can be, once and for the whole app. */
export type DrillSessionState = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'EXPIRED'

export interface DrillCta {
  state: DrillSessionState
  label: string
  to: string
}

/**
 * One session state and one call to action, for every route that shows a drill.
 *
 * There were two derivations of this and they disagreed. The homepage read
 * `status`; this page read `answeredCount > 0`. A session opened and not yet
 * answered is `IN_PROGRESS` with zero answers — so the homepage offered
 * "Continue drill" while the drill page, two clicks away, offered "Start
 * today's drill" for the same session. The labels differed in wording and
 * casing as well, so even where they agreed they did not look like it.
 *
 * `status` wins, because it is the only one of the two that is a fact about
 * the session rather than an inference from its contents: a started drill
 * can legitimately hold no answers, and starting it again is not what the
 * candidate wants. The count is used for one thing only — deciding whether
 * an expired session has anything worth reading.
 */
export function drillCta(summary: DrillSummary | null): DrillCta | null {
  if (!summary) return null

  switch (summary.status) {
    case 'COMPLETED':
      return { state: 'COMPLETED', label: 'Review your drill', to: `/drills/${summary.id}/result` }

    case 'EXPIRED':
      // An expired drill with work in it is worth reading; an untouched one
      // is not, and today's session is what the candidate wants instead.
      return summary.answeredCount > 0
        ? { state: 'EXPIRED', label: 'Review your last drill', to: `/drills/${summary.id}/result` }
        : { state: 'EXPIRED', label: "Start today's drill", to: '/drills/today' }

    case 'IN_PROGRESS':
      return { state: 'IN_PROGRESS', label: 'Continue drill', to: `/drills/${summary.id}` }

    default:
      return { state: 'NOT_STARTED', label: "Start today's drill", to: `/drills/${summary.id}` }
  }
}
