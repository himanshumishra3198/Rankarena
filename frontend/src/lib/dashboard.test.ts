import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PRIMARY_ACTION_RULES,
  nextContest,
  selectPractice,
  selectPrimaryAction,
  urgentContest,
  type DashboardState,
} from './dashboard'
import type { Contest, MockTestListItem } from './types'
import type { DrillSummary } from './drills'

/**
 * Which single action the dashboard proposes.
 *
 * This is the only real logic in the redesign, and the thing that would fail
 * silently: a wrong branch still renders a perfectly handsome card, just the
 * wrong one. The ordering below is the brief's, and these tests are what
 * stop it drifting.
 */

const NOW = Date.parse('2026-12-12T09:00:00.000Z')
const minutes = (n: number) => n * 60_000

function contest(over: Partial<Contest> & { id: string }): Contest {
  return {
    title: 'Weekly Contest', startTime: new Date(NOW + minutes(60)).toISOString(),
    durationMinutes: 60, status: 'SCHEDULED', questionCount: 25, hasJoined: false,
    ...over,
  } as Contest
}

function mock(over: Partial<MockTestListItem> & { id: string }): MockTestListItem {
  return {
    title: 'Sectional Test', subject: 'QUANT', questionCount: 25, durationMinutes: 15,
    attempted: false, attemptCount: 0, lastScore: null, lastTotal: null, difficulty: 'MEDIUM',
    ...over,
  } as MockTestListItem
}

function drill(over: Partial<DrillSummary> = {}): DrillSummary {
  return {
    id: 'drill-1', exam: 'SSC_CGL', drillDate: '2026-12-12', status: 'NOT_STARTED',
    language: 'EN', totalQuestions: 15, answeredCount: 0, estimatedMinutes: 12,
    startedAt: null, completedAt: null, diagnostic: false, focus: [],
    ...over,
  } as DrillSummary
}

const state = (over: Partial<DashboardState> = {}): DashboardState => ({
  contests: [], resumableMock: null, drill: null, ...over,
})

describe('the one primary action', () => {
  it('puts a running contest above everything else', () => {
    // It is the only thing on this page with a deadline.
    const live = contest({ id: 'c1', startTime: new Date(NOW - minutes(10)).toISOString() })
    const a = selectPrimaryAction(
      state({ contests: [live], resumableMock: { mock: mock({ id: 'm1' }), answered: 4 }, drill: drill() }),
      NOW,
    )
    expect(a.kind).toBe('ENTER_CONTEST')
    expect(a.entityId).toBe('c1')
  })

  it('does not nag about a contest that is still an hour away', () => {
    // Promoting it would displace the drill they could actually finish
    // meanwhile. It still appears, quietly, in the contest card.
    const a = selectPrimaryAction(state({ contests: [contest({ id: 'c1' })], drill: drill() }), NOW)
    expect(a.kind).toBe('START_DRILL')
  })

  it('promotes a contest once it is inside the window', () => {
    const soon = contest({ id: 'c1', startTime: new Date(NOW + minutes(5)).toISOString() })
    expect(selectPrimaryAction(state({ contests: [soon], drill: drill() }), NOW).kind).toBe('ENTER_CONTEST')
  })

  it('treats the window as configurable rather than baked in', () => {
    const soon = contest({ id: 'c1', startTime: new Date(NOW + minutes(30)).toISOString() })
    expect(urgentContest([soon], NOW)).toBeNull()
    expect(urgentContest([soon], NOW, { imminentMinutes: 45 })?.id).toBe('c1')
    expect(DEFAULT_PRIMARY_ACTION_RULES.imminentMinutes).toBe(10)
  })

  it('never offers a finished contest', () => {
    const over = contest({ id: 'c1', startTime: new Date(NOW - minutes(600)).toISOString() })
    expect(urgentContest([over], NOW)).toBeNull()
    expect(nextContest([over], NOW)).toBeNull()
  })

  it('finishes what was started before starting something new', () => {
    const a = selectPrimaryAction(
      state({ resumableMock: { mock: mock({ id: 'm1' }), answered: 7 }, drill: drill() }),
      NOW,
    )
    expect(a.kind).toBe('RESUME_MOCK')
    expect(a.entityId).toBe('m1')
  })

  it('resumes a half-finished drill rather than restarting it', () => {
    const a = selectPrimaryAction(
      state({ drill: drill({ status: 'IN_PROGRESS', answeredCount: 6 }) }),
      NOW,
    )
    expect(a.kind).toBe('RESUME_DRILL')
  })

  it('offers the review once the drill is done, not another drill', () => {
    const a = selectPrimaryAction(
      state({ drill: drill({ status: 'COMPLETED', answeredCount: 15 }) }),
      NOW,
    )
    expect(a.kind).toBe('REVIEW_DRILL')
  })

  it('admits there is nothing to do rather than inventing an errand', () => {
    expect(selectPrimaryAction(state(), NOW).kind).toBe('BROWSE')
    expect(selectPrimaryAction(state(), NOW).entityId).toBeNull()
  })

  it('does not treat an expired drill as something to start', () => {
    // The day rolled over with questions unanswered; offering it would open
    // a session that cannot accept an answer.
    expect(selectPrimaryAction(state({ drill: drill({ status: 'EXPIRED' }) }), NOW).kind).toBe('BROWSE')
  })

  it('counts a drill answered to the end as done even if the status lags', () => {
    // The status is written by the submit that finishes the drill, so a
    // response read just before that write shows IN_PROGRESS with nothing
    // left in it. Offering "Start today's drill" there would open a session
    // that cannot accept another answer.
    const a = selectPrimaryAction(
      state({ drill: drill({ status: 'IN_PROGRESS', answeredCount: 15, totalQuestions: 15 }) }),
      NOW,
    )
    expect(a.kind).toBe('REVIEW_DRILL')
  })
})

describe('the practice recommendation', () => {
  const mocks = [
    mock({ id: 'm1', subject: 'QUANT', title: 'Quant Sectional 4' }),
    mock({ id: 'm2', subject: 'ENGLISH' }),
    mock({ id: 'm3', subject: 'QUANT' }),
  ]
  const stats = { QUANT: { correct: 6, wrong: 29 }, ENGLISH: { correct: 30, wrong: 5 } }

  it('points at the weakest measured subject', () => {
    const pick = selectPractice(mocks, stats)
    expect(pick?.mock.subject).toBe('QUANT')
    expect(pick?.weakSubject).toBe('QUANT')
    expect(pick?.accuracy).toBe(17)
    expect(pick?.answered).toBe(35)
  })

  it('never recommends the paper the hero is already showing', () => {
    // The duplication the audit found: the same test appeared as both the
    // recommended practice and a recommendation below it.
    const pick = selectPractice(mocks, stats, ['m1'])
    expect(pick?.mock.id).not.toBe('m1')
  })

  it('deduplicates by id, not by title', () => {
    // Two papers may legitimately share a name.
    const twins = [mock({ id: 'a', title: 'Sectional Test 4' }), mock({ id: 'b', title: 'Sectional Test 4' })]
    expect(selectPractice(twins, {}, ['a'])?.mock.id).toBe('b')
  })

  it('does not call an unattempted subject weak', () => {
    // No evidence is not evidence of weakness. With nothing measured there
    // is still a paper to offer, but no diagnosis attached to it.
    const pick = selectPractice(mocks, { QUANT: { correct: 1, wrong: 1 } })
    expect(pick).not.toBeNull()
    expect(pick?.weakSubject).toBeNull()
    expect(pick?.accuracy).toBeNull()
  })

  it('never offers a paper already sat', () => {
    const sat = [mock({ id: 'm1', attempted: true })]
    expect(selectPractice(sat, stats)).toBeNull()
  })

  it('returns nothing rather than something irrelevant when the bank is empty', () => {
    expect(selectPractice([], stats)).toBeNull()
  })
})
