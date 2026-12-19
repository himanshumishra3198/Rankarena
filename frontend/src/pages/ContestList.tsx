import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import MinimalFooter from '../components/MinimalFooter'
import NextContest from '../components/contests/NextContest'
import ArenaTabs from '../components/contests/ArenaTabs'
import ContestRow from '../components/contests/ContestRow'
import RatingHelp from '../components/contests/RatingHelp'
import ContestFilters, { DEFAULT_FILTERS, type Filters } from '../components/contests/ContestFilters'
import { getTier } from '../lib/tiers'
import { examLabel } from '../components/ExamBadge'
import {
  arenaStats, bucket, countsOf, defaultTab, isTab, nextEvent,
  sortContests, type ExamRating, type RatingRow, type SortKey, type Tab,
} from '../lib/contests'
import { EXAM_KEYS, contestPhase, type Contest, type Exam } from '../lib/types'

/**
 * The contest arena.
 *
 * Open to guests — GET /contests answers without a token, returning the
 * schedule and entrant counts but none of the caller's own results.
 *
 * What was here before was a landing page with a catalogue at the bottom of
 * it: a full-height hero, a leaderboard preview duplicating /leaderboard, a
 * "featured contest" panel showing the same contest the list showed under
 * it, a week calendar that was empty whenever the arena was, a rating chart
 * that already lives on /profile, a four-step participation guide, a rating
 * explainer headed "Every Contest Changes Your Rating", and a closing call
 * to action. With nothing scheduled that was 3,776px of page above an empty
 * list, and seven finished contests one unprompted click away.
 *
 * Everything that is not the catalogue has either moved to the page that
 * owns it or become one line.
 */
export default function ContestList() {
  usePageMeta(
    'Contests — RankArenas',
    'Timed, rated SSC CGL and CAT contests with live leaderboards. Register, compete and build your rating.',
  )
  const navigate = useNavigate()
  const signedIn = Boolean(localStorage.getItem('token'))
  const [params, setParams] = useSearchParams()

  const [contests, setContests] = useState<Contest[]>([])
  /* How many finished contests exist, which is not how many came back: the
     endpoint takes the 20 most recent and has no offset to go with it. */
  const [pastTotal, setPastTotal] = useState<number | null>(null)
  const [history, setHistory] = useState<RatingRow[]>([])
  const [rating, setRating] = useState<number | null>(null)
  /* Per-examination ladders. A CAT result never moves an SSC rating, so the
     metrics have to follow the examination in view rather than showing the
     whole-platform display figure under every selection. */
  const [examRatings, setExamRatings] = useState<ExamRating[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [sheet, setSheet] = useState(false)
  const [help, setHelp] = useState(false)
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS)

  /* One clock for every countdown and phase check on the page.
     Lazily initialised: reading the clock during render makes the render
     impure, which React is entitled to repeat. */
  const [, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  // Exam, tab and search live in the URL: the front page links straight to
  // /contests?exam=CAT, and a filtered arena should be a shareable link.
  const rawExam = (params.get('exam') ?? 'ALL').toUpperCase()
  const examFilter: 'ALL' | Exam = (EXAM_KEYS as string[]).includes(rawExam)
    ? (rawExam as Exam)
    : 'ALL'

  const rawTab = params.get('tab') ?? ''
  /* An explicit tab is honoured even when it is empty — landing on Upcoming
     after clicking Upcoming is the right answer, and a page that keeps
     moving you somewhere else is a page you cannot navigate. */
  const explicitTab: Tab | null = isTab(rawTab)
    ? (rawTab === 'mine' && !signedIn ? null : rawTab)
    : null
  const search = params.get('q') ?? ''
  const [draft, setDraft] = useState(search)

  function setUrl(next: { tab?: Tab | null; q?: string; exam?: string }) {
    const merged = { tab: explicitTab, q: search, exam: params.get('exam') ?? 'ALL', ...next }
    const p = new URLSearchParams()
    if (merged.exam && merged.exam !== 'ALL') p.set('exam', merged.exam)
    if (merged.tab) p.set('tab', merged.tab)
    if (merged.q) p.set('q', merged.q)
    setParams(p, { replace: true })
  }

  const load = useCallback(() => {
    const calls: Promise<unknown>[] = [api.get('/contests')]
    if (signedIn) calls.push(api.get('/profile'))
    return Promise.allSettled(calls).then(([c, p]) => {
      /* Set from the outcome rather than cleared on the way in. Clearing it
         first was a synchronous setState inside the effect that starts this,
         and it also blanked the error for the length of a retry that might
         fail again. */
      setFailed(c.status !== 'fulfilled')
      if (c.status === 'fulfilled') {
        const d = (c.value as { data: { active?: Contest[]; past?: Contest[]; pastTotal?: number } }).data
        setContests([...(d?.active ?? []), ...(d?.past ?? [])])
        setPastTotal(d?.pastTotal ?? null)
      }
      // The profile call is enrichment: losing it costs the three metrics,
      // not the catalogue.
      if (p?.status === 'fulfilled') {
        const d = (p.value as {
          data: { ratingHistory?: RatingRow[]; user?: { rating: number }; examRatings?: ExamRating[] }
        }).data
        setHistory(d?.ratingHistory ?? [])
        setRating(d?.user?.rating ?? null)
        setExamRatings(d?.examRatings ?? [])
      }
      setLoading(false)
    })
  }, [signedIn])

  useEffect(() => { load() }, [load])

  // The exams actually running contests, in a stable order.
  const exams = useMemo(
    () => EXAM_KEYS.filter(e => contests.some(c => (c.exam ?? 'SSC_CGL') === e)),
    [contests],
  )

  // Scoped to the chosen exam before anything is counted, so the tab badges
  // describe the catalogue the reader is actually looking at.
  const inExam = useMemo(
    () => examFilter === 'ALL' ? contests : contests.filter(c => (c.exam ?? 'SSC_CGL') === examFilter),
    [contests, examFilter],
  )

  const buckets = useMemo(() => bucket(inExam), [inExam])
  const counts = useMemo(() => countsOf(buckets), [buckets])
  const tab = defaultTab(counts, explicitTab)
  const event = useMemo(() => nextEvent(buckets), [buckets])

  /* Scoped to the examination in view. With one examination running, that is
     also the one scope that can be correct — a whole-platform number next to
     an SSC-only catalogue describes a ladder nobody is looking at. */
  const scope = examFilter !== 'ALL' ? examFilter : (exams.length === 1 ? exams[0] : 'ALL')
  const stats = useMemo(
    () => arenaStats(history, rating, examRatings, scope),
    [history, rating, examRatings, scope],
  )
  const tier = stats.rating !== null ? getTier(stats.rating) : null

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    const now = new Date()
    const horizon = (k: Filters['date']) => {
      if (k === 'today') { const d = new Date(now); d.setHours(23, 59, 59, 999); return d.getTime() }
      if (k === 'week') return now.getTime() + 7 * 86400_000
      if (k === 'month') return now.getTime() + 30 * 86400_000
      return Infinity
    }
    const limit = horizon(filters.date)

    const matching = buckets[tab].filter(c => {
      if (q && !c.title.toLowerCase().includes(q)) return false
      // A date window only constrains things that have not happened yet.
      if (filters.date !== 'all' && contestPhase(c) !== 'past'
        && new Date(c.startTime).getTime() > limit) return false
      return true
    })
    return sortContests(matching, filters.sort as SortKey, tab)
  }, [buckets, tab, search, filters])

  /**
   * Register, or enter a contest already running.
   *
   * Both are the same POST — one participation row is the registration and
   * the attempt — so the button differs only in where it goes afterwards.
   */
  async function join(c: Contest) {
    if (!signedIn) { navigate('/login'); return }
    setBusyId(c.id); setNotice(null)
    try {
      if (!c.hasJoined) await api.post(`/contests/${c.id}/join`)
      if (contestPhase(c) === 'live') { navigate(`/contests/${c.id}`); return }
      await load()
      setNotice(`You are registered for ${c.title}.`)
    } catch (e) {
      const err = e as { response?: { data?: { error?: string } } }
      setNotice(err.response?.data?.error ?? 'Could not register for this contest.')
    } finally {
      setBusyId(null)
    }
  }

  // Sort has its own control in the bar, so only the date window counts
  // towards the Filters badge — a badge for a control in a different place
  // is a badge nobody can clear.
  const narrowed = Boolean(search) || filters.date !== 'all'
  const activeCount = filters.date !== 'all' ? 1 : 0
  // True when the server capped the archive rather than returning all of it.
  const truncated = (tab === 'past' || tab === 'mine')
    && pastTotal !== null && pastTotal > counts.past && !narrowed

  const EMPTY: Record<Tab, string> = {
    upcoming: 'No contests scheduled yet.',
    live: 'Nothing running right now.',
    past: 'No finished contests yet.',
    mine: 'You have not entered a contest yet.',
  }

  function clearAll() {
    setFilters(DEFAULT_FILTERS)
    setUrl({ q: '' })
  }

  return (
    <div className="lp db-page">
      <LandingNav active="Contests" />

      <main className="lp-shell ctx-page">
        <header className="ctx-head">
          <div>
            <h1 className="ctx-title">Contest Arena</h1>
            <p className="ctx-sub">Timed papers against the field. Your rank is your result.</p>
          </div>
          {/* Only where there is a choice to make. */}
          {exams.length > 1 && (
            <div className="ctx-exam" role="group" aria-label="Examination">
              <button
                type="button"
                className={`ctx-exam-btn ${examFilter === 'ALL' ? 'is-on' : ''}`}
                aria-pressed={examFilter === 'ALL'}
                onClick={() => setUrl({ exam: 'ALL' })}
              >All</button>
              {exams.map(e => (
                <button
                  key={e}
                  type="button"
                  className={`ctx-exam-btn ${examFilter === e ? 'is-on' : ''}`}
                  aria-pressed={examFilter === e}
                  onClick={() => setUrl({ exam: e })}
                >{examLabel(e)}</button>
              ))}
            </div>
          )}
        </header>

        {notice && <p className="ctx-notice" role="status">{notice}</p>}

        {loading
          ? <div className="ctx-event ctx-event-skel"><div className="db-skel" style={{ height: 96, width: '100%' }} /></div>
          : <NextContest contest={event} onJoin={join} joining={busyId === event?.id} />}

        {/* Three figures, borderless, with the detail one link away on the
            page that owns it. The rating chart was here and is on /profile;
            "Best rank #1 / Best finish Top 100%" was one contest with one
            participant, where rank over field size is 100% by construction. */}
        {signedIn && (
          <section className="ctx-stats" aria-label="Your contest record">
            <div className="ctx-stat">
              <span className="ctx-stat-label">
                {stats.exam ? `${examLabel(stats.exam as Exam)} rating` : 'Contest rating'}
              </span>
              <b style={tier ? { color: tier.dark } : undefined}>
                {stats.rating ?? '—'}
                {tier && <span className="ctx-stat-tier">{tier.label}</span>}
              </b>
            </div>
            <div className="ctx-stat">
              <span className="ctx-stat-label">Peak rating</span>
              <b>{stats.peak ?? '—'}</b>
            </div>
            <div className="ctx-stat">
              <span className="ctx-stat-label">Rated contests</span>
              <b>{stats.rated}</b>
            </div>
            <button type="button" className="ctx-help-btn" onClick={() => setHelp(true)}>
              How rating works
            </button>
          </section>
        )}

        <ArenaTabs value={tab} counts={counts} onChange={t => setUrl({ tab: t })} signedIn={signedIn} />

        <div className="ctx-bar">
          <form className="ctx-search" onSubmit={e => { e.preventDefault(); setUrl({ q: draft.trim() }) }}>
            <label className="dq-sr" htmlFor="ctx-q">Search contests</label>
            <input
              key={search}
              id="ctx-q"
              className="ctx-search-input"
              type="search"
              placeholder="Search contests…"
              defaultValue={search}
              onChange={e => setDraft(e.target.value)}
              onBlur={() => setUrl({ q: draft.trim() })}
            />
          </form>
          <button type="button" className="ctx-filter-btn" onClick={() => setSheet(true)}>
            Filters{activeCount > 0 && <span className="ctx-filter-n">{activeCount}</span>}
          </button>
          <label className="ctx-sort">
            <span className="dq-sr">Sort by</span>
            <select
              value={filters.sort}
              onChange={e => setFilters({ ...filters, sort: e.target.value as Filters['sort'] })}
            >
              <option value="soon">{tab === 'past' ? 'Sort: Most recent' : 'Sort: Starting soon'}</option>
              <option value="recent">Sort: Newest</option>
              <option value="participants">Sort: Most participants</option>
            </select>
          </label>
        </div>

        <p className="ctx-count">
          {visible.length} contest{visible.length === 1 ? '' : 's'}
          {/* Said plainly when the archive is longer than the answer, rather
              than letting a capped page pass itself off as the whole of it. */}
          {truncated && (
            <span className="ctx-count-note">
              {' '}· most recent {counts.past} of {pastTotal} finished contests
            </span>
          )}
        </p>

        {loading ? (
          <ul className="ctx-list">
            {[0, 1, 2, 3].map(i => (
              <li key={i} className="ctx-row"><div className="db-skel" style={{ height: 48, width: '100%' }} /></li>
            ))}
          </ul>
        ) : failed ? (
          <div className="ctx-empty" role="status">
            <p className="ctx-empty-title">The contest list could not be loaded.</p>
            <button type="button" className="ctx-go is-primary" onClick={() => void load()}>Try again</button>
          </div>
        ) : visible.length === 0 ? (
          <div className="ctx-empty" role="status">
            <p className="ctx-empty-title">{narrowed ? 'No contest matches this search.' : EMPTY[tab]}</p>
            {narrowed
              ? <button type="button" className="ctx-reset" onClick={clearAll}>Clear search and filters</button>
              : counts.past > 0 && tab !== 'past' && (
                <button type="button" className="ctx-reset" onClick={() => setUrl({ tab: 'past' })}>
                  See {counts.past} past contest{counts.past === 1 ? '' : 's'} →
                </button>
              )}
          </div>
        ) : (
          <ul className="ctx-list">
            {visible.map(c => (
              <ContestRow
                key={c.id}
                c={c}
                onJoin={join}
                joining={busyId === c.id}
                showExam={exams.length > 1 && examFilter === 'ALL'}
              />
            ))}
          </ul>
        )}

        <ContestFilters
          value={filters} onChange={setFilters} open={sheet}
          onClose={() => setSheet(false)} activeCount={activeCount}
        />
        {help && <RatingHelp onClose={() => setHelp(false)} />}
      </main>

      <MinimalFooter />
    </div>
  )
}
