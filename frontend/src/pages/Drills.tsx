import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import MinimalFooter from '../components/MinimalFooter'
import { ActivityHeatmap } from '../components/ActivityHeatmap'
import DailyDrill from '../components/dashboard/DailyDrill'
import { examLabel } from '../components/ExamBadge'
import { EXAM_KEYS, type Exam } from '../lib/types'
import { SUBJECT_COLOR, SUBJECT_LABEL } from '../lib/practice'
import {
  CONCEPT_STATE_COLOR,
  CONCEPT_STATE_LABEL,
  drillDateLabel,
  duration,
  istToday,
  masteryColor,
  relativeDay,
  type ConceptMastery,
  type DrillHistoryRow,
  type DrillStatsResponse,
  type MasteryResponse,
} from '../lib/drills'

/**
 * Drill progress: the record, and whether it is going anywhere.
 *
 * Four independent requests, gathered with allSettled the way the dashboard
 * does it, so a failing endpoint costs its own panel and nothing else.
 *
 * The exam picker at the top is the one place a candidate chooses which
 * examination they are preparing for. Progress is stored per exam, so
 * switching is a different record rather than a filter over one — and
 * switching back finds everything where it was left.
 */

type Tab = 'overview' | 'mastery' | 'history'

export default function Drills() {
  usePageMeta('Daily Drills — RankArenas', 'Your drill streak, mastery and history.')

  const [exam, setExam] = useState<Exam | null>(null)
  const [tab, setTab] = useState<Tab>('overview')
  const [stats, setStats] = useState<DrillStatsResponse | null>(null)
  const [history, setHistory] = useState<DrillHistoryRow[]>([])
  const [mastery, setMastery] = useState<MasteryResponse | null>(null)
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [savingExam, setSavingExam] = useState(false)
  /* Whether the selected exam has a session at all, reported by the card. */
  const [drillAvailable, setDrillAvailable] = useState(true)

  // The stored preference decides which exam's record is shown, so it is read
  // before anything else and the picker reflects it.
  useEffect(() => {
    let cancelled = false
    api
      .get('/profile')
      .then(r => {
        if (!cancelled) setExam((r.data?.user?.preferredExam as Exam) ?? 'SSC_CGL')
      })
      .catch(() => {
        if (!cancelled) setExam('SSC_CGL')
      })
    return () => {
      cancelled = true
    }
  }, [])

  const load = useCallback(
    (which: Exam) => {
      return Promise.allSettled([
        api.get('/drills/stats', { params: { exam: which } }),
        api.get('/drills/history', { params: { exam: which, limit: 40 } }),
        api.get('/drills/mastery', { params: { exam: which } }),
      ]).then(([s, h, m]) => {
        const bad: Record<string, boolean> = {}
        if (s.status === 'fulfilled') setStats(s.value.data)
        else bad.stats = true
        if (h.status === 'fulfilled') setHistory(h.value.data?.drills ?? [])
        else bad.history = true
        if (m.status === 'fulfilled') setMastery(m.value.data)
        else bad.mastery = true
        setFailed(bad)
        setLoading(false)
      })
    },
    [],
  )

  useEffect(() => {
    if (exam) void load(exam)
  }, [exam, load])

  /**
   * Switching examination.
   *
   * Written to the account rather than held in this tab, because the drill
   * generated tomorrow morning has to know the answer before the candidate
   * opens anything.
   */
  async function chooseExam(next: Exam) {
    if (next === exam || savingExam) return
    setSavingExam(true)
    // The spinner is raised by the click rather than by the effect that
    // follows it: switching exam is a different record, so the panels should
    // not sit showing the previous one's figures while it loads.
    setLoading(true)
    setExam(next)
    try {
      await api.patch('/profile/preferences', { preferredExam: next })
    } catch {
      // The view has already switched, which is what was asked for. The
      // preference simply did not stick, and the next load will show that.
    } finally {
      setSavingExam(false)
    }
  }

  const today = istToday()

  /* Sessions begun and not carried to the end. The empty overview states
     this rather than reporting a bare zero that the homepage contradicts. */
  const started = (stats?.sessions?.inProgress ?? 0) + (stats?.sessions?.expired ?? 0)

  const weakest = useMemo(
    () =>
      (mastery?.concepts ?? [])
        .filter(c => c.state === 'NEEDS_WORK')
        .slice(0, 8),
    [mastery],
  )
  const due = useMemo(
    () => (mastery?.concepts ?? []).filter(c => c.state === 'DUE').slice(0, 8),
    [mastery],
  )

  return (
    <div className="lp db-page">
      <LandingNav active="Daily Drill" />

      <main className="lp-shell dr-page">
        {/* Heading and exam switcher share one line: the old header spent
            four lines of prose explaining a feature the card below
            demonstrates. */}
        <header className="dr2-head">
          <div>
            <h1 className="dr2-title">Daily Drill</h1>
            <p className="dr2-sub">Personalized practice. Build mastery, one drill at a time.</p>
          </div>
          <div className="dr2-exam" role="group" aria-label="Examination">
            {EXAM_KEYS.map(e => (
              <button
                key={e}
                type="button"
                className={`dr2-exam-btn ${exam === e ? 'is-on' : ''}`}
                aria-pressed={exam === e}
                disabled={savingExam}
                onClick={() => chooseExam(e)}
              >
                {examLabel(e)}
              </button>
            ))}
          </div>
        </header>

        {/* Keyed by exam so switching remounts the card: that resets it to
            its own loading state without a synchronous setState inside an
            effect, which the React compiler rejects as a cascading render. */}
        <DailyDrill key={exam ?? 'default'} onOwnPage exam={exam} onAvailability={setDrillAvailable} />

        <div className="dr2-record-head">
          <h2 className="dr2-record-title">Training record</h2>
          {/* Skill Tree is the whole syllabus; this page is today's session
              and the sessions behind it. One link, no duplicated content. */}
          <Link className="dr-tree-link" to="/skill-tree">Skill tree <span aria-hidden="true">&rarr;</span></Link>
        </div>

        <nav className="mk-tabs dr-tabs" aria-label="Sections">
          {([
            ['overview', 'Overview'],
            ['mastery', 'Concepts'],
            ['history', 'History'],
          ] as [Tab, string][]).map(([key, label]) => (
            <button
              key={key}
              className={`mk-tab ${tab === key ? 'is-active' : ''}`}
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>

        {loading ? (
          <div className="db-grid-2">
            <div className="db-skel db-skel-card" />
            <div className="db-skel db-skel-card" />
          </div>
        ) : tab === 'overview' ? (
          <>
            {failed.stats || !stats ? (
              <Panel title="Overview">
                <p className="db-empty-line">Couldn't load your drill statistics.</p>
                <button className="lp-btn lp-btn-ghost lp-btn-sm" onClick={() => exam && load(exam)}>
                  Retry
                </button>
              </Panel>
            ) : stats.totalDrillsCompleted === 0 ? (
              /* Not "no drills yet" when two are sitting open. The homepage
                 counts sessions that produced answers and this page counted
                 only finished ones, so the two pages contradicted each
                 other about the same record. Both numbers are stated. */
              <section className="dr2-empty">
                <h3 className="dr2-empty-title">Your first completed drill unlocks insights</h3>
                <p className="dr2-empty-body">
                  {started > 0
                    ? `You have ${started} session${started === 1 ? '' : 's'} open and none finished yet. `
                    : ''}
                  Accuracy trends, training consistency and the concepts to revisit all appear here once a
                  drill is carried to the end.
                </p>
                {/* Back to the session above rather than a dead end, and
                    only when there is a session: on an exam with no eligible
                    questions this would be a link to nothing. */}
                {drillAvailable ? (
                  <Link className="dr2-empty-link" to="/drills/today">
                    Go to today&rsquo;s drill <span aria-hidden="true">→</span>
                  </Link>
                ) : (
                  <Link className="dr2-empty-link" to="/mocks">
                    Practise a mock test instead <span aria-hidden="true">→</span>
                  </Link>
                )}
              </section>
            ) : (
              <>
                {/* Borderless, like the homepage strip: a box means
                    "choose this" and these are things to know. */}
                <div className="dh-metrics dr2-metrics">
                  <div className="dh-metric">
                    <b>{stats.totalDrillsCompleted}</b>
                    <span>Drills completed</span>
                    <small>
                      {started > 0 ? `${started} more started` : `Longest streak ${stats.longestStreak}`}
                    </small>
                  </div>
                  <div className="dh-metric">
                    <b>
                      {stats.totalQuestionsAttempted
                        ? `${Math.round((stats.totalCorrect / stats.totalQuestionsAttempted) * 100)}%`
                        : '—'}
                    </b>
                    <span>Accuracy</span>
                    <small>of {stats.totalQuestionsAttempted} answered</small>
                  </div>
                  <div className="dh-metric">
                    <b>{stats.streak}<span className="dr2-unit"> day{stats.streak === 1 ? '' : 's'}</span></b>
                    <span>Current streak</span>
                    <small>Longest {stats.longestStreak}</small>
                  </div>
                  <div className="dh-metric">
                    <b>{stats.conceptsMastered}<span className="dr2-unit">/{stats.conceptsTouched}</span></b>
                    <span>Concepts mastered</span>
                    <small>{stats.conceptsDue} due for revision</small>
                  </div>
                </div>

                {/* One chart. The difficulty bars, the activity heatmap and
                    the milestone grid moved to History, where a record over
                    time belongs; section mastery moved to Concepts, next to
                    the link to the tree that owns the full map. */}
                <section className="dr2-trend">
                  <h3 className="dr2-trend-title">Accuracy over time</h3>
                  {stats.accuracyOverTime.length < 2 ? (
                    <p className="db-empty-line">Two finished drills are needed before there is a trend to draw.</p>
                  ) : (
                    <Sparkline
                      points={stats.accuracyOverTime.map(p => ({ label: p.date, value: p.accuracy }))}
                      suffix="%"
                    />
                  )}
                </section>
              </>
            )}
          </>
        ) : tab === 'mastery' ? (
          <>
            {failed.mastery || !mastery ? (
              <Panel title="Concepts">
                <p className="db-empty-line">Couldn't load your concept mastery.</p>
              </Panel>
            ) : (
              <>
                {weakest.length > 0 && (
                  <Panel title="Needs work">
                    <ConceptList concepts={weakest} />
                  </Panel>
                )}
                {due.length > 0 && (
                  <Panel title="Due for revision">
                    <ConceptList concepts={due} />
                  </Panel>
                )}

                {stats && stats.subjectMastery.length > 0 && (
                  <Panel title="Mastery by section">
                    <ul className="dr-subjects">
                      {stats.subjectMastery.map(sm => (
                        <li key={sm.subject} className="dr-subject">
                          <span className="dr-subject-name" style={{ color: SUBJECT_COLOR[sm.subject] }}>
                            {SUBJECT_LABEL[sm.subject] ?? sm.subject}
                          </span>
                          <span className="dr-subject-meta">
                            {sm.concepts} concept{sm.concepts === 1 ? '' : 's'} · {sm.attempts} attempt
                            {sm.attempts === 1 ? '' : 's'}
                            {sm.accuracy !== null && ` · ${sm.accuracy}% accurate`}
                          </span>
                          <span className="dr-meter">
                            <span className="dr-meter-fill" style={{ width: `${sm.averageMastery}%`, background: masteryColor(sm.averageMastery) }} />
                          </span>
                          <span className="dr-subject-score">{sm.averageMastery}</span>
                        </li>
                      ))}
                    </ul>
                    {/* The boundary, stated where somebody might otherwise
                        expect this page to own it. */}
                    <p className="dr2-boundary">
                      This is what your drills have measured. The{' '}
                      <Link to="/skill-tree">Skill Tree</Link> holds the whole syllabus — every
                      concept, drilled or not, and how they relate.
                    </p>
                  </Panel>
                )}

                <Panel title={`Every concept you have met (${mastery.concepts.length})`}>
                  {mastery.concepts.length === 0 ? (
                    <p className="db-empty-line">
                      Nothing yet. Your first drill is a diagnostic across several topics, and every concept it
                      touches appears here.
                    </p>
                  ) : (
                    <ConceptList concepts={[...mastery.concepts].sort((a, b) => b.masteryScore - a.masteryScore)} detailed />
                  )}
                </Panel>

                {mastery.unexplored.length > 0 && (
                  <Panel title={`Not started (${mastery.unexplored.length})`}>
                    <p className="db-empty-line">
                      Topics the question bank can drill you on that you have not met yet. Your drills work
                      through them a few at a time.
                    </p>
                    <ul className="dr-unexplored">
                      {mastery.unexplored.map(c => (
                        <li key={c.conceptId} className="dr-unexplored-item">
                          <span className="dr-move-dot" style={{ background: SUBJECT_COLOR[c.subject] }} aria-hidden="true" />
                          {c.label}
                          <span className="dr-unexplored-n">{c.questionsAvailable}</span>
                        </li>
                      ))}
                    </ul>
                  </Panel>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <Panel title="Training activity">
              <ActivityHeatmap heatmap={stats?.activity ?? {}} />
              <p className="dr-legend-note">One square per day, shaded by how many drill questions you answered.</p>
            </Panel>

            {stats && stats.difficultyOverTime.length > 0 && (
              <Panel title="Difficulty you are being asked">
                <DifficultyBars rows={stats.difficultyOverTime.slice(-14)} />
              </Panel>
            )}

            <Panel title="Previous drills">
            {failed.history ? (
              <p className="db-empty-line">Couldn't load your drill history.</p>
            ) : history.length === 0 ? (
              <p className="db-empty-line">No drills yet.</p>
            ) : (
              <div className="dr-hist-wrap">
                <table className="dr-hist">
                  <thead>
                    <tr>
                      <th>Day</th>
                      <th>Score</th>
                      <th>Accuracy</th>
                      <th>Time</th>
                      <th>Focus</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {history.map(d => (
                      <tr key={d.id}>
                        <td>
                          <span className="dr-hist-day">{relativeDay(d.drillDate, today)}</span>
                          <span className={`dr-hist-status is-${d.status.toLowerCase()}`}>
                            {d.status === 'COMPLETED'
                              ? 'Completed'
                              : d.status === 'EXPIRED'
                                ? 'Unfinished'
                                : d.status === 'IN_PROGRESS'
                                  ? 'In progress'
                                  : 'Not started'}
                          </span>
                        </td>
                        <td className="lp-num">
                          {d.answered > 0 ? `${d.correct} / ${d.answered}` : '—'}
                        </td>
                        <td className="lp-num">{d.accuracy === null ? '—' : `${d.accuracy}%`}</td>
                        <td className="lp-num">{d.totalSeconds ? duration(d.totalSeconds) : '—'}</td>
                        <td className="dr-hist-focus">
                          {d.diagnostic ? <em>Diagnostic</em> : d.focus.slice(0, 2).join(', ') || '—'}
                        </td>
                        <td>
                          {d.answered > 0 ? (
                            <Link to={`/drills/${d.id}/result`} className="lp-link-arrow">
                              Review <span aria-hidden="true">→</span>
                            </Link>
                          ) : d.status === 'NOT_STARTED' && d.drillDate === today ? (
                            <Link to={`/drills/${d.id}`} className="lp-link-arrow">
                              Start <span aria-hidden="true">→</span>
                            </Link>
                          ) : (
                            <span className="dr-hist-none">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            </Panel>

            {stats && stats.achievements.length > 0 && (
              /* Milestones are drill-native and carry real unlock dates, so
                 they stay — demoted from the Overview, which the brief
                 reserves for a summary and one trend, to the record of what
                 has happened over time. */
              <Panel title="Milestones">
                <ul className="dr-badges">
                  {stats.achievements.map(a => (
                    <li key={a.code} className={`dr-badge ${a.unlockedAt ? 'is-on' : ''}`} title={a.description}>
                      <span className="dr-badge-icon" aria-hidden="true">{a.icon}</span>
                      <span className="dr-badge-label">{a.label}</span>
                      <span className="dr-badge-sub">
                        {a.unlockedAt ? drillDateLabel(a.unlockedAt.slice(0, 10)) : a.description}
                      </span>
                    </li>
                  ))}
                </ul>
              </Panel>
            )}
          </>
        )}
      </main>

      <MinimalFooter />
    </div>
  )
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="db-card">
      <header className="db-card-head">
        <h2 className="db-card-title">{title}</h2>
      </header>
      {children}
    </section>
  )
}


function ConceptList({ concepts, detailed }: { concepts: ConceptMastery[]; detailed?: boolean }) {
  return (
    <ul className="dr-concepts">
      {concepts.map(c => (
        <li key={c.conceptId} className="dr-concept">
          <span className="dr-move-dot" style={{ background: SUBJECT_COLOR[c.subject] }} aria-hidden="true" />
          <Link to={`/drills/mastery/${c.conceptId}`} className="dr-concept-name">
            {c.label}
          </Link>
          <span className="dr-concept-state" style={{ color: CONCEPT_STATE_COLOR[c.state] }}>
            {CONCEPT_STATE_LABEL[c.state]}
          </span>
          <span className="dr-meter dr-meter-sm">
            <span
              className="dr-meter-fill"
              style={{ width: `${c.masteryScore}%`, background: masteryColor(c.masteryScore) }}
            />
          </span>
          <span className="dr-concept-score">{c.masteryScore}</span>
          {detailed && (
            <span className="dr-concept-meta">
              {c.totalAttempts ?? 0} attempt{(c.totalAttempts ?? 0) === 1 ? '' : 's'}
              {c.accuracy !== null && c.accuracy !== undefined && ` · ${c.accuracy}%`}
              {c.currentDifficulty && ` · ${c.currentDifficulty.toLowerCase()}`}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}

/**
 * Accuracy over time, as a plain polyline.
 *
 * Deliberately not the rating chart: that one sizes its geometry from the
 * viewport and draws tier bands, neither of which applies to a percentage
 * inside a half-width card.
 */
function Sparkline({ points, suffix = '' }: { points: { label: string; value: number }[]; suffix?: string }) {
  const W = 520
  const H = 150
  const PAD = 24
  const xs = points.length > 1 ? (W - PAD * 2) / (points.length - 1) : 0
  const path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${PAD + i * xs} ${H - PAD - (p.value / 100) * (H - PAD * 2)}`)
    .join(' ')
  const last = points[points.length - 1]
  const first = points[0]
  const trend = last.value - first.value

  return (
    <div className="dr-chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="dr-chart-svg" role="img" aria-label="Accuracy over time">
        {[0, 50, 100].map(v => (
          <g key={v}>
            <line
              x1={PAD}
              x2={W - PAD}
              y1={H - PAD - (v / 100) * (H - PAD * 2)}
              y2={H - PAD - (v / 100) * (H - PAD * 2)}
              stroke="rgba(148,163,184,.18)"
              strokeWidth="1"
            />
            <text x={4} y={H - PAD - (v / 100) * (H - PAD * 2) + 3} fontSize="9" fill="#697891">
              {v}
            </text>
          </g>
        ))}
        <path d={path} fill="none" stroke="#5b8cff" strokeWidth="2" strokeLinejoin="round" />
        {points.map((p, i) => (
          <circle
            key={p.label}
            cx={PAD + i * xs}
            cy={H - PAD - (p.value / 100) * (H - PAD * 2)}
            r="2.5"
            fill="#5b8cff"
          />
        ))}
      </svg>
      <p className="dr-chart-note">
        {points.length} drills · latest {last.value}
        {suffix} ·{' '}
        <span className={trend >= 0 ? 'dr-up' : 'dr-down'}>
          {trend >= 0 ? '▲' : '▼'} {Math.abs(trend)}
          {suffix} since the first
        </span>
      </p>
    </div>
  )
}

/** How hard the last fortnight's questions have been, as stacked bars. */
function DifficultyBars({ rows }: { rows: { date: string; EASY: number; MEDIUM: number; HARD: number }[] }) {
  const COLORS = { EASY: '#34d399', MEDIUM: '#fbbf24', HARD: '#f87171' }
  return (
    <div className="dr-diffbars">
      <div className="dr-diffbars-rows">
        {rows.map(r => {
          const total = r.EASY + r.MEDIUM + r.HARD || 1
          return (
            <div key={r.date} className="dr-diffbar" title={`${drillDateLabel(r.date)}: ${r.EASY} easy, ${r.MEDIUM} medium, ${r.HARD} hard`}>
              {(['HARD', 'MEDIUM', 'EASY'] as const).map(band =>
                r[band] > 0 ? (
                  <span
                    key={band}
                    className="dr-diffbar-seg"
                    style={{ height: `${(r[band] / total) * 100}%`, background: COLORS[band] }}
                  />
                ) : null,
              )}
            </div>
          )
        })}
      </div>
      <div className="dr-legend">
        {(['EASY', 'MEDIUM', 'HARD'] as const).map(band => (
          <span key={band} className="dr-legend-item">
            <span className="dr-legend-dot" style={{ background: COLORS[band] }} aria-hidden="true" />
            {band[0] + band.slice(1).toLowerCase()}
          </span>
        ))}
      </div>
      <p className="dr-legend-note">
        As your mastery of a concept rises, the engine asks it harder. A column shifting upward is progress.
      </p>
    </div>
  )
}
