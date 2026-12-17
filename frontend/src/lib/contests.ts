import { contestPhase, type Contest, type ContestPhase } from './types'

/**
 * Contest lifecycle, tab counts and the reader's own record.
 *
 * Everything the arena page decides lives here, because the audit's four P0s
 * were all decisions rather than data — and the data turned out to be right
 * in every case.
 *
 * "My Contests 5" against "Contests played 3" was not a disagreement: five
 * is the number of contests this account entered, three is the number that
 * settled with them in the field. The other two were registered and never
 * sat. Nothing on the page said so, so the page now carries a status per
 * row — `MISSED` — instead of two totals that look like a contradiction.
 *
 * "Best rank #1 / Best finish Top 100%" came from one contest with exactly
 * one participant. `rank / field` is a position, not a percentile, and at a
 * field of one it evaluates to 100% — which reads as an achievement and
 * means nothing at all. Rank is never shown here without its field size.
 */

export type ContestState =
  /** Scheduled, open to register, not registered. */
  | 'REG_OPEN'
  /** Scheduled and registered. */
  | 'REGISTERED'
  /** Running, not registered — joining and entering are the same request. */
  | 'LIVE_OPEN'
  /** Running, registered, nothing answered yet. */
  | 'LIVE_ENTER'
  /** Running, with work already saved on the server. */
  | 'LIVE_RESUME'
  /** Running, already submitted. */
  | 'LIVE_SUBMITTED'
  /** Finished and settled, with this reader's placing. */
  | 'RESULT'
  /** Finished, submitted, but no rating row written yet. */
  | 'PENDING'
  /** Finished, registered, never submitted. */
  | 'MISSED'
  /** Finished, never entered. */
  | 'ARCHIVE'

export interface ContestAction {
  state: ContestState
  phase: ContestPhase
  /** What this reader has done with this contest, in their own terms. */
  status: string
  label: string
  /** Where the action goes, or null when it is a request rather than a link. */
  to: string | null
  /** True for the one action that registers or enters; drives the filled button. */
  joins: boolean
}

/** Positive, negative and zero all read differently, and zero is common. */
export function ratingMove(oldRating: number, newRating: number): string {
  const delta = newRating - oldRating
  if (delta === 0) return `${newRating} · rating unchanged`
  return `${oldRating} → ${newRating} (${delta > 0 ? '+' : '−'}${Math.abs(delta)})`
}

/** A placing is only meaningful beside the size of the field it was won in. */
export function placing(rank: number, field: number | null | undefined): string {
  return field ? `#${rank} of ${field}` : `#${rank}`
}

function hasResult(c: Contest): boolean {
  return typeof c.myRank === 'number' && c.myRank > 0
}

/**
 * One state and one action per contest, from the server's own fields.
 *
 * Nothing here infers eligibility or timing locally beyond the phase, which
 * is the clock applied to `startTime` and `durationMinutes` — the same split
 * the list endpoint performs before it answers.
 */
export function contestAction(c: Contest, now = Date.now()): ContestAction {
  const phase = contestPhase(c, now)
  const joined = Boolean(c.hasJoined)
  const submitted = Boolean(c.hasSubmitted)

  if (phase === 'upcoming') {
    return joined
      ? { state: 'REGISTERED', phase, status: 'You are registered', label: 'View contest', to: `/contests/${c.id}`, joins: false }
      : { state: 'REG_OPEN', phase, status: 'Registration open', label: 'Register', to: null, joins: true }
  }

  if (phase === 'live') {
    if (submitted) {
      return { state: 'LIVE_SUBMITTED', phase, status: 'Submitted', label: 'View result', to: `/contests/${c.id}/result`, joins: false }
    }
    if (!joined) {
      return { state: 'LIVE_OPEN', phase, status: 'Running now', label: 'Enter contest', to: null, joins: true }
    }
    return c.hasDraft
      ? { state: 'LIVE_RESUME', phase, status: 'Attempt in progress', label: 'Resume contest', to: `/contests/${c.id}`, joins: false }
      : { state: 'LIVE_ENTER', phase, status: 'Registered · not started', label: 'Enter contest', to: `/contests/${c.id}`, joins: false }
  }

  // Past. A result only when one was actually written for this reader.
  if (hasResult(c)) {
    const move = c.myOldRating != null && c.myNewRating != null
      ? ` · ${ratingMove(c.myOldRating, c.myNewRating)}`
      : ''
    return {
      state: 'RESULT', phase,
      status: `${placing(c.myRank as number, c.myTotalParticipants)}${move}`,
      label: 'View results', to: `/contests/${c.id}/result`, joins: false,
    }
  }
  if (submitted) {
    // They did sit it, so their own paper is there to read; only the placing
    // is outstanding.
    return { state: 'PENDING', phase, status: 'Submitted · results pending', label: 'View your paper', to: `/contests/${c.id}/result`, joins: false }
  }
  /* Neither of the two below has a personal result, and both used to be sent
     to `/result` anyway — which answers "Not submitted yet" and stops. How a
     finished contest turned out is not private to the people who were in it,
     so they go to the standings. */
  if (joined) {
    // The honest half of "My Contests 5, played 3": registered, never sat.
    return { state: 'MISSED', phase, status: 'Registered · did not sit', label: 'View standings', to: `/contests/${c.id}/standings`, joins: false }
  }
  return { state: 'ARCHIVE', phase, status: 'Not entered', label: 'View standings', to: `/contests/${c.id}/standings`, joins: false }
}

/**
 * Where a contest's name leads.
 *
 * Not the room, once a contest is over. `/contests/:id` loads the room,
 * which asks for the paper and is refused without a participation row —
 * "You have not joined this contest" on a finished contest nobody can join,
 * because `/join` refuses anything past its end time. Worse for somebody who
 * did register and never sat it: the room opens in its `ended` phase and
 * submits an empty paper on arrival.
 *
 * A finished contest has standings, so that is what its name opens.
 */
export function contestHref(c: Contest, now = Date.now()): string {
  return contestPhase(c, now) === 'past'
    ? `/contests/${c.id}/standings`
    : `/contests/${c.id}`
}

export type Tab = 'upcoming' | 'live' | 'past' | 'mine'
export const TABS: Tab[] = ['upcoming', 'live', 'past', 'mine']

export function isTab(v: string): v is Tab {
  return (TABS as string[]).includes(v)
}

export type Buckets = Record<Tab, Contest[]>

/**
 * Split the catalogue by phase, with `mine` as a cross-section rather than a
 * fourth phase — a contest the reader entered is still upcoming, live or
 * past, and appears under both.
 *
 * Deduplicated by id on the way in: the list endpoint answers in two arrays
 * and a contest that ran out of time while still marked SCHEDULED is moved
 * between them, so the page must not depend on that split staying disjoint.
 */
export function bucket(contests: Contest[], now = Date.now()): Buckets {
  const seen = new Set<string>()
  const unique = contests.filter(c => (seen.has(c.id) ? false : (seen.add(c.id), true)))
  return {
    upcoming: unique.filter(c => contestPhase(c, now) === 'upcoming'),
    live: unique.filter(c => contestPhase(c, now) === 'live'),
    past: unique.filter(c => contestPhase(c, now) === 'past'),
    mine: unique.filter(c => c.hasJoined),
  }
}

export function countsOf(b: Buckets): Record<Tab, number> {
  return { upcoming: b.upcoming.length, live: b.live.length, past: b.past.length, mine: b.mine.length }
}

/**
 * Which tab opens, when the reader has not said.
 *
 * An explicit choice always wins, including an explicit empty one — landing
 * on Upcoming after clicking Upcoming is the correct answer. Otherwise the
 * page opens on something populated rather than on an empty list above
 * seven finished contests.
 */
export function defaultTab(counts: Record<Tab, number>, explicit: Tab | null): Tab {
  if (explicit) return explicit
  if (counts.live > 0) return 'live'
  if (counts.upcoming > 0) return 'upcoming'
  if (counts.past > 0) return 'past'
  return 'upcoming'
}

/**
 * The one contest worth a card above the catalogue.
 *
 * Something running beats something scheduled, and among equals the one the
 * reader has already entered beats one they have not. Null when the arena is
 * quiet — the page shows a compact empty state rather than inventing an event.
 */
export function nextEvent(b: Buckets): Contest | null {
  const byStart = (xs: Contest[]) =>
    [...xs].sort((a, b2) => +new Date(a.startTime) - +new Date(b2.startTime))
  const live = byStart(b.live)
  if (live.length > 0) return live.find(c => c.hasJoined) ?? live[0]
  const up = byStart(b.upcoming)
  return up.find(c => c.hasJoined) ?? up[0] ?? null
}

export interface RatingRow {
  rank: number
  totalParticipants: number
  oldRating: number
  newRating: number
  /** The ladder this row belongs to; rows predate the column's default. */
  exam?: string
}

export interface ExamRating { exam: string; rating: number; contests: number }

export interface ArenaStats {
  /** Rated finishes — contests that settled with this reader in the field. */
  rated: number
  rating: number | null
  peak: number | null
  /** The examination this reading belongs to, or null for the whole platform. */
  exam: string | null
}

/**
 * The three compact metrics.
 *
 * "Best rank" and "Best finish" are deliberately absent. Both came from one
 * contest with a single participant, where the best possible rank is also
 * the only possible rank and `rank / field` is 100% by construction. The
 * placing still appears — on the contest it belongs to, next to its field
 * size, where it can be read for what it is.
 */
export function arenaStats(
  history: RatingRow[],
  currentRating: number | null,
  /** Per-examination ladders from /profile. */
  examRatings: ExamRating[] = [],
  /** The examination in view, or 'ALL'. */
  exam: string | 'ALL' = 'ALL',
): ArenaStats {
  /* Ratings are per examination: `computeContestRatings` writes to the
     ladder of the contest's own exam, and a CAT result never moves an SSC
     rating. The page showed `user.rating` — the whole-platform display
     figure — under the label "Contest rating" no matter which examination
     was selected, so choosing CAT left an SSC number on screen. */
  if (exam !== 'ALL') {
    const ladder = examRatings.find(r => r.exam === exam)
    const own = history.filter(h => h.exam === exam)
    return {
      rated: own.length,
      rating: ladder?.rating ?? null,
      peak: own.length > 0 ? Math.max(...own.map(h => h.newRating)) : ladder?.rating ?? null,
      exam,
    }
  }
  return {
    rated: history.length,
    rating: currentRating,
    peak: history.length > 0 ? Math.max(...history.map(h => h.newRating)) : currentRating,
    exam: null,
  }
}

export type SortKey = 'soon' | 'recent' | 'participants'

/**
 * Catalogue order, per tab.
 *
 * "Starting soon" means forward in time for anything pending and most recent
 * first for anything finished — a finished contest has no soon.
 */
export function sortContests(xs: Contest[], sort: SortKey, tab: Tab, now = Date.now()): Contest[] {
  const out = [...xs]
  const start = (c: Contest) => +new Date(c.startTime)
  if (sort === 'participants') {
    out.sort((a, b) => (b._count?.participations ?? 0) - (a._count?.participations ?? 0) || start(b) - start(a))
    return out
  }
  if (sort === 'recent') {
    out.sort((a, b) => start(b) - start(a))
    return out
  }
  /* My contests spans all three phases at once, so a single direction is
     wrong for it: ascending buried the most recent finished contest under
     every older one, and descending would push a contest starting tomorrow
     below one from August. Grouped by phase instead — what is running, then
     what is next, then what happened most recently. */
  if (tab === 'mine') {
    const group = (c: Contest) => ({ live: 0, upcoming: 1, past: 2 })[contestPhase(c, now)]
    out.sort((a, b) => {
      const ga = group(a), gb = group(b)
      if (ga !== gb) return ga - gb
      // Pending things run forward in time, finished things backward.
      return ga === 1 ? start(a) - start(b) : start(b) - start(a)
    })
    return out
  }
  out.sort((a, b) => (tab === 'past' ? start(b) - start(a) : start(a) - start(b)))
  return out
}

/**
 * How many people a contest row should claim, and what to call them.
 *
 * Registrations and ranked finishers are different populations and the row
 * printed one number for both: SSC CGL Contest 1 shows eight participants
 * and ranks two, because six registered and never submitted. Before a
 * contest is over only registrations exist; afterwards the ranked field is
 * the one a placing is measured against, so that is the one named.
 */
export function fieldLabel(c: Contest, now = Date.now()): string {
  const registered = c._count?.participations ?? 0
  if (contestPhase(c, now) !== 'past') {
    return `${registered.toLocaleString('en-IN')} registered`
  }
  const ranked = c.rankedCount ?? 0
  const word = `${ranked.toLocaleString('en-IN')} ranked`
  // Only worth both numbers when they actually disagree.
  return ranked === registered ? word : `${word} of ${registered.toLocaleString('en-IN')} registered`
}
