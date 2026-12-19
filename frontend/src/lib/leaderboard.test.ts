import { describe, it, expect } from 'vitest'
import {
  deltaClass, deltaColumn, deltaOf, formatDelta, isPeriod, pageWindow,
  planJump, rankLabel, tableState,
  type LeaderEntry, type LeaderPage, type Placing,
} from './leaderboard'

function entry(over: Partial<LeaderEntry> = {}): LeaderEntry {
  return {
    rank: 1, id: 'u1', name: 'Aspirant', rating: 1500,
    lastChange: -50, periodChange: null, contests: 2, bestRank: 3, ...over,
  }
}

function page(over: Partial<LeaderPage> = {}): LeaderPage {
  return {
    entries: [], total: 0, rankedTotal: 0,
    page: 1, pageSize: 25, offset: 0, pageCount: 1, ...over,
  }
}

function placing(over: Partial<Placing> = {}): Placing {
  return {
    exam: 'SSC_CGL', period: 'all', rated: true, rank: 27, total: 30,
    rating: 1500, contests: 1, page: 2, pageSize: 25, ...over,
  }
}

describe('delta semantics — the −50 vs −100 problem', () => {
  it('shows the last contest on Overall, not a lifetime sum', () => {
    // Production: the card said −50 (last contest) and the table said −100
    // (every contest ever). Both correct, neither labelled.
    const e = entry({ lastChange: -50, periodChange: null })
    expect(deltaOf(e, 'all')).toBe(-50)
    expect(deltaColumn('all').label).toBe('Last Δ')
  })

  it('shows the window total on a period board, and names the window', () => {
    const e = entry({ lastChange: -50, periodChange: -100 })
    expect(deltaOf(e, 'month')).toBe(-100)
    expect(deltaColumn('month').label).toBe('This month Δ')
    expect(deltaOf(e, 'week')).toBe(-100)
    expect(deltaColumn('week').label).toBe('This week Δ')
  })

  it('never labels a rating change as a position change', () => {
    for (const p of ['all', 'month', 'week'] as const) {
      expect(deltaColumn(p).title).toMatch(/[Rr]ating/)
      expect(deltaColumn(p).title).not.toMatch(/rank|position/i)
    }
  })

  it('distinguishes an unchanged rating from an unknown one', () => {
    expect(formatDelta(0)).toBe('±0')
    expect(formatDelta(null)).toBe('—')
    expect(formatDelta(50)).toBe('+50')
    expect(formatDelta(-50)).toBe('−50')
  })

  it('colours only a real movement', () => {
    expect(deltaClass(0)).toBe('')
    expect(deltaClass(null)).toBe('')
    expect(deltaClass(12)).toBe('is-up')
    expect(deltaClass(-12)).toBe('is-down')
  })
})

describe('rankLabel', () => {
  it('never shows a rank without the size of the field', () => {
    expect(rankLabel(27, 30)).toBe('#27 of 30')
  })

  it('says Not rated rather than inventing a position', () => {
    expect(rankLabel(null, 30)).toBe('Not rated')
    expect(rankLabel(null, 0)).toBe('Not rated')
  })
})

describe('tableState — six states, not one message', () => {
  const base = { loading: false, failed: false, period: 'all' as const, filtered: false }

  it('reports loading and error before anything else', () => {
    expect(tableState({ ...base, loading: true, data: null })).toBe('loading')
    expect(tableState({ ...base, failed: true, data: null })).toBe('error')
  })

  it('shows rows when there are rows', () => {
    expect(tableState({ ...base, data: page({ total: 30, rankedTotal: 30 }) })).toBe('rows')
  })

  it('tells an empty ladder from a filtered-out one', () => {
    expect(tableState({ ...base, data: page({ total: 0, rankedTotal: 0 }) })).toBe('ladder-empty')
    expect(tableState({ ...base, data: page({ total: 0, rankedTotal: 30 }), filtered: true })).toBe('no-matches')
  })

  it('does not call a quiet week an empty ladder', () => {
    // The old page said "Be the first to enter the arena" on a weekly board
    // sitting above thirty all-time entries.
    expect(tableState({ ...base, period: 'week', data: page({ total: 0, rankedTotal: 0 }) }))
      .toBe('period-empty')
  })

  it('treats a missing payload as still loading, never as empty', () => {
    expect(tableState({ ...base, data: null })).toBe('loading')
  })
})

describe('planJump — Find my rank', () => {
  it('goes to the page the server resolved, by id', () => {
    const plan = planJump(placing(), 'all', { search: '', minRating: 0 })
    expect(plan.page).toBe(2)
    expect(plan.clears).toEqual([])
    expect(plan.notice).toBeNull()
  })

  it('explains itself rather than inventing a rank for an unrated reader', () => {
    const plan = planJump(placing({ rated: false, rank: null, page: null }), 'all', { search: '', minRating: 0 })
    expect(plan.page).toBeNull()
    expect(plan.notice).toMatch(/not rated on this ladder/i)
  })

  it('points at Overall when the reader was not rated in this period', () => {
    const plan = planJump(
      placing({ rated: false, rank: null, page: null, period: 'week' }), 'week',
      { search: '', minRating: 0 },
    )
    expect(plan.page).toBeNull()
    expect(plan.notice).toMatch(/Overall/)
  })

  it('clears a search that would hide the row, and says so', () => {
    const plan = planJump(placing(), 'all', { search: 'divya', minRating: 0 })
    expect(plan.clears).toEqual(['search'])
    expect(plan.notice).toMatch(/Cleared the search/)
  })

  it('clears a rating floor only when it sits above the reader', () => {
    expect(planJump(placing({ rating: 1500 }), 'all', { search: '', minRating: 1600 }).clears)
      .toEqual(['minRating'])
    // A floor they already clear hides nothing, so it stays.
    expect(planJump(placing({ rating: 1500 }), 'all', { search: '', minRating: 1400 }).clears)
      .toEqual([])
  })

  it('reports both when both are in the way', () => {
    const plan = planJump(placing({ rating: 1500 }), 'all', { search: 'x', minRating: 1900 })
    expect(plan.clears).toEqual(['search', 'minRating'])
    expect(plan.notice).toMatch(/search and the rating filter/)
  })

  it('does nothing at all before the placing has loaded', () => {
    expect(planJump(null, 'all', { search: '', minRating: 0 })).toEqual({ page: null, clears: [], notice: null })
  })
})

describe('pageWindow', () => {
  it('lists every page when they fit', () => {
    expect(pageWindow(1, 3)).toEqual([1, 2, 3])
  })

  it('marks the gaps when they do not', () => {
    expect(pageWindow(5, 20)).toEqual([1, null, 4, 5, 6, null, 20])
  })

  it('keeps the current page in view at either end', () => {
    expect(pageWindow(1, 20)).toEqual([1, 2, null, 20])
    expect(pageWindow(20, 20)).toEqual([1, null, 19, 20])
  })
})

describe('isPeriod', () => {
  it('accepts only the three real windows', () => {
    expect(isPeriod('all')).toBe(true)
    expect(isPeriod('week')).toBe(true)
    expect(isPeriod('month')).toBe(true)
    expect(isPeriod('year')).toBe(false)
    expect(isPeriod('')).toBe(false)
  })
})
