import { describe, expect, it } from 'vitest'
import { attemptAction, rankMocks, weakestSubject, type SubjectAccuracy } from './mocks'
import type { MockTestListItem } from './types'
import type { MockDraft } from './mockDrafts'

function mock(over: Partial<MockTestListItem> & { id: string; title: string }): MockTestListItem {
  return {
    subject: 'QUANT', questionCount: 25, durationMinutes: 15, negativeMarks: 0.5,
    difficulty: 'MEDIUM', difficultyMix: { EASY: 0, MEDIUM: 25, HARD: 0 },
    attemptCount: 0, attempted: false, lastScore: null, lastTotal: null,
    ...over,
  } as MockTestListItem
}
const draft = (mockTestId: string, answered = 7): MockDraft =>
  ({ mockTestId, answered, currentIdx: answered, timeLeft: 400, savedAt: Date.now(), paused: true })

/**
 * The catalogue had two different meanings of "recommended" — a sort that
 * ranked by other people's popularity, and a section that ranked by the
 * reader's weakest subject. These are the rules of the single ranking that
 * replaced them.
 */
describe('weakest subject', () => {
  const stats: SubjectAccuracy[] = [
    { subject: 'QUANT', correct: 3, wrong: 15 },     // 17%
    { subject: 'REASONING', correct: 9, wrong: 9 },  // 50%
    { subject: 'ENGLISH', correct: 1, wrong: 1 },    // 50% but only 2 answered
  ]

  it('picks the lowest accuracy with enough evidence behind it', () => {
    expect(weakestSubject(stats)?.subject).toBe('QUANT')
  })

  it('ignores a subject with too few answers to judge', () => {
    const thin: SubjectAccuracy[] = [{ subject: 'ENGLISH', correct: 0, wrong: 2 }]
    expect(weakestSubject(thin)).toBeNull()
  })

  it('reports the sample size, so the reason can quote it', () => {
    expect(weakestSubject(stats)).toMatchObject({ answered: 18 })
  })

  it('says nothing when there is no record at all', () => {
    expect(weakestSubject([])).toBeNull()
  })
})

describe('attempt action', () => {
  it('resumes an unfinished sitting', () => {
    const a = attemptAction(mock({ id: 'm', title: 'T' }), draft('m', 9))
    expect(a).toMatchObject({ state: 'IN_PROGRESS', label: 'Resume' })
    expect(a.status).toMatch(/9 of 25/)
  })

  it('reviews a submitted attempt, and names the figure a score', () => {
    const a = attemptAction(
      mock({ id: 'm', title: 'T', attempted: true, lastScore: 11, lastTotal: 25 }),
      undefined,
    )
    expect(a).toMatchObject({ state: 'COMPLETED', label: 'Review' })
    expect(a.status).toBe('Your score 11/25 · 44%')
  })

  it('starts an untouched paper', () => {
    expect(attemptAction(mock({ id: 'm', title: 'T' }), undefined)).toMatchObject({
      state: 'NOT_STARTED', status: 'Not attempted', label: 'Start test',
    })
  })

  it('never reads global participation', () => {
    // A paper 900 people have sat, that this reader has not, is still "not
    // attempted" — the two counts answer different questions.
    const a = attemptAction(mock({ id: 'm', title: 'T', attemptCount: 900 }), undefined)
    expect(a.status).toBe('Not attempted')
  })
})

describe('ranking the catalogue', () => {
  const stats: SubjectAccuracy[] = [
    { subject: 'QUANT', correct: 3, wrong: 15 },
    { subject: 'REASONING', correct: 14, wrong: 4 },
  ]
  const catalogue = [
    mock({ id: 'r1', title: 'Reasoning 1', subject: 'REASONING', attemptCount: 90 }),
    mock({ id: 'q1', title: 'Quant 1', subject: 'QUANT', attemptCount: 2 }),
    mock({ id: 'q2', title: 'Quant 2', subject: 'QUANT', attemptCount: 1, attempted: true, lastScore: 9, lastTotal: 25 }),
  ]

  it('puts the weakest subject first, not the most popular paper', () => {
    const { items, recommendedId } = rankMocks(catalogue, 'recommended', stats, [])
    expect(items[0].id).toBe('q1')
    expect(recommendedId).toBe('q1')
  })

  it('gives a reason made of the reader’s own numbers', () => {
    const { reason } = rankMocks(catalogue, 'recommended', stats, [])
    expect(reason).toBe('17% accuracy in Quantitative Aptitude across 18 answered.')
  })

  it('pins the paper in place rather than copying it', () => {
    const { items, recommendedId } = rankMocks(catalogue, 'recommended', stats, [])
    expect(items.filter(m => m.id === recommendedId)).toHaveLength(1)
    expect(items).toHaveLength(catalogue.length)
  })

  it('puts an unfinished sitting above even the weakest subject', () => {
    const { items, recommendedId, reason } = rankMocks(catalogue, 'recommended', stats, [draft('r1')])
    expect(items[0].id).toBe('r1')
    expect(recommendedId).toBe('r1')
    expect(reason).toMatch(/unfinished/)
  })

  it('pins nothing when there is no record to reason from', () => {
    const { recommendedId, reason } = rankMocks(catalogue, 'recommended', [], [])
    expect(recommendedId).toBeNull()
    expect(reason).toBeNull()
  })

  it('pins nothing when every paper in the weak subject is already sat', () => {
    const allSat = [
      mock({ id: 'q2', title: 'Quant 2', subject: 'QUANT', attempted: true, lastScore: 9, lastTotal: 25 }),
      mock({ id: 'r1', title: 'Reasoning 1', subject: 'REASONING' }),
    ]
    expect(rankMocks(allSat, 'recommended', stats, []).recommendedId).toBeNull()
  })

  it('is deterministic — same input, same order', () => {
    const a = rankMocks(catalogue, 'recommended', stats, []).items.map(m => m.id)
    const b = rankMocks(catalogue, 'recommended', stats, []).items.map(m => m.id)
    expect(a).toEqual(b)
  })

  it('leaves the other sorts alone and pins nothing', () => {
    for (const s of ['newest', 'difficulty', 'score', 'attempts'] as const) {
      const r = rankMocks(catalogue, s, stats, [])
      expect(r.recommendedId).toBeNull()
      expect(r.items).toHaveLength(catalogue.length)
    }
  })

  it('orders by the crowd only when the crowd is what was asked for', () => {
    expect(rankMocks(catalogue, 'attempts', stats, []).items[0].id).toBe('r1')
  })

  it('does not mutate the list it was given', () => {
    const before = catalogue.map(m => m.id)
    rankMocks(catalogue, 'recommended', stats, [])
    expect(catalogue.map(m => m.id)).toEqual(before)
  })
})
