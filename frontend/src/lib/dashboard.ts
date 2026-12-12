import { contestPhase, type Contest, type MockTestListItem } from './types'
import type { DrillSummary } from './drills'

/**
 * What the dashboard should ask the candidate to do next.
 *
 * Pure, and the only place that decision is made. The old page offered five
 * shortcuts, a recommended mock, a drill, a challenge and a resume prompt all
 * at once, and a page that proposes five next steps has not answered the
 * question it exists to answer.
 *
 * The priority below is the brief's, in its order. Two rules hold throughout:
 *
 *   nothing starts itself   entering a rated contest or opening a paper is
 *                           always a click, never a redirect
 *   nothing is invented     every branch is reachable from real state, and
 *                           the last one admits there is nothing to do rather
 *                           than manufacturing an errand
 */

export type PrimaryActionKind =
  | 'ENTER_CONTEST'
  | 'RESUME_MOCK'
  | 'RESUME_DRILL'
  | 'START_DRILL'
  | 'REVIEW_DRILL'
  | 'BROWSE'

export interface PrimaryAction {
  kind: PrimaryActionKind
  /** The entity this action is about, so the rest of the page can avoid repeating it. */
  entityId: string | null
  contest?: Contest
  mock?: { mock: MockTestListItem; answered: number }
  drill?: DrillSummary
}

export interface DashboardState {
  /** Contests the candidate can see, live and upcoming mixed. */
  contests: Contest[]
  /** A half-finished mock, from the local draft store. */
  resumableMock: { mock: MockTestListItem; answered: number } | null
  /** Today's drill, or null when drills are unavailable for this exam. */
  drill: DrillSummary | null
}

export interface PrimaryActionRules {
  /**
   * How close a contest has to be before it outranks everything else.
   *
   * Configurable because it is a judgement: too wide and the dashboard nags
   * about a contest an hour away instead of the drill they could finish
   * meanwhile; too narrow and somebody misses the start.
   */
  imminentMinutes: number
}

export const DEFAULT_PRIMARY_ACTION_RULES: PrimaryActionRules = { imminentMinutes: 10 }

/**
 * The contest worth surfacing: one running now, else the next one starting
 * inside the window. A finished contest is never a next action.
 */
export function urgentContest(
  contests: Contest[],
  now: number,
  rules: PrimaryActionRules = DEFAULT_PRIMARY_ACTION_RULES,
): Contest | null {
  const live = contests.find(c => contestPhase(c, now) === 'live')
  if (live) return live
  const soon = contests
    .filter(c => contestPhase(c, now) === 'upcoming')
    .sort((a, b) => +new Date(a.startTime) - +new Date(b.startTime))[0]
  if (!soon) return null
  const minutesAway = (+new Date(soon.startTime) - now) / 60_000
  return minutesAway <= rules.imminentMinutes ? soon : null
}

/** The next contest to *mention*, whether or not it is imminent. */
export function nextContest(contests: Contest[], now: number): Contest | null {
  const live = contests.find(c => contestPhase(c, now) === 'live')
  const soon = contests
    .filter(c => contestPhase(c, now) === 'upcoming')
    .sort((a, b) => +new Date(a.startTime) - +new Date(b.startTime))[0]
  return live ?? soon ?? null
}

export function selectPrimaryAction(
  state: DashboardState,
  now: number = Date.now(),
  rules: PrimaryActionRules = DEFAULT_PRIMARY_ACTION_RULES,
): PrimaryAction {
  // 1. A rated contest running now, or about to. Nothing outranks it,
  //    because it is the only thing here with a deadline.
  const contest = urgentContest(state.contests, now, rules)
  if (contest) return { kind: 'ENTER_CONTEST', entityId: contest.id, contest }

  // 2. Something already begun. Finishing beats starting, and resuming must
  //    find the existing session rather than opening a second one.
  if (state.resumableMock) {
    return { kind: 'RESUME_MOCK', entityId: state.resumableMock.mock.id, mock: state.resumableMock }
  }

  const drill = state.drill
  /**
   * Answered to the end counts as done, whatever the status column says.
   *
   * The two can disagree — the status is written by the submit that
   * finishes the drill, and a client reading a response from just before
   * that write sees IN_PROGRESS on a drill with nothing left in it.
   * Trusting the status alone would offer "Start today's drill" on a
   * session that cannot accept another answer.
   */
  const drillDone =
    !!drill && (drill.status === 'COMPLETED' || drill.answeredCount >= drill.totalQuestions)

  if (drill && !drillDone && drill.status === 'IN_PROGRESS') {
    return { kind: 'RESUME_DRILL', entityId: drill.id, drill }
  }

  // 3. Today's drill, not yet begun.
  if (drill && !drillDone && drill.status !== 'EXPIRED') {
    return { kind: 'START_DRILL', entityId: drill.id, drill }
  }

  // 4. Today's training is done. Say so, and offer the review rather than
  //    pretending there is another session to sit.
  if (drill && drillDone) {
    return { kind: 'REVIEW_DRILL', entityId: drill.id, drill }
  }

  // 5. Nothing is eligible — no drill for this exam, no contest, nothing
  //    half-finished. An honest browse beats an invented errand.
  return { kind: 'BROWSE', entityId: null }
}

/**
 * One practice recommendation, and only one.
 *
 * `exclude` carries whatever the primary action is already about, which is
 * what stops the same paper being recommended twice on one screen — the
 * duplication the audit found. Deduplication is by entity id, not by title:
 * two papers can share a name.
 */
export function selectPractice(
  mocks: MockTestListItem[],
  subjectStats: Record<string, { correct: number; wrong: number }>,
  exclude: (string | null)[] = [],
): { mock: MockTestListItem; weakSubject: string | null; accuracy: number | null; answered: number } | null {
  const blocked = new Set(exclude.filter(Boolean) as string[])
  const fresh = mocks.filter(m => !m.attempted && !blocked.has(m.id))
  if (fresh.length === 0) return null

  /**
   * The weakest subject, but only among those with enough answers to mean
   * anything. A subject nobody has attempted is not weak — it is unmeasured,
   * and calling it weak would be the dashboard inventing a diagnosis.
   */
  const scored = Object.entries(subjectStats)
    .map(([subject, v]) => ({ subject, answered: v.correct + v.wrong, accuracy: v.correct / Math.max(v.correct + v.wrong, 1) }))
    .filter(s => s.answered >= 5)
    .sort((a, b) => a.accuracy - b.accuracy)

  const weak = scored[0] ?? null
  const inWeak = weak ? fresh.find(m => m.subject === weak.subject) : undefined

  return {
    mock: inWeak ?? fresh[0],
    weakSubject: inWeak ? weak!.subject : null,
    accuracy: inWeak ? Math.round(weak!.accuracy * 100) : null,
    answered: inWeak ? weak!.answered : 0,
  }
}
