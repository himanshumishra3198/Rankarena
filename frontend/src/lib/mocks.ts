import type { MockTestListItem } from './types'
import type { MockDraft } from './mockDrafts'
import { SUBJECT_LABEL } from './practice'

/**
 * Ordering and attempt state for the mock-test catalogue.
 *
 * Two things were wrong here and both were in this layer, not the backend.
 *
 * The page carried two different meanings of "recommended". The catalogue's
 * sort put unattempted papers first and then ordered them by how many other
 * people had sat them — crowd popularity, nothing to do with the reader —
 * while a separate section below ranked by the reader's weakest subject. A
 * candidate at 17% in Quant was therefore shown Reasoning first by the
 * sort, and Quant first by the section, on one screen.
 *
 * And the section drew from the same array as the catalogue with nothing
 * excluded, so its picks appeared twice on the page.
 *
 * There is one ranking now, it is the reader's, and the recommended paper
 * is a row in the catalogue rather than a copy of one.
 */

export type SortKey = 'recommended' | 'newest' | 'difficulty' | 'score' | 'attempts'

export interface SubjectAccuracy { subject: string; correct: number; wrong: number }

/**
 * The weakest subject, or null when there is not enough to say.
 *
 * Five answered questions is the floor: one wrong answer is not a weakness,
 * and a recommendation built on it would be a guess wearing a reason.
 */
export const MIN_ANSWERS_FOR_WEAKNESS = 5

export function weakestSubject(
  stats: SubjectAccuracy[],
): { subject: string; accuracy: number; answered: number } | null {
  const ranked = stats
    .map(s => ({ subject: s.subject, answered: s.correct + s.wrong, correct: s.correct }))
    .filter(s => s.answered >= MIN_ANSWERS_FOR_WEAKNESS)
    .map(s => ({ subject: s.subject, answered: s.answered, accuracy: s.correct / s.answered }))
    .sort((a, b) => a.accuracy - b.accuracy || a.subject.localeCompare(b.subject))
  return ranked[0] ?? null
}

export type AttemptState = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED'

export interface AttemptAction {
  state: AttemptState
  /** What the reader has done, in their own terms. */
  status: string
  label: string
  to: string
}

/**
 * One attempt state and one action, from real session state.
 *
 * A saved draft on this device means an unfinished sitting; a submitted
 * attempt means a result to read. Global participation never enters here —
 * how many other people sat a paper says nothing about what this reader
 * should do with it.
 */
export function attemptAction(m: MockTestListItem, draft: MockDraft | undefined): AttemptAction {
  if (draft) {
    return {
      state: 'IN_PROGRESS',
      status: `Paused · ${draft.answered} of ${m.questionCount} answered`,
      label: 'Resume',
      to: `/mocks/${m.id}`,
    }
  }
  if (m.attempted) {
    const pct = m.lastTotal ? Math.round(((m.lastScore ?? 0) / m.lastTotal) * 100) : null
    return {
      state: 'COMPLETED',
      // The score from the attempt row, named as a score. Accuracy is a
      // different figure and the API returns it separately.
      status: pct === null ? 'Completed' : `Your score ${m.lastScore}/${m.lastTotal} · ${pct}%`,
      label: 'Review',
      to: `/mocks/${m.id}/result`,
    }
  }
  return { state: 'NOT_STARTED', status: 'Not attempted', label: 'Start test', to: `/mocks/${m.id}` }
}

export interface Ranked {
  items: MockTestListItem[]
  /** The single pinned paper, already first in `items` — never a copy. */
  recommendedId: string | null
  /** Why, in the reader's own numbers. Null when nothing was pinned. */
  reason: string | null
}

const DIFF_ORDER: Record<string, number> = { EASY: 0, MEDIUM: 1, HARD: 2 }

/**
 * Order the catalogue, and pin at most one paper.
 *
 * Only `recommended` pins anything, and only a paper that survives the
 * reader's own filters — pinning a test the filters exclude would put a row
 * on screen that the count above it does not include.
 */
export function rankMocks(
  mocks: MockTestListItem[],
  sort: SortKey,
  stats: SubjectAccuracy[],
  drafts: MockDraft[],
): Ranked {
  const items = [...mocks]
  const draftFor = new Map(drafts.map(d => [d.mockTestId, d]))
  const pct = (m: MockTestListItem) =>
    m.attempted && m.lastTotal ? (m.lastScore ?? 0) / m.lastTotal : -1

  if (sort === 'newest') {
    // The API returns oldest-first.
    items.reverse()
    return { items, recommendedId: null, reason: null }
  }
  if (sort === 'difficulty') {
    items.sort((a, b) => (DIFF_ORDER[a.difficulty ?? ''] ?? 9) - (DIFF_ORDER[b.difficulty ?? ''] ?? 9))
    return { items, recommendedId: null, reason: null }
  }
  if (sort === 'score') {
    items.sort((a, b) => pct(b) - pct(a))
    return { items, recommendedId: null, reason: null }
  }
  if (sort === 'attempts') {
    // Explicitly the crowd's ordering, chosen on purpose rather than
    // delivered as "recommended".
    items.sort((a, b) => b.attemptCount - a.attemptCount)
    return { items, recommendedId: null, reason: null }
  }

  // ── Recommended ──────────────────────────────────────────────────────
  const weak = weakestSubject(stats)
  const score = (m: MockTestListItem) => {
    let s = 0
    if (draftFor.has(m.id)) s += 1000              // finish what is open
    if (weak && m.subject === weak.subject && !m.attempted) s += 500
    if (!m.attempted) s += 100
    return s
  }
  items.sort((a, b) =>
    score(b) - score(a) ||
    // Tie-breakers, documented: busier papers first, then title, so the
    // order is stable between loads rather than however the array arrived.
    b.attemptCount - a.attemptCount ||
    a.title.localeCompare(b.title),
  )

  const top = items[0]
  if (!top) return { items, recommendedId: null, reason: null }

  if (draftFor.has(top.id)) {
    return { items, recommendedId: top.id, reason: 'You have an unfinished sitting of this paper.' }
  }
  if (weak && top.subject === weak.subject && !top.attempted) {
    const label = SUBJECT_LABEL[weak.subject] ?? weak.subject
    return {
      items,
      recommendedId: top.id,
      reason: `${Math.round(weak.accuracy * 100)}% accuracy in ${label} across ${weak.answered} answered.`,
    }
  }
  // Nothing true to say: order by what is unsat, and pin nothing. A reason
  // the data cannot support is worse than no recommendation.
  return { items, recommendedId: null, reason: null }
}
