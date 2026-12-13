import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import LandingFooter from '../components/landing/LandingFooter'
import { QuestionContext } from '../components/QuestionContent'
import { RichText } from '../components/RichText'
import LanguageToggle from '../components/LanguageToggle'
import DrillProgress from '../components/drills/DrillProgress'
import { segmentState } from '../components/drills/segments'
import { getPreferredLanguage, setPreferredLanguage, type Language } from '../lib/language'
import { SUBJECT_COLOR, SUBJECT_SHORT, titleCase } from '../lib/practice'
import { hasOption, OPTIONS, type Answer } from '../lib/answers'
import {
  duration,
  drillDateLabel,
  istToday,
  masteryColor,
  REASON_COLOR,
  REASON_LABEL,
  signed,
  type DrillResultResponse,
} from '../lib/drills'

/**
 * The drill summary, and the review.
 *
 * Two jobs. The top of the page answers "how did that go" in figures a
 * candidate can act on — accuracy, time, which concepts moved and which need
 * more work. The bottom is the question-by-question review, which is where
 * the learning actually happens and the reason a drill keeps its snapshot
 * for ever.
 *
 * Every mastery figure on this page was calculated by the engine when the
 * answer was submitted and stored on the attempt. None of it is computed
 * here, and none of it is nominal: a concept that did not move says nothing
 * rather than showing an invented +0.
 */
export default function DrillResult() {
  const { id } = useParams<{ id: string }>()
  usePageMeta('Drill summary — RankArenas', 'How your daily drill went.')

  const [data, setData] = useState<DrillResultResponse | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [language, setLanguage] = useState<Language>(getPreferredLanguage)
  const [open, setOpen] = useState<Set<number>>(new Set())

  // Switching language re-reads the same drill, so the summary already on
  // screen stays there until the translated copy arrives rather than
  // blinking back to a skeleton.
  useEffect(() => {
    let cancelled = false
    api
      .get(`/drills/${id}/result`, { params: { language } })
      .then(r => {
        if (cancelled) return
        setData(r.data)
        setState('ready')
      })
      .catch(e => {
        if (cancelled) return
        setError(e?.response?.data?.error ?? "Couldn't load this drill's summary.")
        setState('failed')
      })
    return () => {
      cancelled = true
    }
  }, [id, language])

  function changeLanguage(next: Language) {
    setPreferredLanguage(next)
    setLanguage(next)
  }

  function toggle(position: number) {
    setOpen(prev => {
      const next = new Set(prev)
      if (next.has(position)) next.delete(position)
      else next.add(position)
      return next
    })
  }

  if (state === 'loading') {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell">
          <div className="db-skel" style={{ height: 320, marginTop: 30 }} />
        </main>
      </div>
    )
  }

  if (state === 'failed' || !data) {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell">
          <div className="mk-empty" style={{ marginTop: 40 }}>
            <div className="mk-empty-icon" aria-hidden="true">🎯</div>
            <p className="mk-empty-title">{error}</p>
            <Link to="/drills" className="lp-btn lp-btn-primary lp-btn-sm">
              Progress &amp; history
            </Link>
          </div>
        </main>
        <LandingFooter />
      </div>
    )
  }

  const today = istToday()
  const unfinished = data.answered < data.totalQuestions
  // Only concepts that actually moved, and only in the direction claimed.
  const improved = data.masteryChanges.filter(c => c.delta > 0)
  // Where the concepts this drill touched now stand. Strongest first, capped:
  // a meter per concept for a fifteen-question drill is a wall of bars.
  const snapshot = data.masteryChanges
    .filter(c => c.masteryScore !== null)
    .sort((a, b) => (b.masteryScore ?? 0) - (a.masteryScore ?? 0))
    .slice(0, 4)

  return (
    <div className="lp db-page">
      <LandingNav active="Daily Drill" />

      <main className="lp-shell dr-result">
        <header className="dq-head">
          <div className="dq-head-main">
            <span className="dq-crumb">
              Daily Drill <span aria-hidden="true">/</span>{' '}
              {data.drillDate === today ? 'Today' : drillDateLabel(data.drillDate)}
            </span>
            <h1 className="dq-title">
              {data.status === 'EXPIRED' && unfinished
                ? 'Session closed.'
                : unfinished
                  ? 'Session in progress.'
                  : 'Training complete.'}
            </h1>
            <p className="dq-sub">
              {unfinished
                ? 'Everything you answered is recorded below.'
                : 'Nice work. Your next drill will build on today\'s performance.'}
            </p>
          </div>
          {data.streak > 0 && (
            <span className="dq-streak dq-streak-lg">{data.streak}-day streak</span>
          )}
        </header>

        {/* The session, question by question — the same strip as the room,
            now showing every verdict at once. */}
        <div className="dq-progress">
          <div className="dq-progress-top">
            <span className="dq-progress-count">
              <b>{data.answered}</b> of {data.totalQuestions} completed
            </span>
            <span className="dq-progress-meta">
              {unfinished ? 'Unfinished' : 'Session finished'}
            </span>
          </div>
          <DrillProgress
            segments={data.questions.map(r => ({
              position: r.position,
              label: r.conceptLabel,
              state: segmentState(r.attempt?.result),
            }))}
          />
        </div>

        {/* ── The headline figures ───────────────────────────────────── */}
        <div className="dq-tiles">
          <Tile
            value={data.accuracyAnswered === null ? '—' : `${data.accuracyAnswered}%`}
            label="Accuracy (answered)"
            hint={`${data.correct} of ${data.attemptedCount} answered`}
            tone="good"
          />
          <Tile
            value={`${data.correct}/${data.totalQuestions}`}
            label="Correct"
            hint={`${data.wrong} incorrect · ${data.skipped} skipped`}
          />
          <Tile
            value={duration(data.totalSeconds)}
            label="Total time"
            hint={`${duration(data.averageSeconds)} per question`}
          />
          <Tile
            value={`${data.streak} ${data.streak === 1 ? 'day' : 'days'}`}
            label="Daily streak"
            hint={`Personal best: ${data.longestStreak}`}
            tone="streak"
          />
        </div>

        {unfinished && (
          <p className="dr-note">
            {data.status === 'EXPIRED'
              ? `The day ended with ${data.totalQuestions - data.answered} question${data.totalQuestions - data.answered === 1 ? '' : 's'} unanswered. They are below with their solutions — nothing was marked against you for them.`
              : `${data.totalQuestions - data.answered} question${data.totalQuestions - data.answered === 1 ? '' : 's'} still to go.`}
          </p>
        )}

        {/* Only ever rendered when something was actually unlocked. A
            "Milestones" heading over an empty row is a reminder of what you
            have not done. */}
        {data.achievementsEarned.length > 0 && (
          <section className="dq-panel dq-earned">
            <h2 className="dq-panel-title">Unlocked today</h2>
            <ul className="dq-earned-list">
              {data.achievementsEarned.map(a => (
                <li key={a.code} className="dq-earned-item">
                  <span className="dq-earned-icon" aria-hidden="true">{a.icon}</span>
                  <span className="dq-earned-text">
                    <span className="dq-earned-label">{a.label}</span>
                    <span className="dq-earned-desc">{a.description}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* ── What moved, and what comes next ────────────────────────── */}
        <div className="db-grid-2 dq-result-grid">
          <section className="dq-panel dq-panel-lg">
            <h2 className="dq-panel-title">Concepts improved</h2>
            {improved.length === 0 ? (
              <p className="db-empty-line">
                Nothing moved upwards this time. Mastery is built from several attempts, so one session on a
                concept you are still learning can read as no change at all.
              </p>
            ) : (
              <ul className="dq-rows">
                {improved.map(c => (
                  <li key={c.conceptId} className="dq-row">
                    <Link to={`/drills/mastery/${c.conceptId}`} className="dq-row-name">
                      <span className="dq-row-dot" style={{ background: SUBJECT_COLOR[c.subject] }} aria-hidden="true" />
                      {c.label}
                    </Link>
                    <span className="dq-row-value is-up">{signed(c.delta)} mastery</span>
                  </li>
                ))}
              </ul>
            )}

            {snapshot.length > 0 && (
              <>
                <h3 className="dq-panel-sub">Mastery snapshot</h3>
                <ul className="dq-snapshot">
                  {snapshot.map(c => (
                    <li key={c.conceptId} className="dq-snap">
                      <span className="dq-snap-top">
                        <span className="dq-snap-name">{c.label}</span>
                        <span className="dq-snap-score" style={{ color: masteryColor(c.masteryScore!) }}>
                          {c.masteryScore}/100 · {c.level.name}
                        </span>
                      </span>
                      <span className="dq-meter">
                        <span
                          className="dq-meter-fill"
                          style={{ width: `${c.masteryScore}%`, background: masteryColor(c.masteryScore!) }}
                        />
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="dq-panel dq-panel-lg">
            <h2 className="dq-panel-title">Next drill focus</h2>
            {data.nextFocus.length === 0 ? (
              <p className="db-empty-line">
                Nothing is queued for reinforcement. Your next drill will explore concepts you have not met
                yet and push the ones you are strong in.
              </p>
            ) : (
              <>
                <ul className="dq-rows">
                  {data.nextFocus.map(c => (
                    <li key={c.conceptId} className="dq-row">
                      <Link to={`/drills/mastery/${c.conceptId}`} className="dq-row-name">
                        <span className="dq-row-dot" style={{ background: SUBJECT_COLOR[c.subject] }} aria-hidden="true" />
                        {c.label}
                      </Link>
                      <span className={`dq-row-tag is-${c.kind.toLowerCase()}`}>
                        {c.kind === 'REINFORCEMENT' ? 'Reinforcement' : 'Revision due'}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="dq-panel-note">
                  Different questions on the same weak concepts will be prioritised in future drills. Strong
                  areas will progress towards harder questions.
                </p>
              </>
            )}

            <div className="dq-result-cta">
              <a href="#review" className="lp-btn lp-btn-primary">
                Review answers <span aria-hidden="true">→</span>
              </a>
              <Link to="/" className="dq-minor-btn">
                Back to dashboard
              </Link>
            </div>
          </section>
        </div>

        {/* ── Review ─────────────────────────────────────────────────── */}
        <section className="db-card dr-review" id="review">
          <header className="db-card-head">
            <h2 className="db-card-title">Question by question</h2>
            <LanguageToggle value={language} onChange={changeLanguage} />
          </header>

          <ol className="dr-review-list">
            {data.questions.map(row => {
              const q = row.question
              const given = (row.attempt?.answer ?? undefined) as Answer | undefined
              const result = row.attempt?.result ?? 'UNANSWERED'
              const isOpen = open.has(row.position)
              return (
                <li key={row.position} className={`dr-review-row ${resultClass(result)}`}>
                  <button
                    type="button"
                    className="dr-review-top"
                    aria-expanded={isOpen}
                    onClick={() => toggle(row.position)}
                  >
                    <span className="dr-review-n">{row.position}</span>
                    <span className={`dr-review-verdict ${resultClass(result)}`}>
                      {result === 'CORRECT' ? '✓' : result === 'SKIPPED' ? '—' : result === 'INCORRECT' ? '✗' : '·'}
                    </span>
                    <span className="dr-review-concept">{row.conceptLabel}</span>
                    <span className="dr-review-tags">
                      <span className="dr-review-subject" style={{ color: SUBJECT_COLOR[q.subject] }}>
                        {SUBJECT_SHORT[q.subject] ?? q.subject}
                      </span>
                      <span className={`mk-diff mk-diff-${row.difficulty.toLowerCase()}`}>
                        {titleCase(row.difficulty)}
                      </span>
                      <span className="dr-review-reason" style={{ color: REASON_COLOR[row.selectionReason] }}>
                        {REASON_LABEL[row.selectionReason]}
                      </span>
                      {row.attempt && (
                        <span className="dr-review-time">{duration(row.attempt.timeTakenSeconds)}</span>
                      )}
                    </span>
                    <span className="dr-review-chev" aria-hidden="true">{isOpen ? '▴' : '▾'}</span>
                  </button>

                  {isOpen && (
                    <div className="dr-review-body">
                      <QuestionContext q={{ ...q, language }} />
                      {q.imageUrl && (
                        <div className="qd-image">
                          <img src={q.imageUrl} alt="Question diagram" />
                        </div>
                      )}
                      {q.text && <RichText as="div" className="dq-stem" html={q.text} />}

                      {/* The same option rows as the room, so the review
                          reads as the session played back rather than as a
                          second screen with its own conventions. */}
                      <div className="dq-opts">
                        {OPTIONS.map(opt => {
                          const isKey =
                            q.questionType === 'MSQ'
                              ? (q.correctOptions ?? []).includes(opt)
                              : opt === q.correctOption
                          const isPicked = hasOption(given, opt)
                          return (
                            <div
                              key={opt}
                              className={`dq-opt ${isKey ? 'is-correct' : isPicked ? 'is-wrong' : ''}`}
                            >
                              <span className="dq-opt-key" aria-hidden="true">{opt}</span>
                              <span className="dq-opt-text">
                                <RichText html={optionText(q, opt)} />
                              </span>
                              {isKey && <span className="dq-opt-tag is-correct">✓ Correct answer</span>}
                              {isPicked && !isKey && <span className="dq-opt-tag is-wrong">Your answer</span>}
                            </div>
                          )
                        })}
                      </div>

                      {q.solution ? (
                        <div className="dq-feedback">
                          <div className="dq-solution">
                            <span className="dq-solution-label">Solution</span>
                            <RichText as="div" className="dq-solution-text" html={q.solution} />
                          </div>
                        </div>
                      ) : (
                        <p className="dq-no-solution" style={{ marginTop: 14 }}>
                          No written solution has been added for this one yet.
                        </p>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
        </section>

        <footer className="dq-result-foot">
          <span className="dq-muted">Training mastery is separate from your contest rating.</span>
          <Link to="/drills" className="lp-link-arrow">
            Progress &amp; history <span aria-hidden="true">→</span>
          </Link>
        </footer>
      </main>

      <LandingFooter />
    </div>
  )
}

function Tile({
  value,
  label,
  hint,
  tone,
}: {
  value: string
  label: string
  hint?: string
  tone?: 'good' | 'streak'
}) {
  return (
    <div className="dq-tile">
      <span className="dq-tile-label">{label}</span>
      <span className={`dq-tile-value ${tone ? `is-${tone}` : ''}`}>{value}</span>
      {hint && <span className="dq-tile-hint">{hint}</span>}
    </div>
  )
}

function optionText(q: DrillResultResponse['questions'][number]['question'], opt: string): string {
  return ({ A: q.optionA, B: q.optionB, C: q.optionC, D: q.optionD } as Record<string, string>)[opt] ?? ''
}

function resultClass(result: string): string {
  return result === 'CORRECT'
    ? 'is-right'
    : result === 'INCORRECT'
      ? 'is-wrong'
      : result === 'SKIPPED'
        ? 'is-skipped'
        : 'is-unanswered'
}
