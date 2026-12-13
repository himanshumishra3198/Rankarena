import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import { getPreferredLanguage } from '../lib/language'
import LandingNav from '../components/landing/LandingNav'
import DashboardHeader from '../components/dashboard/DashboardHeader'
import PrimaryAction from '../components/dashboard/PrimaryAction'
import PracticeOpportunity from '../components/dashboard/PracticeOpportunity'
import ContestOpportunity from '../components/dashboard/ContestOpportunity'
import ProgressSummary from '../components/dashboard/ProgressSummary'
import DailyChallengeStatus from '../components/dashboard/DailyChallengeStatus'
import type { ProfileData } from '../components/dashboard/types'
import { readDrafts, type MockDraft } from '../lib/mockDrafts'
import { contestPhase, type Contest, type MockTestListItem } from '../lib/types'
import type { DrillSummary } from '../lib/drills'
import {
  daysSinceActive, greetingLine, nextContest, selectContestFallback, selectPractice,
  selectPrimaryAction, urgentContest,
} from '../lib/dashboard'

/**
 * The signed-in home page.
 *
 * A daily action centre, not an account report. Four groups and nothing
 * else: who you are and what today is, the one thing to do next, two quieter
 * opportunities, and a flat progress strip.
 *
 * Everything that used to live below — the rating chart, the subject
 * breakdown, the contest journey, the activity heatmap, the leaderboard
 * preview, the achievement grid and the roadmap card — has moved to the
 * pages built for it. None of it was deleted and all of it is one labelled
 * link away. What changed is that the dashboard no longer answers nine
 * questions with equal emphasis when the reader arrived with one.
 *
 * Five requests, gathered with allSettled so that one failing endpoint costs
 * its own section and nothing else. Every figure shown is the reader's own
 * record; nothing is simulated, and where there is no record the page says so
 * rather than drawing zeroes.
 */
export default function Dashboard() {
  usePageMeta('Home — RankArenas', 'Your next step, without the noise.')
  const navigate = useNavigate()

  const [profile, setProfile] = useState<ProfileData | null>(null)
  const [contests, setContests] = useState<Contest[]>([])
  const [mocks, setMocks] = useState<MockTestListItem[]>([])
  const [drill, setDrill] = useState<DrillSummary | null>(null)
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [drafts] = useState<MockDraft[]>(readDrafts)
  const [entering, setEntering] = useState(false)

  // One clock, so the countdown and every phase check on the page agree.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  /**
   * Fetches, and does not touch the loading flag.
   *
   * `loading` starts true, so the first call has nothing to raise; a retry
   * raises it from the click handler. Setting it here would mean a
   * synchronous setState inside the mount effect, which costs a cascading
   * render for no gain.
   */
  const load = useCallback(() => {
    return Promise.allSettled([
      api.get('/profile'),
      api.get('/contests'),
      api.get('/mocks'),
      // Fetched once here and handed down, rather than by the hero itself:
      // the primary-action decision needs it before anything renders.
      api.get('/drills/today', { params: { language: getPreferredLanguage() } }),
    ]).then(([p, c, m, d]) => {
      const bad: Record<string, boolean> = {}
      if (p.status === 'fulfilled') setProfile(p.value.data); else bad.profile = true
      if (c.status === 'fulfilled') {
        const v = c.value.data as { active?: Contest[]; past?: Contest[] }
        setContests([...(v?.active ?? []), ...(v?.past ?? [])])
      } else bad.contests = true
      if (m.status === 'fulfilled') setMocks(m.value.data ?? []); else bad.mocks = true
      if (d.status === 'fulfilled') setDrill(d.value.data?.drill ?? null); else bad.drill = true
      setFailed(bad)
      setLoading(false)
    })
  }, [])

  useEffect(() => { load() }, [load])

  /**
   * The half-finished paper, if there is one.
   *
   * Nothing on this page is manually memoized. Every derived value here is a
   * scan of a short list, and the React compiler reports that it cannot
   * preserve hand-written memos whose keys come from values recomputed each
   * tick — so the honest arrangement is to let it do the work.
   */
  const resumableMock = (() => {
    for (const d of drafts) {
      const mock = mocks.find(m => m.id === d.mockTestId)
      if (mock) return { mock, answered: d.answered }
    }
    return null
  })()

  // Not memoized: `now` ticks every second, so a memo keyed on it would
  // recompute every second anyway. The selector is a handful of comparisons.
  const action = selectPrimaryAction({ contests, resumableMock, drill }, now)

  // The contest card never repeats whatever the hero is already showing.
  const next = nextContest(contests, now)
  const sideContest = next && next.id !== action.entityId ? next : null

  // Also unmemoized, and for the same reason: its key derives from `action`,
  // which is recomputed every tick. It is a filter and a sort over a list of
  // mock tests.
  const practice = selectPractice(mocks, profile?.subjectStats ?? {}, [action.entityId])

  async function enterContest() {
    const c = action.contest
    if (!c) return
    setEntering(true)
    try {
      if (!c.hasJoined) await api.post(`/contests/${c.id}/join`)
      if (contestPhase(c) === 'live') navigate(`/contests/${c.id}`)
      else await load()
    } catch {
      navigate('/contests')
    } finally {
      setEntering(false)
    }
  }

  if (loading) {
    return (
      <div className="lp db-page">
        <LandingNav active="Home" />
        <main className="lp-shell dh-shell">
          <div className="db-skel db-skel-greet" />
          <div className="db-skel" style={{ height: 210, borderRadius: 16 }} />
          <div className="dh-opps">
            <div className="db-skel" style={{ height: 150, borderRadius: 14 }} />
            <div className="db-skel" style={{ height: 150, borderRadius: 14 }} />
          </div>
          {/* The last two groups are flat rows, so the skeleton is flat too.
              A rounded block here would promise a card that never arrives and
              shift the layout the moment the data lands. */}
          <div className="dh-skel-flat">
            <div className="db-skel" style={{ height: 50, width: 150, borderRadius: 8 }} />
            <div className="db-skel" style={{ height: 50, width: 150, borderRadius: 8 }} />
            <div className="db-skel" style={{ height: 50, width: 150, borderRadius: 8 }} />
          </div>
          <div className="dh-skel-flat">
            <div className="db-skel" style={{ height: 18, width: 300, borderRadius: 6 }} />
          </div>
        </main>
      </div>
    )
  }

  // Without /profile there is no personal dashboard to draw. The rest of the
  // app stays reachable from the navigation above.
  if (!profile) {
    return (
      <div className="lp db-page">
        <LandingNav active="Home" />
        <main className="lp-shell dh-shell">
          <div className="mk-empty" style={{ marginTop: 40 }} role="status">
            <div className="mk-empty-icon" aria-hidden="true">⚠️</div>
            <p className="mk-empty-title">Couldn&rsquo;t load your dashboard.</p>
            <p className="mk-empty-body">Your account is fine — this is the page failing to fetch.</p>
            <button
              className="lp-btn lp-btn-primary lp-btn-sm"
              onClick={() => { setLoading(true); void load() }}
            >
              Retry
            </button>
          </div>
        </main>
        <MinimalFooter />
      </div>
    )
  }

  return (
    <div className="lp db-page">
      <LandingNav active="Home" />

      <main className="lp-shell dh-shell">
        <DashboardHeader
          name={profile.user.name}
          exam={drill?.exam}
          streak={profile.stats.currentStreak}
          hasHistory={profile.stats.totalSolved > 0}
          now={now}
          line={greetingLine({
            drill,
            streak: profile.stats.currentStreak,
            daysSinceActive: daysSinceActive(profile.heatmap, now),
            urgentContest: urgentContest(contests, now),
            weekSolved: profile.stats.weekly?.solved ?? 0,
          })}
        />

        <PrimaryAction action={action} onEnterContest={enterContest} entering={entering} />

        {/* No visible heading: two cards that each carry their own label do
            not need a third label above them, and the page is short enough
            that the pair reads as a pair. The landmark stays for screen
            readers. */}
        <section className="dh-opps-wrap" aria-labelledby="dh-opps-h">
          <h2 className="dh-sr-only" id="dh-opps-h">Next opportunities</h2>
          <div className="dh-opps">
            {failed.mocks
              ? <OppError label="Practice" onRetry={() => { setLoading(true); void load() }} />
              : <PracticeOpportunity pick={practice} />}
            {failed.contests
              ? <OppError label="Contest arena" onRetry={() => { setLoading(true); void load() }} />
              : <ContestOpportunity contest={sideContest} fallback={selectContestFallback(contests, now)} />}
          </div>
        </section>

        <ProgressSummary p={profile} exam={drill?.exam} />
        <DailyChallengeStatus />
      </main>

      <MinimalFooter />
    </div>
  )
}

/** One opportunity slot whose data did not arrive. The other still works. */
function OppError({ label, onRetry }: { label: string; onRetry: () => void }) {
  return (
    <section className="dh-opp" role="status">
      <h3 className="dh-opp-title">{label}</h3>
      <p className="dh-opp-meta">Couldn&rsquo;t load this just now.</p>
      <button className="dh-opp-link" onClick={onRetry}>Retry</button>
    </section>
  )
}

/**
 * Legal, support and nothing else.
 *
 * The old footer repeated the whole navigation a second time, on a page
 * whose entire problem was repetition.
 */
function MinimalFooter() {
  return (
    <footer className="dh-footer">
      <div className="lp-shell dh-footer-inner">
        <span className="dh-footer-brand">RankArenas · Train. Prepare. Compete.</span>
        <nav className="dh-footer-links" aria-label="Legal and support">
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
          <Link to="/community">Community</Link>
        </nav>
      </div>
    </footer>
  )
}
