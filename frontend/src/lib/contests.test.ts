import { describe, it, expect } from 'vitest'
import {
  arenaStats, bucket, contestAction, contestHref, countsOf, defaultTab,
  fieldLabel, nextEvent, placing, ratingMove, sortContests,
  type ExamRating, type RatingRow,
} from './contests'
import type { Contest } from './types'

const HOUR = 3600_000
const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)

function contest(over: Partial<Contest> & { id: string }): Contest {
  return {
    title: over.id,
    startTime: new Date(NOW + HOUR * 24).toISOString(),
    durationMinutes: 60,
    negativeMarks: 0.5,
    sectionLimits: null,
    status: 'SCHEDULED',
    ...over,
  }
}

const upcoming = (o: Partial<Contest> & { id: string }) =>
  contest({ startTime: new Date(NOW + HOUR * 24).toISOString(), ...o })
const live = (o: Partial<Contest> & { id: string }) =>
  contest({ startTime: new Date(NOW - HOUR * 0.25).toISOString(), durationMinutes: 60, ...o })
const past = (o: Partial<Contest> & { id: string }) =>
  contest({ startTime: new Date(NOW - HOUR * 48).toISOString(), status: 'ENDED', ...o })

describe('contestAction — the lifecycle', () => {
  it('offers registration on a scheduled contest nobody has joined', () => {
    const a = contestAction(upcoming({ id: 'a' }), NOW)
    expect(a.state).toBe('REG_OPEN')
    expect(a.label).toBe('Register')
    expect(a.joins).toBe(true)
    expect(a.to).toBeNull()
  })

  it('confirms registration rather than offering it twice', () => {
    const a = contestAction(upcoming({ id: 'a', hasJoined: true }), NOW)
    expect(a.state).toBe('REGISTERED')
    expect(a.status).toBe('You are registered')
    expect(a.joins).toBe(false)
  })

  it('lets an unregistered reader enter a running contest', () => {
    const a = contestAction(live({ id: 'a' }), NOW)
    expect(a.state).toBe('LIVE_OPEN')
    expect(a.label).toBe('Enter contest')
    expect(a.joins).toBe(true)
  })

  it('says Enter when registered with nothing saved', () => {
    const a = contestAction(live({ id: 'a', hasJoined: true }), NOW)
    expect(a.state).toBe('LIVE_ENTER')
    expect(a.label).toBe('Enter contest')
    expect(a.to).toBe('/contests/a')
  })

  it('says Resume once work exists on the server', () => {
    const a = contestAction(live({ id: 'a', hasJoined: true, hasDraft: true }), NOW)
    expect(a.state).toBe('LIVE_RESUME')
    expect(a.label).toBe('Resume contest')
    expect(a.status).toBe('Attempt in progress')
  })

  it('does not offer a running contest back to someone who submitted it', () => {
    const a = contestAction(live({ id: 'a', hasJoined: true, hasSubmitted: true }), NOW)
    expect(a.state).toBe('LIVE_SUBMITTED')
    expect(a.joins).toBe(false)
    expect(a.to).toBe('/contests/a/result')
  })

  it('shows a settled result with its field size', () => {
    const a = contestAction(past({
      id: 'a', hasJoined: true, hasSubmitted: true,
      myRank: 2, myTotalParticipants: 2, myOldRating: 1450, myNewRating: 1400,
    }), NOW)
    expect(a.state).toBe('RESULT')
    expect(a.status).toBe('#2 of 2 · 1450 → 1400 (−50)')
  })

  it('never invents a rank for a contest that has not settled', () => {
    const a = contestAction(past({ id: 'a', hasJoined: true, hasSubmitted: true }), NOW)
    expect(a.state).toBe('PENDING')
    expect(a.status).toBe('Submitted · results pending')
    expect(a.status).not.toMatch(/#/)
  })

  it('distinguishes registered-and-never-sat from played', () => {
    const a = contestAction(past({ id: 'a', hasJoined: true }), NOW)
    expect(a.state).toBe('MISSED')
    expect(a.status).toBe('Registered · did not sit')
  })

  it('offers standings on a finished contest nobody here entered', () => {
    const a = contestAction(past({ id: 'a' }), NOW)
    expect(a.state).toBe('ARCHIVE')
    expect(a.status).toBe('Not entered')
    expect(a.joins).toBe(false)
  })

  it('gives exactly one joining action per contest, and only before submission', () => {
    const all = [
      upcoming({ id: '1' }), upcoming({ id: '2', hasJoined: true }),
      live({ id: '3' }), live({ id: '4', hasJoined: true }),
      live({ id: '5', hasJoined: true, hasDraft: true }),
      live({ id: '6', hasJoined: true, hasSubmitted: true }),
      past({ id: '7', hasJoined: true, hasSubmitted: true, myRank: 1, myTotalParticipants: 3 }),
      past({ id: '8' }),
    ]
    const joining = all.map(c => contestAction(c, NOW)).filter(a => a.joins)
    expect(joining.map(a => a.state)).toEqual(['REG_OPEN', 'LIVE_OPEN'])
  })
})

describe('rating language', () => {
  it('reports a zero delta as unchanged rather than as a change', () => {
    // Production: one contest with a single participant moved 1500 to 1500.
    expect(ratingMove(1500, 1500)).toBe('1500 · rating unchanged')
  })

  it('uses a real minus sign for a loss and a plus for a gain', () => {
    expect(ratingMove(1450, 1400)).toBe('1450 → 1400 (−50)')
    expect(ratingMove(1500, 1550)).toBe('1500 → 1550 (+50)')
  })

  it('never shows a rank without the size of the field', () => {
    expect(placing(1, 1)).toBe('#1 of 1')
    expect(placing(2, 2)).toBe('#2 of 2')
  })

  it('falls back to the bare rank only when no field size was returned', () => {
    expect(placing(3, null)).toBe('#3')
  })
})

describe('arenaStats', () => {
  const history: RatingRow[] = [
    { rank: 1, totalParticipants: 1, oldRating: 1500, newRating: 1500 },
    { rank: 2, totalParticipants: 2, oldRating: 1500, newRating: 1450 },
    { rank: 2, totalParticipants: 2, oldRating: 1450, newRating: 1400 },
  ]

  it('counts rated finishes, which is not the same as contests entered', () => {
    // The audited account: five participation rows, three rated finishes.
    expect(arenaStats(history, 1400).rated).toBe(3)
  })

  it('takes peak from the rating history', () => {
    expect(arenaStats(history, 1400).peak).toBe(1500)
  })

  it('falls back to the current rating when nothing has settled yet', () => {
    expect(arenaStats([], 1500)).toEqual({ rated: 0, rating: 1500, peak: 1500, exam: null })
  })

  it('publishes no percentile — rank over field size is not one', () => {
    // "Best finish Top 100%" was round(1/1 * 100) on a one-person field.
    const keys = Object.keys(arenaStats(history, 1400))
    expect(keys).toEqual(['rated', 'rating', 'peak', 'exam'])
    expect(keys).not.toContain('bestFinish')
    expect(keys).not.toContain('bestRank')
  })
})

describe('buckets and tabs', () => {
  const list = [
    upcoming({ id: 'u1' }), upcoming({ id: 'u2', hasJoined: true }),
    live({ id: 'l1', hasJoined: true }),
    past({ id: 'p1' }), past({ id: 'p2', hasJoined: true }),
  ]

  it('drops a contest returned in both arrays', () => {
    const b = bucket([...list, upcoming({ id: 'u1' })], NOW)
    expect(countsOf(b)).toEqual({ upcoming: 2, live: 1, past: 2, mine: 3 })
  })

  it('counts mine as a cross-section, not a fourth phase', () => {
    const b = bucket(list, NOW)
    expect(b.mine.map(c => c.id)).toEqual(['u2', 'l1', 'p2'])
  })

  it('opens on something populated when the arena is quiet', () => {
    expect(defaultTab({ upcoming: 0, live: 0, past: 7, mine: 5 }, null)).toBe('past')
  })

  it('prefers live, then upcoming, then past', () => {
    expect(defaultTab({ upcoming: 2, live: 1, past: 7, mine: 0 }, null)).toBe('live')
    expect(defaultTab({ upcoming: 2, live: 0, past: 7, mine: 0 }, null)).toBe('upcoming')
  })

  it('never overrides an explicit choice, including an empty one', () => {
    expect(defaultTab({ upcoming: 0, live: 0, past: 7, mine: 5 }, 'upcoming')).toBe('upcoming')
    expect(defaultTab({ upcoming: 0, live: 0, past: 0, mine: 0 }, 'mine')).toBe('mine')
  })
})

describe('nextEvent', () => {
  it('is null when nothing is running or scheduled', () => {
    expect(nextEvent(bucket([past({ id: 'p' })], NOW))).toBeNull()
  })

  it('prefers a running contest over a scheduled one', () => {
    const b = bucket([upcoming({ id: 'u' }), live({ id: 'l' })], NOW)
    expect(nextEvent(b)?.id).toBe('l')
  })

  it('prefers the one the reader has entered among equals', () => {
    const b = bucket([
      live({ id: 'l1', startTime: new Date(NOW - HOUR * 0.5).toISOString() }),
      live({ id: 'l2', startTime: new Date(NOW - HOUR * 0.4).toISOString(), hasJoined: true }),
    ], NOW)
    expect(nextEvent(b)?.id).toBe('l2')
  })

  it('takes the soonest upcoming when nothing is live', () => {
    const b = bucket([
      upcoming({ id: 'far', startTime: new Date(NOW + HOUR * 72).toISOString() }),
      upcoming({ id: 'near', startTime: new Date(NOW + HOUR * 5).toISOString() }),
    ], NOW)
    expect(nextEvent(b)?.id).toBe('near')
  })
})

describe('sortContests', () => {
  const a = upcoming({ id: 'a', startTime: new Date(NOW + HOUR * 10).toISOString(), _count: { participations: 2 } })
  const b = upcoming({ id: 'b', startTime: new Date(NOW + HOUR * 2).toISOString(), _count: { participations: 9 } })

  it('runs forward in time for anything pending', () => {
    expect(sortContests([a, b], 'soon', 'upcoming').map(c => c.id)).toEqual(['b', 'a'])
  })

  it('runs backward for finished contests, where "soon" has no meaning', () => {
    expect(sortContests([b, a], 'soon', 'past').map(c => c.id)).toEqual(['a', 'b'])
  })

  it('orders by the crowd only when the crowd was asked for', () => {
    expect(sortContests([a, b], 'participants', 'upcoming').map(c => c.id)).toEqual(['b', 'a'])
  })

  it('does not mutate its input', () => {
    const input = [a, b]
    sortContests(input, 'recent', 'past')
    expect(input.map(c => c.id)).toEqual(['a', 'b'])
  })
})

describe('arenaStats, scoped to one examination', () => {
  const ladders: ExamRating[] = [
    { exam: 'SSC_CGL', rating: 1400, contests: 3 },
    { exam: 'CAT', rating: 1620, contests: 1 },
  ]
  const history: RatingRow[] = [
    { rank: 2, totalParticipants: 2, oldRating: 1450, newRating: 1400, exam: 'SSC_CGL' },
    { rank: 1, totalParticipants: 1, oldRating: 1500, newRating: 1500, exam: 'SSC_CGL' },
    { rank: 3, totalParticipants: 9, oldRating: 1600, newRating: 1620, exam: 'CAT' },
  ]

  it('shows the selected examination rating, not the platform figure', () => {
    // A CAT result never moves an SSC rating, so an SSC number under a CAT
    // selection describes a ladder nobody is looking at.
    expect(arenaStats(history, 1400, ladders, 'CAT').rating).toBe(1620)
    expect(arenaStats(history, 1400, ladders, 'SSC_CGL').rating).toBe(1400)
  })

  it('counts only the contests on that ladder', () => {
    expect(arenaStats(history, 1400, ladders, 'CAT').rated).toBe(1)
    expect(arenaStats(history, 1400, ladders, 'SSC_CGL').rated).toBe(2)
  })

  it('takes peak from that ladder too', () => {
    expect(arenaStats(history, 1400, ladders, 'CAT').peak).toBe(1620)
    expect(arenaStats(history, 1400, ladders, 'SSC_CGL').peak).toBe(1500)
  })

  it('names the scope it is reporting', () => {
    expect(arenaStats(history, 1400, ladders, 'CAT').exam).toBe('CAT')
    expect(arenaStats(history, 1400, ladders, 'ALL').exam).toBeNull()
  })

  it('reports no rating rather than another exam\u2019s when the ladder is empty', () => {
    expect(arenaStats(history, 1400, ladders, 'SSC_CHSL').rating).toBeNull()
  })
})

describe('contestHref', () => {
  it('opens the room for a contest that can still be sat', () => {
    expect(contestHref(upcoming({ id: 'a' }), NOW)).toBe('/contests/a')
    expect(contestHref(live({ id: 'b' }), NOW)).toBe('/contests/b')
  })

  it('opens standings for a finished contest, not the room', () => {
    // The room asks for the paper and is refused without a participation
    // row — "You have not joined this contest" on a contest nobody can join.
    expect(contestHref(past({ id: 'c' }), NOW)).toBe('/contests/c/standings')
  })

  it('does so even for somebody who registered and never sat it', () => {
    // Worse for them: the room opens in its ended phase and submits.
    expect(contestHref(past({ id: 'd', hasJoined: true }), NOW)).toBe('/contests/d/standings')
  })
})

describe('past actions point somewhere that answers', () => {
  it('sends a non-participant to standings, never to a personal result', () => {
    expect(contestAction(past({ id: 'a' }), NOW).to).toBe('/contests/a/standings')
  })

  it('sends a registered absentee to standings', () => {
    expect(contestAction(past({ id: 'a', hasJoined: true }), NOW).to).toBe('/contests/a/standings')
  })

  it('keeps the personal result for people who actually submitted', () => {
    const settled = contestAction(past({
      id: 'a', hasJoined: true, hasSubmitted: true, myRank: 1, myTotalParticipants: 4,
    }), NOW)
    expect(settled.to).toBe('/contests/a/result')
    const pending = contestAction(past({ id: 'b', hasJoined: true, hasSubmitted: true }), NOW)
    expect(pending.to).toBe('/contests/b/result')
  })
})

describe('fieldLabel — registrations are not ranked finishers', () => {
  it('counts registrations before a contest has run', () => {
    expect(fieldLabel(upcoming({ id: 'a', _count: { participations: 8 } }), NOW)).toBe('8 registered')
  })

  it('names both populations once a contest has run and they differ', () => {
    // SSC CGL Contest 1: eight registered, two ranked.
    expect(fieldLabel(past({ id: 'a', _count: { participations: 8 }, rankedCount: 2 }), NOW))
      .toBe('2 ranked of 8 registered')
  })

  it('says it once when everybody who registered was ranked', () => {
    expect(fieldLabel(past({ id: 'a', _count: { participations: 3 }, rankedCount: 3 }), NOW))
      .toBe('3 ranked')
  })

  it('handles a contest nobody entered', () => {
    expect(fieldLabel(past({ id: 'a', _count: { participations: 0 }, rankedCount: 0 }), NOW))
      .toBe('0 ranked')
  })
})

describe('My contests ordering', () => {
  const mine = [
    past({ id: 'old', startTime: new Date(NOW - HOUR * 900).toISOString(), hasJoined: true }),
    past({ id: 'recent', startTime: new Date(NOW - HOUR * 30).toISOString(), hasJoined: true }),
    upcoming({ id: 'soon', startTime: new Date(NOW + HOUR * 5).toISOString(), hasJoined: true }),
    live({ id: 'now', hasJoined: true }),
  ]

  it('puts what is running first, then what is next, then what just finished', () => {
    expect(sortContests(mine, 'soon', 'mine', NOW).map(c => c.id))
      .toEqual(['now', 'soon', 'recent', 'old'])
  })

  it('opens on the most recent completed contest when nothing is active', () => {
    const finished = mine.filter(c => c.id === 'old' || c.id === 'recent')
    expect(sortContests(finished, 'soon', 'mine', NOW)[0].id).toBe('recent')
  })

  it('still honours an explicit sort, which ignores the phase grouping', () => {
    // "Newest" is start time descending, so a contest starting in five hours
    // comes before one that started fifteen minutes ago. The grouping is the
    // default's behaviour, not a rule the other sorts have to obey.
    expect(sortContests(mine, 'recent', 'mine', NOW).map(c => c.id))
      .toEqual(['soon', 'now', 'recent', 'old'])
  })
})
