import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import SubjectTabs from '../components/mocks/SubjectTabs'
import MockRow from '../components/mocks/MockRow'
import MinimalFooter from '../components/MinimalFooter'
import type { SubjectAccuracy } from '../lib/mocks'
import FilterPanel, { DEFAULT_FILTERS, type Filters } from '../components/mocks/FilterPanel'
import { readDrafts, type MockDraft } from '../lib/mockDrafts'
import { rankMocks, type SortKey } from '../lib/mocks'
import { EXAM_KEYS, isSection, type Exam, type MockTestListItem } from '../lib/types'
import { examLabel } from '../components/ExamBadge'

const PAGE = 9

/**
 * The mock test catalogue.
 *
 * Open to guests: /mocks/public serves the same shape without the reader's
 * own scores, so somebody can see what they would be signing up for. The
 * card component does not branch on it — a guest simply has no attempt.
 *
 * Filtering and sorting happen on the client because the whole catalogue is
 * a few dozen rows. The shape is deliberately server-ready: subject, search
 * and page are already in the URL, so moving the work behind a query string
 * later is a change to where `visible` comes from and nothing else.
 */
export default function MockTests() {
  usePageMeta(
    'Mock Tests — RankArenas',
    'Subject-wise mock tests for SSC CGL and CAT — timed papers, accuracy tracking and ranking against other aspirants.',
  )

  const signedIn = Boolean(localStorage.getItem('token'))
  const [params, setParams] = useSearchParams()

  const [mocks, setMocks] = useState<MockTestListItem[]>([])
  const [subjectStats, setSubjectStats] = useState<SubjectAccuracy[]>([])
  const [drafts] = useState<MockDraft[]>(readDrafts)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  /** Bumped to re-run the fetch after a failure. */
  const [reloadKey, setReloadKey] = useState(0)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [shown, setShown] = useState(PAGE)

  // Subject and search live in the URL so a filtered view is a link.
  const rawSubject = (params.get('subject') ?? 'ALL').toUpperCase()
  // Any real section, not just SSC's four — otherwise ?subject=QA silently
  // became "ALL" and a CAT candidate could not filter to their own paper.
  const subject = isSection(rawSubject) ? rawSubject : 'ALL'
  const search = params.get('q') ?? ''
  /* The input is keyed on the committed search below, so a URL change
     remounts it with the new value. That replaces an effect which set
     state synchronously on every `search` change — a cascading render the
     React compiler rejects, for a value that is simply derived. */
  const [draft, setDraft] = useState(search)

  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS)
  // In the URL, not in state: the front page links straight to
  // /mocks?exam=CAT, and a filtered catalogue should be a shareable link
  // like the subject and the search already are.
  const rawExam = (params.get('exam') ?? 'ALL').toUpperCase()
  const examFilter: 'ALL' | Exam = (EXAM_KEYS as string[]).includes(rawExam)
    ? (rawExam as Exam)
    : 'ALL'
  const setExamFilter = (e: 'ALL' | Exam) => setUrl({ exam: e, subject: 'ALL' })

  // The exams with papers behind them, in a stable order.
  const exams = useMemo(
    () => EXAM_KEYS.filter(e => mocks.some(m => (m.exam ?? 'SSC_CGL') === e)),
    [mocks],
  )

  function setUrl(next: { subject?: string; q?: string; exam?: string }) {
    const merged = { subject, q: search, exam: params.get('exam') ?? 'ALL', ...next }
    const p = new URLSearchParams()
    if (merged.exam && merged.exam !== 'ALL') p.set('exam', merged.exam)
    if (merged.subject !== 'ALL') p.set('subject', merged.subject)
    if (merged.q) p.set('q', merged.q)
    setParams(p, { replace: true })
    setShown(PAGE)
  }

  useEffect(() => {
    let cancelled = false
    const calls: Promise<unknown>[] = [api.get(signedIn ? '/mocks' : '/mocks/public')]
    if (signedIn) calls.push(api.get('/profile'))
    calls.push(api.get('/contests'))

    Promise.allSettled(calls).then(results => {
      if (cancelled) return
      const [list, ...rest] = results
      if (list.status === 'fulfilled') setMocks((list.value as { data: MockTestListItem[] }).data ?? [])
      // Only the catalogue failing is a failed page: the profile call is
      // enrichment, and losing it costs a reason rather than the list.
      else setFailed(true)

      if (signedIn) {
        const prof = rest[0]
        if (prof?.status === 'fulfilled') {
          const raw = (prof.value as { data: { subjectStats?: Record<string, { correct: number; wrong: number }> } }).data
          setSubjectStats(Object.entries(raw.subjectStats ?? {}).map(([s, v]) => ({ subject: s, ...v })))
        }
      }
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [signedIn, reloadKey])

  /** Retry after a failed load, by re-running the effect. */
  function load() {
    setFailed(false)
    setLoading(true)
    setReloadKey(k => k + 1)
  }

  // Scoped to the chosen exam, so switching to CAT does not leave four SSC
  // tabs sitting above a CAT-only catalogue.
  const inExam = useMemo(
    () => examFilter === 'ALL' ? mocks : mocks.filter(m => (m.exam ?? 'SSC_CGL') === examFilter),
    [mocks, examFilter],
  )
  const counts = useMemo(() => {
    const c: Record<string, number> = {}
    for (const m of inExam) c[m.subject] = (c[m.subject] ?? 0) + 1
    return c
  }, [inExam])

  /**
   * The filtered catalogue, ranked once.
   *
   * The sort used to put unattempted papers first and then order them by
   * how many other people had sat them, while a separate section below
   * ranked by the reader's weakest subject — two different meanings of
   * "recommended" on one screen, and the section's picks appeared again in
   * the grid. `rankMocks` is now the only ranking, and the recommended
   * paper is a row in this list rather than a copy of one.
   */
  const ranked = useMemo(() => {
    const q = search.trim().toLowerCase()
    const matching = mocks.filter(m => {
      if (examFilter !== 'ALL' && (m.exam ?? 'SSC_CGL') !== examFilter) return false
      if (subject !== 'ALL' && m.subject !== subject) return false
      if (filters.difficulty !== 'all' && m.difficulty !== filters.difficulty) return false
      if (filters.status === 'new' && m.attempted) return false
      if (filters.status === 'attempted' && !m.attempted) return false
      if (q && !m.title.toLowerCase().includes(q) && !m.subject.toLowerCase().includes(q)) return false
      return true
    })
    // Ranked after filtering, so a pinned paper is always one the reader
    // can actually see — pinning an excluded test would put a row on screen
    // that the count above it does not include.
    return rankMocks(matching, filters.sort as SortKey, subjectStats, drafts)
  }, [mocks, subject, search, filters, examFilter, subjectStats, drafts])

  const visible = ranked.items

  const activeCount = [
    filters.difficulty !== 'all', filters.status !== 'all', filters.sort !== 'recommended',
  ].filter(Boolean).length

  // True when the chosen subject has no published tests at all, as opposed
  // to the filters having excluded every one of them.
  const subjectIsBare = mocks.length === 0
    || (subject !== 'ALL' && (counts[subject] ?? 0) === 0)

  function clearAll() {
    setFilters(DEFAULT_FILTERS)
    setParams(new URLSearchParams(), { replace: true })
    setShown(PAGE)
  }

  return (
    <div className="lp db-page">
      <LandingNav active="Mock Tests" />

      <main className="lp-shell mkx-page">
        {/* Compact heading and exam context. The marketing hero, the four
            platform statistics, the four subject cards that duplicated the
            subject bar, the separate recommendations block, the contest
            promotion and the closing call to action are all gone — this is
            a catalogue, and everything above it was keeping the catalogue
            off the screen. */}
        <header className="mkx-head">
          <div>
            <h1 className="mkx-title">Mock Tests</h1>
            <p className="mkx-sub">Practise exam-style questions at your own pace.</p>
          </div>
          {/* Rendered only when more than one examination actually has
              published papers, so it never offers an empty catalogue. */}
          {exams.length > 1 && (
            <div className="mkx-exam" role="group" aria-label="Examination">
              <button
                type="button"
                className={`mkx-exam-btn ${examFilter === 'ALL' ? 'is-on' : ''}`}
                aria-pressed={examFilter === 'ALL'}
                onClick={() => setExamFilter('ALL')}
              >
                All
              </button>
              {exams.map(e => (
                <button
                  key={e}
                  type="button"
                  className={`mkx-exam-btn ${examFilter === e ? 'is-on' : ''}`}
                  aria-pressed={examFilter === e}
                  onClick={() => setExamFilter(e)}
                >
                  {examLabel(e)}
                </button>
              ))}
            </div>
          )}
        </header>

        <SubjectTabs value={subject} counts={counts} onChange={s => setUrl({ subject: s })} />

        <div className="mkx-bar">
          <form
            className="mkx-search"
            onSubmit={e => { e.preventDefault(); setUrl({ q: draft.trim() }) }}
          >
            <label className="dq-sr" htmlFor="mkx-q">Search mock tests</label>
            <input
              key={search}
              id="mkx-q"
              className="mkx-search-input"
              type="search"
              placeholder="Search mock tests…"
              defaultValue={search}
              onChange={e => setDraft(e.target.value)}
              onBlur={() => setUrl({ q: draft.trim() })}
            />
          </form>
          <button type="button" className="mkx-filter-btn" onClick={() => setSheetOpen(true)}>
            Filters{activeCount > 0 && <span className="mkx-filter-n">{activeCount}</span>}
          </button>
          <label className="mkx-sort">
            <span className="dq-sr">Sort by</span>
            <select
              value={filters.sort}
              onChange={e => setFilters({ ...filters, sort: e.target.value as Filters['sort'] })}
            >
              <option value="recommended">Sort: Recommended</option>
              <option value="newest">Sort: Newest</option>
              <option value="difficulty">Sort: Difficulty</option>
              <option value="attempts">Sort: Most sat</option>
              {signedIn && <option value="score">Sort: My score</option>}
            </select>
          </label>
        </div>

        <p className="mkx-count">
          <span>{visible.length} test{visible.length === 1 ? '' : 's'}</span>
          {/* Said once, plainly, instead of a section promising a rank. */}
          <span className="mkx-count-note">Practice only — contest rating unaffected</span>
        </p>

        {loading ? (
          <ul className="mkx-list">
            {[0, 1, 2, 3].map(i => (
              <li key={i} className="mkx-row"><div className="db-skel" style={{ height: 62, width: '100%' }} /></li>
            ))}
          </ul>
        ) : failed ? (
          <div className="mkx-empty" role="status">
            <p className="mkx-empty-title">The catalogue could not be loaded.</p>
            <button className="lp-btn lp-btn-primary lp-btn-sm" onClick={() => void load()}>Try again</button>
          </div>
        ) : visible.length === 0 ? (
          <div className="mkx-empty" role="status">
            <p className="mkx-empty-title">
              {subjectIsBare ? 'No papers published for this selection yet.' : 'No test matches these filters.'}
            </p>
            <p className="mkx-empty-body">
              {subjectIsBare
                ? 'Papers appear here once they are published for this examination.'
                : 'Try a different subject, or clear what you have set.'}
            </p>
            {!subjectIsBare && (
              <button type="button" className="mkx-reset" onClick={clearAll}>Reset filters</button>
            )}
          </div>
        ) : (
          <>
            <ul className="mkx-list">
              {visible.slice(0, shown).map(m => (
                <MockRow
                  key={m.id}
                  m={m}
                  draft={drafts.find(d => d.mockTestId === m.id)}
                  recommended={m.id === ranked.recommendedId}
                  reason={m.id === ranked.recommendedId ? ranked.reason : null}
                />
              ))}
            </ul>
            {visible.length > shown && (
              <div className="mkx-more">
                <button type="button" className="mkx-more-btn" onClick={() => setShown(n => n + PAGE)}>
                  Load more tests <span aria-hidden="true">→</span>
                </button>
                <span className="mkx-more-n">Showing {Math.min(shown, visible.length)} of {visible.length}</span>
              </div>
            )}
          </>
        )}

        {sheetOpen && (
          <FilterPanel
            value={filters}
            open={sheetOpen}
            signedIn={signedIn}
            activeCount={activeCount}
            onChange={setFilters}
            onClose={() => setSheetOpen(false)}
          />
        )}
      </main>

      <MinimalFooter />
    </div>
  )
}
