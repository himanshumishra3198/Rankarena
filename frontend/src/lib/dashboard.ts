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


/* ────────────────────────────────────────────────────────────────────────
   The line under the greeting
   ──────────────────────────────────────────────────────────────────────── */

export interface GreetingContext {
  drill: { status: string; answeredCount: number; totalQuestions: number } | null
  /** Consecutive days with at least one answer, from /profile. */
  streak: number
  /** Days since the last day with any activity. Null when there has never been one. */
  daysSinceActive: number | null
  /** The contest the hero is about to offer, when there is one. */
  urgentContest: Contest | null
  /** Questions answered in the last seven days. */
  weekSolved: number
}

/**
 * One sentence of context, or none.
 *
 * The line this replaces was "Your next step, without the noise" on every
 * page load for every person — a tagline, which is a thing to put on a
 * landing page and not on a surface somebody opens every morning. Each
 * branch below is a fact about the reader taken from their own record; where
 * there is no fact worth stating the function returns null and the page
 * shows nothing, which is better than a motivational sentence that is true
 * of everybody.
 *
 * Ordered by what the reader most needs to know, which is not the same as
 * what is most flattering: a contest about to start outranks a streak,
 * because one is time-critical and the other is not.
 */
export function greetingLine(ctx: GreetingContext): string | null {
  const { drill, streak, daysSinceActive, urgentContest, weekSolved } = ctx

  // 1. Time-critical, and the only branch that is.
  if (urgentContest) return 'A rated contest is waiting — everything else can hold.'

  // 2. Today's training, in whichever state it is in.
  const done =
    !!drill && (drill.status === 'COMPLETED' || drill.answeredCount >= drill.totalQuestions)
  if (done) {
    return streak > 1
      ? `Today's drill is done — that's ${streak} days in a row.`
      : "Today's drill is done. Back tomorrow morning."
  }
  if (drill && drill.answeredCount > 0) {
    const left = drill.totalQuestions - drill.answeredCount
    return `You're ${drill.answeredCount} of ${drill.totalQuestions} through today's drill — ${left} to go.`
  }

  // 3. Back after a gap. Stated without reproach: the number is the fact,
  //    and "you haven't been here in a while" is a judgement.
  if (daysSinceActive !== null && daysSinceActive >= 3) {
    return `It's been ${daysSinceActive} days. Today's drill is ready when you are.`
  }

  // 4. A streak worth protecting.
  if (streak >= 2) return `${streak} days in a row. Today's drill keeps it going.`

  // 5. Something done this week, but no streak to speak of.
  if (weekSolved > 0) return `${weekSolved} question${weekSolved === 1 ? '' : 's'} answered this week.`

  // 6. Nothing on record at all.
  if (daysSinceActive === null) return 'Start with today\'s drill — it finds your level as you go.'

  return null
}

/** Days since the most recent day with any activity, from the heatmap. */
export function daysSinceActive(heatmap: Record<string, number>, now: number): number | null {
  const days = Object.keys(heatmap).filter(d => (heatmap[d] ?? 0) > 0).sort()
  const last = days[days.length - 1]
  if (!last) return null
  const today = new Date(now).toISOString().split('T')[0]
  const diff = Math.round(
    (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86_400_000,
  )
  return Math.max(0, diff)
}


/* ────────────────────────────────────────────────────────────────────────
   The contest slot, when nothing is scheduled
   ──────────────────────────────────────────────────────────────────────── */

export type ContestFallback =
  | { kind: 'REVIEW'; contest: Contest }
  | { kind: 'ARCHIVE'; count: number }
  | { kind: 'NONE' }

/**
 * What to offer when no contest is coming up.
 *
 * "Nothing scheduled right now" was accurate and useless — a dead end on a
 * page whose whole job is to name a next step. There are no virtual
 * contests in this product, so the honest alternatives are the reader's own
 * finished papers and the archive, in that order: reviewing a contest you
 * actually sat is worth more than browsing ones you did not.
 *
 * Nothing here invents an event. If there are no past contests at all, the
 * card says so and points at the problemset instead of inventing a reason
 * to click.
 */
export function selectContestFallback(contests: Contest[], now: number): ContestFallback {
  const past = contests
    .filter(c => contestPhase(c, now) === 'past')
    .sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime))

  // Sat and submitted: there is a result to read, which is the most useful
  // thing a finished contest can offer.
  const mine = past.find(c => c.hasSubmitted || c.myRank != null)
  if (mine) return { kind: 'REVIEW', contest: mine }

  if (past.length > 0) return { kind: 'ARCHIVE', count: past.length }
  return { kind: 'NONE' }
}


/* ────────────────────────────────────────────────────────────────────────
   Which rating and placing the homepage should show
   ──────────────────────────────────────────────────────────────────────── */

export interface Standing {
  rating: number
  rank: number | null
  total: number
  /** The exam this placing was earned in, or null for the platform-wide one. */
  exam: string | null
  rated: boolean
}

/**
 * The rating and rank to print, scoped to the exam the reader is training for.
 *
 * `/profile` returns two placings deliberately: a per-exam one, which its own
 * comment calls "the only ranking that means anything", and a platform-wide
 * one so the profile page can open with a single number. The homepage was
 * showing the platform-wide figure under the bare label "Global rank" —
 * directly beneath the reader's exam badge, on a page whose every other
 * element is scoped to that exam. An SSC CGL candidate was being placed
 * against CAT candidates and not told.
 *
 * Where an exam rating exists, both figures come from it and the label names
 * the exam. Where it does not, the platform-wide pair is used unchanged —
 * the two are never mixed, because a rank from one ladder beside a rating
 * from the other is worse than either.
 */
export function selectStanding(
  p: {
    user: { rating: number; preferredExam?: string | null }
    examRatings: { exam: string; rating: number; rated?: boolean; rank: number | null; total: number; contests: number }[]
    stats: { globalRank: number | null; totalRanked: number; totalContests: number }
  },
  exam: string | undefined,
): Standing {
  const want = exam ?? p.user.preferredExam ?? null
  const mine = want ? p.examRatings.find(r => r.exam === want) : null
  // Only when it was actually earned: a row with no contests behind it is
  // the default 1500 wearing an exam's name.
  if (mine && mine.contests > 0) {
    return { rating: mine.rating, rank: mine.rank, total: mine.total, exam: mine.exam, rated: true }
  }
  return {
    rating: p.user.rating,
    rank: p.stats.globalRank,
    total: p.stats.totalRanked,
    exam: null,
    rated: p.stats.totalContests > 0,
  }
}
