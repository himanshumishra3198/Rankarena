import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import MinimalFooter from '../components/MinimalFooter'
import LadderTable from '../components/leaderboard/LadderTable'
import RankStrip from '../components/leaderboard/RankStrip'
import RatingHelp from '../components/contests/RatingHelp'
import RatingDistribution, { type Bucket } from '../components/leaderboard/RatingDistribution'
import { TIERS } from '../lib/tiers'
import { examLabel } from '../components/ExamBadge'
import {
  PERIODS, isPeriod, pageWindow, planJump, tableState,
  type LeaderPage, type Period, type Placing,
} from '../lib/leaderboard'
import { EXAM_KEYS, type Exam } from '../lib/types'

const PAGE = 25
const BANDS = TIERS.map(t => `${t.min}:${t.max}`).join(',')
const RATING_BANDS = [0, 1200, 1400, 1600, 1900]

/**
 * The ladder.
 *
 * Everything on this page now describes one population: the candidates who
 * have actually been rated on the selected examination, inside the selected
 * window. That was the whole of the audit.
 *
 * Three numbers used to answer three different questions side by side — the
 * table ranked the exam ladder (34), the personal card read a whole-platform
 * placing over `users.rating` ("#38 of 38"), and the histogram counted a
 * third set. The ladder itself was wrong too: `user_ratings` was backfilled
 * from every account when per-exam ratings landed, so 28 of those 34 SSC
 * rows were seeded 1500s belonging to people who had never sat a contest.
 *
 * And three of the four secondary fetches — podium, histogram, neighbours —
 * omitted `exam` entirely, which is why selecting CAT left an SSC podium and
 * an SSC distribution above an empty CAT board.
 *
 * Every request from this page now carries exam and period, every response
 * is checked against the selection that is current when it lands, and the
 * personal strip reads the same endpoint the table is ranked by.
 */
export default function Leaderboard() {
  const signedIn = Boolean(localStorage.getItem('token'))
  const [params, setParams] = useSearchParams()
  const tableRef = useRef<HTMLDivElement | null>(null)

  const rawPeriod = params.get('period') ?? 'all'
  const period: Period = isPeriod(rawPeriod) ? rawPeriod : 'all'
  const minRating = Number(params.get('min')) || 0
  const rawExam = (params.get('exam') ?? 'SSC_CGL') as Exam
  const exam: Exam = EXAM_KEYS.includes(rawExam) ? rawExam : 'SSC_CGL'
  const search = params.get('q') ?? ''
  const page = Math.max(Number(params.get('page')) || 1, 1)

  usePageMeta(
    `${examLabel(exam)} Leaderboard — RankArenas`,
    'Rated SSC CGL and CAT rankings — one ladder per examination, with ratings, tiers and contest performance.',
  )

  /* The ladder, its placing and the histogram are each stored with the scope
     they were fetched for. Loading is then derived — `payload.key !== key` —
     rather than set at the top of an effect, which is both a cascading render
     the compiler rejects and the thing that let a stale response paint: a
     response for the previous exam simply never matches the current key. */
  const [payload, setPayload] = useState<{ key: string; data: LeaderPage | null; failed: boolean } | null>(null)
  const [mine, setMine] = useState<{ key: string; placing: Placing | null } | null>(null)
  const [distState, setDistState] = useState<{ key: string; dist: { total: number; buckets: Bucket[] } | null } | null>(null)
  const [meId, setMeId] = useState<string | null>(null)
  const [help, setHelp] = useState(false)
  const [showDist, setShowDist] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [draft, setDraft] = useState(search)

  function setUrl(next: Record<string, string>) {
    const merged: Record<string, string> = {
      period, min: String(minRating), q: search, page: '1', exam, ...next,
    }
    const p = new URLSearchParams()
    if (merged.exam && merged.exam !== 'SSC_CGL') p.set('exam', merged.exam)
    if (merged.period !== 'all') p.set('period', merged.period)
    if (merged.min && merged.min !== '0') p.set('min', merged.min)
    if (merged.q) p.set('q', merged.q)
    if (merged.page && merged.page !== '1') p.set('page', merged.page)
    setParams(p, { replace: true })
  }

  /**
   * Typing should not cost a request per keystroke.
   *
   * The committed value is re-read when the timer fires rather than captured
   * when it is scheduled. Find my rank clears the search and jumps in one
   * action; comparing against the `search` of the render that scheduled the
   * timer saw the old term, so 350ms later it committed an empty search —
   * and `setUrl` defaults the page back to 1, landing the reader on page 1
   * of the board they had just been sent to page 2 of.
   */
  useEffect(() => {
    const t = setTimeout(() => {
      const committed = new URLSearchParams(window.location.search).get('q') ?? ''
      if (draft.trim() === committed) return
      setUrl({ q: draft.trim() })
    }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft])

  const query = useMemo(() => {
    const p = new URLSearchParams({ limit: String(PAGE), page: String(page), period, exam })
    if (minRating > 0) p.set('minRating', String(minRating))
    if (search) p.set('q', search)
    return p.toString()
  }, [page, period, minRating, search, exam])

  const boardKey = `${query}|${reloadKey}`
  const scopeKey = `${exam}|${period}|${reloadKey}`
  const loading = payload?.key !== boardKey
  const data = payload?.key === boardKey ? payload.data : null
  const failed = payload?.key === boardKey ? payload.failed : false
  const placing = mine?.key === scopeKey ? mine.placing : null
  const dist = distState?.key === scopeKey ? distState.dist : null

  /**
   * The ladder itself.
   *
   * The response is dropped unless the exam and period it was asked for are
   * still the ones selected. Switching SSC → CAT → SSC quickly used to land
   * whichever request finished last, which is how an SSC board appeared
   * under a CAT heading.
   */
  useEffect(() => {
    let cancelled = false
    const want = `${exam}|${period}`
    api.get(`/ratings/leaderboard?${query}`)
      .then(r => {
        if (cancelled) return
        // The server echoes what it ranked. A response whose scope is no
        // longer the selected one is dropped rather than painted.
        const got = `${r.data?.exam ?? exam}|${r.data?.period ?? period}`
        setPayload({ key: boardKey, data: got === want ? r.data : null, failed: false })
      })
      .catch(() => { if (!cancelled) setPayload({ key: boardKey, data: null, failed: true }) })
    return () => { cancelled = true }
  }, [query, exam, period, boardKey])

  // The reader's own placing, on this ladder and in this window, resolved by
  // id on the server — the same computation the table is ranked by.
  useEffect(() => {
    if (!signedIn) return
    let cancelled = false
    const want = `${exam}|${period}`
    api.get(`/ratings/leaderboard/me?exam=${exam}&period=${period}&limit=${PAGE}`)
      .then(r => {
        if (cancelled) return
        const ok = `${r.data?.exam}|${r.data?.period}` === want
        setMine({ key: scopeKey, placing: ok ? r.data : null })
      })
      .catch(() => { if (!cancelled) setMine({ key: scopeKey, placing: null }) })
    return () => { cancelled = true }
  }, [signedIn, exam, period, scopeKey])

  // Identity for the "this row is you" highlight, by id and never by name.
  useEffect(() => {
    if (!signedIn) return
    let cancelled = false
    api.get('/profile')
      .then(r => { if (!cancelled) setMeId(r.data?.user?.id ?? null) })
      .catch(() => { if (!cancelled) setMeId(null) })
    return () => { cancelled = true }
  }, [signedIn])

  // Only fetched when opened, and scoped like everything else.
  useEffect(() => {
    if (!showDist) return
    let cancelled = false
    api.get(`/ratings/distribution?bands=${encodeURIComponent(BANDS)}&exam=${exam}&period=${period}`)
      .then(r => { if (!cancelled) setDistState({ key: scopeKey, dist: r.data }) })
      .catch(() => { if (!cancelled) setDistState({ key: scopeKey, dist: null }) })
    return () => { cancelled = true }
  }, [showDist, exam, period, scopeKey])

  /** Jump to the reader's own row, by id, clearing only what hides it. */
  const findMe = useCallback(() => {
    const plan = planJump(placing, period, { search, minRating })
    setNotice(plan.notice)
    if (plan.page === null) return
    const next: Record<string, string> = { page: String(plan.page) }
    if (plan.clears.includes('search')) { next.q = ''; setDraft('') }
    if (plan.clears.includes('minRating')) next.min = '0'
    setUrl(next)
    setHighlightId(meId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placing, period, search, minRating, meId])

  // Bring the found row into view once the page it is on has rendered.
  useEffect(() => {
    if (!highlightId) return
    const el = document.getElementById(`lbx-row-${highlightId}`)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    ;(el as HTMLElement).focus?.()
    const t = setTimeout(() => setHighlightId(null), 2600)
    return () => clearTimeout(t)
  }, [highlightId, data])

  const filtered = Boolean(search) || minRating > 0
  const state = tableState({ loading, failed, data, period, filtered })
  const firstRow = data ? data.offset + 1 : 0
  const lastRow = data ? Math.min(data.offset + data.pageSize, data.total) : 0
  const periodLabel = PERIODS.find(p => p.k === period)?.label ?? 'Overall'

  function clearFilters() {
    setDraft('')
    setUrl({ q: '', min: '0' })
  }

  return (
    <div className="lp db-page">
      <LandingNav active="Leaderboard" />

      <main className="lp-shell lbx-page">
        <header className="lbx-head">
          <div>
            <h1 className="lbx-title">Leaderboard</h1>
            <p className="lbx-sub">
              {examLabel(exam)}
              <span className="lbx-sep" aria-hidden="true">·</span>
              {data
                ? <>{data.rankedTotal.toLocaleString('en-IN')} ranked {data.rankedTotal === 1 ? 'aspirant' : 'aspirants'}</>
                : '…'}
              {period !== 'all' && <> in {periodLabel.toLowerCase()}</>}
            </p>
          </div>
          <div className="lbx-exam" role="group" aria-label="Examination">
            {EXAM_KEYS.map(e => (
              <button
                key={e}
                type="button"
                className={`lbx-exam-btn ${exam === e ? 'is-on' : ''}`}
                aria-pressed={exam === e}
                onClick={() => setUrl({ exam: e, page: '1' })}
              >
                {examLabel(e)}
              </button>
            ))}
          </div>
        </header>

        <RankStrip placing={placing} exam={exam} signedIn={signedIn} onHelp={() => setHelp(true)} />

        {notice && <p className="lbx-notice" role="status">{notice}</p>}

        <div className="lbx-controls" ref={tableRef}>
          <div className="lbx-periods" role="group" aria-label="Ranking period">
            {PERIODS.map(p => (
              <button
                key={p.k}
                type="button"
                className={`lbx-period ${period === p.k ? 'is-on' : ''}`}
                aria-pressed={period === p.k}
                onClick={() => { setNotice(null); setUrl({ period: p.k }) }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="lbx-bar">
            <form className="lbx-search" onSubmit={e => { e.preventDefault(); setUrl({ q: draft.trim() }) }}>
              <label className="dq-sr" htmlFor="lbx-q">Search aspirants</label>
              <input
                id="lbx-q"
                className="lbx-search-input"
                type="search"
                placeholder="Search aspirants…"
                value={draft}
                onChange={e => setDraft(e.target.value)}
              />
            </form>
            <label className="lbx-min">
              <span className="dq-sr">Minimum rating</span>
              <select value={minRating} onChange={e => setUrl({ min: e.target.value })}>
                {RATING_BANDS.map(b => (
                  <option key={b} value={b}>{b === 0 ? 'Min. rating: All' : `Min. rating: ${b}+`}</option>
                ))}
              </select>
            </label>
            {signedIn && (
              <button type="button" className="lbx-go" onClick={findMe}>Find my rank</button>
            )}
            <Link className="lbx-link" to="/contests?tab=past">Contest standings →</Link>
          </div>
        </div>

        {/* A live count of what the filters matched, kept separate from the
            population: narrowing the view never renumbers the ladder. */}
        <p className="lbx-count" role="status" aria-live="polite">
          {state === 'rows' && data
            ? <>Showing {firstRow}–{lastRow} of {data.total.toLocaleString('en-IN')}
                {filtered && <span className="lbx-count-note"> matching · {data.rankedTotal.toLocaleString('en-IN')} on the ladder</span>}</>
            : state === 'loading' ? 'Loading rankings…' : ''}
        </p>

        {state === 'loading' && (
          <div className="lbx-table-wrap" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5].map(i => (
              <div key={i} className="db-skel" style={{ height: 44, width: '100%', marginBottom: 6 }} />
            ))}
          </div>
        )}

        {state === 'error' && (
          <div className="lbx-empty" role="status">
            <p className="lbx-empty-title">The rankings could not be loaded.</p>
            <button type="button" className="lbx-go is-primary" onClick={() => setReloadKey(k => k + 1)}>
              Try again
            </button>
          </div>
        )}

        {state === 'ladder-empty' && (
          <div className="lbx-empty" role="status">
            <p className="lbx-empty-title">No {examLabel(exam)} rankings yet</p>
            <p className="lbx-empty-body">
              The ladder opens when the first {examLabel(exam)} contest settles. A rating is
              earned in a rated contest, so nobody is listed before then.
            </p>
            <Link className="lbx-go is-primary" to={`/contests?exam=${exam}`}>
              Browse {examLabel(exam)} contests <span aria-hidden="true">→</span>
            </Link>
          </div>
        )}

        {state === 'period-empty' && (
          <div className="lbx-empty" role="status">
            <p className="lbx-empty-title">No {examLabel(exam)} contest was rated {periodLabel.toLowerCase()}</p>
            <p className="lbx-empty-body">
              {/* Said plainly rather than "be the first", which is what the
                  old page offered above an all-time board that was full. */}
              The all-time ladder still stands — this window simply had no rated contest in it.
            </p>
            <button type="button" className="lbx-go is-primary" onClick={() => setUrl({ period: 'all' })}>
              See the overall ladder <span aria-hidden="true">→</span>
            </button>
          </div>
        )}

        {state === 'no-matches' && data && (
          <div className="lbx-empty" role="status">
            <p className="lbx-empty-title">No aspirant matches these filters</p>
            <p className="lbx-empty-body">
              {data.rankedTotal.toLocaleString('en-IN')} {data.rankedTotal === 1 ? 'aspirant is' : 'aspirants are'} on
              this ladder; none of them match{search && <> “{search}”</>}
              {minRating > 0 && <> at {minRating}+</>}.
            </p>
            <button type="button" className="lbx-reset" onClick={clearFilters}>Clear filters</button>
          </div>
        )}

        {state === 'rows' && data && (
          <>
            <LadderTable entries={data.entries} period={period} meId={meId} highlightId={highlightId} />

            {data.pageCount > 1 && (
              <nav className="lbx-pager" aria-label="Leaderboard pages">
                <button
                  type="button" className="lbx-page-btn" disabled={page <= 1}
                  onClick={() => setUrl({ page: String(page - 1) })}
                >← <span className="dq-sr">Previous page</span></button>
                {pageWindow(page, data.pageCount).map((p, i) =>
                  p === null
                    ? <span key={`g${i}`} className="lbx-page-gap" aria-hidden="true">…</span>
                    : (
                      <button
                        key={p} type="button"
                        className={`lbx-page-btn ${p === page ? 'is-on' : ''}`}
                        aria-current={p === page ? 'page' : undefined}
                        onClick={() => setUrl({ page: String(p) })}
                      >{p}</button>
                    ),
                )}
                <button
                  type="button" className="lbx-page-btn" disabled={page >= data.pageCount}
                  onClick={() => setUrl({ page: String(page + 1) })}
                >→ <span className="dq-sr">Next page</span></button>
              </nav>
            )}
          </>
        )}

        {/* Secondary, and collapsed. It describes the same population the
            table ranks — it used to count every `user_ratings` row, which
            drew a 28-high spike at 1500 made of accounts not on the board. */}
        {data && data.rankedTotal > 0 && (
          <details className="lbx-details" open={showDist} onToggle={e => setShowDist((e.target as HTMLDetailsElement).open)}>
            <summary>Rating distribution · {examLabel(exam)}</summary>
            {showDist && (dist
              ? <RatingDistribution buckets={dist.buckets} total={dist.total} myRating={placing?.rated ? placing.rating : null} />
              : <div className="db-skel" style={{ height: 120, width: '100%' }} />)}
          </details>
        )}
      </main>

      {help && <RatingHelp onClose={() => setHelp(false)} />}
      <MinimalFooter />
    </div>
  )
}
