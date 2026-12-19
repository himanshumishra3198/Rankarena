/**
 * What the ladder says, and which question each number answers.
 *
 * The page carried three different placings at once. The table ranked the
 * exam ladder; the personal card read `stats.globalRank`, a whole-platform
 * position over `users.rating`; the histogram counted a third population.
 * On production that read 34 rows, "#38 of 38", and a 1500 spike — each
 * computed correctly, none of them the same question, none of them labelled.
 *
 * So the rank, the denominator and the eligibility all come from one server
 * answer now, and everything here is about saying which figure is which.
 */

export type Period = 'all' | 'month' | 'week'

export const PERIODS: { k: Period; label: string }[] = [
  { k: 'all', label: 'Overall' },
  { k: 'month', label: 'This month' },
  { k: 'week', label: 'This week' },
]

export function isPeriod(v: string): v is Period {
  return v === 'all' || v === 'month' || v === 'week'
}

export interface LeaderEntry {
  rank: number
  id: string
  name: string
  rating: number
  /** The most recent settled contest on this ladder. Never a rank movement. */
  lastChange: number | null
  /** Movement inside the selected window; null on Overall, which has none. */
  periodChange: number | null
  contests: number
  bestRank: number | null
}

export interface LeaderPage {
  entries: LeaderEntry[]
  /** Rows matching the current search and rating floor. */
  total: number
  /** Everybody on the ladder, whatever the filters hide. */
  rankedTotal: number
  page: number
  pageSize: number
  offset: number
  pageCount: number
  exam?: string
  period?: Period
}

/** The caller's own placing, resolved by id on the server. */
export interface Placing {
  exam: string
  period: Period
  rated: boolean
  rank: number | null
  total: number
  rating: number | null
  contests: number
  page: number | null
  pageSize: number
}

/**
 * Which delta the table is showing, named for the window it covers.
 *
 * One column headed "Change" was showing the sum over the whole window —
 * which on Overall is a lifetime total — beside a personal card showing the
 * last contest's movement. On the audited account those were −100 and −50:
 * both correct, and indistinguishable.
 */
export function deltaColumn(period: Period): { label: string; title: string } {
  if (period === 'week') return { label: 'This week Δ', title: 'Rating gained or lost in the last 7 days' }
  if (period === 'month') return { label: 'This month Δ', title: 'Rating gained or lost in the last 30 days' }
  return { label: 'Last Δ', title: "Rating change from this aspirant's most recent rated contest" }
}

export function deltaOf(e: LeaderEntry, period: Period): number | null {
  return period === 'all' ? e.lastChange : e.periodChange
}

/** Zero is a real outcome — a median finish, or a one-person field. */
export function formatDelta(n: number | null): string {
  if (n === null) return '—'
  if (n === 0) return '±0'
  return `${n > 0 ? '+' : '−'}${Math.abs(n)}`
}

export function deltaClass(n: number | null): string {
  if (n === null || n === 0) return ''
  return n > 0 ? 'is-up' : 'is-down'
}

/** A placing is only meaningful beside the size of the field. */
export function rankLabel(rank: number | null, total: number): string {
  return rank === null ? 'Not rated' : `#${rank.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')}`
}

/**
 * Which of the six states the table is in.
 *
 * Told apart rather than collapsed, because "nobody is on this ladder" and
 * "your search matched nobody" and "nothing happened this week" want three
 * different sentences and three different ways out. The old page had one
 * message — "No rankings yet. Be the first to enter the arena." — which it
 * showed even when an all-time board existed behind a weekly filter.
 */
export type TableState =
  | 'loading'
  | 'error'
  /** Nobody has ever been rated on this ladder. */
  | 'ladder-empty'
  /** The ladder has people, but nobody was rated inside the window. */
  | 'period-empty'
  /** The ladder and window have people; the filters matched none of them. */
  | 'no-matches'
  | 'rows'

export function tableState(args: {
  loading: boolean
  failed: boolean
  data: LeaderPage | null
  period: Period
  filtered: boolean
}): TableState {
  if (args.loading) return 'loading'
  if (args.failed) return 'error'
  if (!args.data) return 'loading'
  if (args.data.total > 0) return 'rows'
  if (args.data.rankedTotal > 0) return 'no-matches'
  return args.period === 'all' ? 'ladder-empty' : 'period-empty'
}

/** Page numbers around the current one, gaps marked by null. */
export function pageWindow(page: number, count: number): (number | null)[] {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i + 1)
  const want = new Set([1, count, page, page - 1, page + 1])
  const sorted = [...want].filter(p => p >= 1 && p <= count).sort((a, b) => a - b)
  const out: (number | null)[] = []
  sorted.forEach((p, i) => { if (i > 0 && p - sorted[i - 1] > 1) out.push(null); out.push(p) })
  return out
}

export interface JumpPlan {
  /** Null when there is nowhere to jump to. */
  page: number | null
  /** Filters that would hide the row, and so have to be cleared first. */
  clears: ('search' | 'minRating')[]
  /** What to tell the reader, or null when the jump needs no explanation. */
  notice: string | null
}

/**
 * What "Find my rank" should do, given where the reader actually is.
 *
 * The old button multiplied `stats.globalRank` by the page size — a
 * whole-platform rank used as an index into an exam ladder, so it could land
 * on the wrong page or on no page at all. It also cleared the search without
 * saying so.
 *
 * Nothing here fabricates a position: an unrated reader is told why, and a
 * reader with no activity in the window is pointed at Overall rather than
 * given a rank they do not hold this week.
 */
export function planJump(
  placing: Placing | null,
  period: Period,
  filters: { search: string; minRating: number },
): JumpPlan {
  if (!placing) return { page: null, clears: [], notice: null }

  if (!placing.rated) {
    return {
      page: null,
      clears: [],
      notice: period === 'all'
        ? 'You are not rated on this ladder yet — sit a rated contest to take a place on it.'
        : 'You were not rated in this period. Switch to Overall to see your place.',
    }
  }

  const clears: ('search' | 'minRating')[] = []
  if (filters.search) clears.push('search')
  // A floor above your own rating would hide the very row being jumped to.
  if (filters.minRating > 0 && placing.rating !== null && placing.rating < filters.minRating) {
    clears.push('minRating')
  }

  const what = clears.length === 0 ? null
    : clears.length === 2 ? 'Cleared the search and the rating filter to show your row.'
    : clears[0] === 'search' ? 'Cleared the search to show your row.'
    : 'Cleared the rating filter — your rating is below it.'

  return { page: placing.page, clears, notice: what }
}
