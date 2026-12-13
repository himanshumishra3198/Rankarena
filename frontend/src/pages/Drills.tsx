import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import LandingFooter from '../components/landing/LandingFooter'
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
        <header className="mk-head">
          <span className="mk-badge">Daily Drills</span>
          <h1 className="mk-title">Your training record</h1>
          <p className="mk-sub">
            A drill a day, built from what you got wrong, what you are due to revise and what you have not met
            yet. Nothing here touches your contest rating — it is a different kind of number.
          </p>
        </header>

        {/* Which exam's record. */}
        <div className="dr-exam-pick" role="group" aria-label="Examination">
          {EXAM_KEYS.map(e => (
            <button
              key={e}
              type="button"
              className={`mk-chip ${exam === e ? 'is-on' : ''}`}
              aria-pressed={exam === e}
              disabled={savingExam}
              onClick={() => chooseExam(e)}
            >
              {examLabel(e)}
            </button>
          ))}
          <span className="dr-exam-note">Progress is kept separately for each examination.</span>
        </div>

        <DailyDrill />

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
          {/* A page rather than a tab: the tree is the whole syllabus, not
              one of this page's panels, and it has its own exam picker. */}
          <Link className="dr-tree-link" to="/skill-tree">Skill tree &rarr;</Link>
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
              <Panel title="Overview">
                <p className="db-empty-line">
                  No finished drills yet. Complete today's and this page starts filling in — accuracy over time,
                  which concepts are moving, and the streak.
                </p>
              </Panel>
            ) : (
              <>
                <div className="dr-tiles">
                  <Tile value={String(stats.streak)} label="Current streak" hint={`Longest ${stats.longestStreak}`} />
                  <Tile value={String(stats.totalDrillsCompleted)} label="Drills completed" />
                  <Tile value={String(stats.totalQuestionsAttempted)} label="Questions solved" />
                  <Tile
                    value={
                      stats.totalQuestionsAttempted
                        ? `${Math.round((stats.totalCorrect / stats.totalQuestionsAttempted) * 100)}%`
                        : '—'
                    }
                    label="Overall accuracy"
                    hint={`Best drill ${stats.bestAccuracy}%`}
                  />
                  <Tile value={String(stats.conceptsMastered)} label="Concepts mastered" hint={`of ${stats.conceptsTouched} met`} />
                  <Tile value={String(stats.conceptsDue)} label="Due for revision" />
                </div>

                <Panel title="Training activity">
                  <ActivityHeatmap heatmap={stats.activity} />
                  <p className="dr-legend-note">One square per day, shaded by how many drill questions you answered.</p>
                </Panel>

                <div className="db-grid-2">
                  <Panel title="Accuracy over time">
                    {stats.accuracyOverTime.length < 2 ? (
                      <p className="db-empty-line">Two drills are needed before there is a trend to draw.</p>
                    ) : (
                      <Sparkline
                        points={stats.accuracyOverTime.map(p => ({ label: p.date, value: p.accuracy }))}
                        suffix="%"
                      />
                    )}
                  </Panel>

                  <Panel title="Difficulty you are being asked">
                    {stats.difficultyOverTime.length === 0 ? (
                      <p className="db-empty-line">Nothing to show yet.</p>
                    ) : (
                      <DifficultyBars rows={stats.difficultyOverTime.slice(-14)} />
                    )}
                  </Panel>
                </div>

                <Panel title="Mastery by section">
                  {stats.subjectMastery.length === 0 ? (
                    <p className="db-empty-line">Nothing recorded yet.</p>
                  ) : (
                    <ul className="dr-subjects">
                      {stats.subjectMastery.map(s => (
                        <li key={s.subject} className="dr-subject">
                          <span className="dr-subject-name" style={{ color: SUBJECT_COLOR[s.subject] }}>
                            {SUBJECT_LABEL[s.subject] ?? s.subject}
                          </span>
                          <span className="dr-subject-meta">
                            {s.concepts} concept{s.concepts === 1 ? '' : 's'} · {s.attempts} attempt
                            {s.attempts === 1 ? '' : 's'}
                            {s.accuracy !== null && ` · ${s.accuracy}% accurate`}
                          </span>
                          <span className="dr-meter">
                            <span
                              className="dr-meter-fill"
                              style={{ width: `${s.averageMastery}%`, background: masteryColor(s.averageMastery) }}
                            />
                          </span>
                          <span className="dr-subject-score">{s.averageMastery}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Panel>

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
        )}
      </main>

      <LandingFooter />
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

function Tile({ value, label, hint }: { value: string; label: string; hint?: string }) {
  return (
    <div className="dr-tile">
      <span className="dr-tile-value">{value}</span>
      <span className="dr-tile-label">{label}</span>
      {hint && <span className="dr-tile-hint">{hint}</span>}
    </div>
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
