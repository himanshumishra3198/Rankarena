import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import LandingFooter from '../components/landing/LandingFooter'
import { QuestionContext } from '../components/QuestionContent'
import { RichText } from '../components/RichText'
import LanguageToggle from '../components/LanguageToggle'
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
  usePageMeta('Drill summary — RankArena', 'How your daily drill went.')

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

  return (
    <div className="lp db-page">
      <LandingNav active="Daily Drill" />

      <main className="lp-shell dr-result">
        <header className="dr-result-head">
          <div>
            <span className="dr-kicker">
              {data.drillDate === today ? "Today's drill" : `Drill of ${drillDateLabel(data.drillDate)}`}
            </span>
            <h1 className="dr-result-title">
              {data.status === 'EXPIRED' && unfinished
                ? 'Drill closed unfinished'
                : unfinished
                  ? 'Drill in progress'
                  : 'Daily Drill completed'}
            </h1>
          </div>
          {data.streak > 0 && (
            <div className="dr-streak dr-streak-lg">
              <span className="dr-streak-flame" aria-hidden="true">🔥</span>
              <span className="dr-streak-n">{data.streak}</span>
              <span className="dr-streak-label">day streak</span>
            </div>
          )}
        </header>

        {/* ── The headline figures ───────────────────────────────────── */}
        <div className="dr-score">
          <div className="dr-score-main">
            <span className="dr-score-big">
              {data.correct} <span className="dr-score-of">/ {data.answered}</span>
            </span>
            <span className="dr-score-label">correct</span>
          </div>
          <div className="dr-score-stats">
            <Stat value={`${data.accuracy}%`} label="Accuracy" />
            <Stat value={duration(data.totalSeconds)} label="Total time" />
            <Stat value={duration(data.averageSeconds)} label="Per question" />
            <Stat value={String(data.skipped)} label="Skipped" />
            <Stat value={String(data.wrong)} label="Incorrect" />
          </div>
        </div>

        {unfinished && (
          <p className="dr-note">
            {data.status === 'EXPIRED'
              ? `The day ended with ${data.totalQuestions - data.answered} question${data.totalQuestions - data.answered === 1 ? '' : 's'} unanswered. They are below with their solutions — nothing was marked against you for them.`
              : `${data.totalQuestions - data.answered} question${data.totalQuestions - data.answered === 1 ? '' : 's'} still to go.`}
          </p>
        )}

        {/* ── What moved ─────────────────────────────────────────────── */}
        <div className="db-grid-2 dr-result-grid">
          <section className="db-card">
            <header className="db-card-head">
              <h2 className="db-card-title">Mastery changes</h2>
            </header>
            {improved.length === 0 ? (
              <p className="db-empty-line">
                Nothing moved upwards this time. Mastery is built from several attempts, so one session on a
                concept you are still learning can read as no change at all.
              </p>
            ) : (
              <ul className="dr-moves">
                {improved.map(c => (
                  <li key={c.conceptId} className="dr-move">
                    <span className="dr-move-dot" style={{ background: SUBJECT_COLOR[c.subject] }} aria-hidden="true" />
                    <Link to={`/drills/mastery/${c.conceptId}`} className="dr-move-name">
                      {c.label}
                    </Link>
                    <span className="dr-move-delta is-up">{signed(c.delta)}</span>
                    {c.masteryScore !== null && (
                      <span className="dr-move-score" style={{ color: masteryColor(c.masteryScore) }}>
                        {c.masteryScore} · {c.level.name}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="db-card">
            <header className="db-card-head">
              <h2 className="db-card-title">Needs more practice</h2>
            </header>
            {data.needsPractice.length === 0 ? (
              <p className="db-empty-line">
                Nothing missed. {data.answered === data.totalQuestions ? 'A clean sheet.' : ''}
              </p>
            ) : (
              <>
                <ul className="dr-moves">
                  {data.needsPractice.map(c => (
                    <li key={c.conceptId} className="dr-move">
                      <span className="dr-move-dot" style={{ background: SUBJECT_COLOR[c.subject] }} aria-hidden="true" />
                      <Link to={`/drills/mastery/${c.conceptId}`} className="dr-move-name">
                        {c.label}
                      </Link>
                      <span className="dr-move-missed">
                        {c.missed} missed
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="dr-promise">
                  Your next drills will carry more questions from {data.needsPractice.length === 1 ? 'this concept' : 'these concepts'}, at a level
                  you can build from.
                </p>
              </>
            )}
          </section>
        </div>

        {/* ── Review ─────────────────────────────────────────────────── */}
        <section className="db-card dr-review">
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
                      {q.text && <RichText as="div" className="dr-q-text" html={q.text} />}

                      <div className="dr-opts dr-opts-review">
                        {OPTIONS.map(opt => {
                          const isKey =
                            q.questionType === 'MSQ'
                              ? (q.correctOptions ?? []).includes(opt)
                              : opt === q.correctOption
                          const isPicked = hasOption(given, opt)
                          return (
                            <div
                              key={opt}
                              className={`dr-opt ${isKey ? 'is-correct' : isPicked ? 'is-wrong' : ''}`}
                            >
                              <span className="dr-opt-letter">{opt}</span>
                              <span className="dr-opt-text">
                                <RichText html={optionText(q, opt)} />
                              </span>
                              {isKey && <span className="opt-tag correct-tag">✓ Correct</span>}
                              {isPicked && !isKey && <span className="opt-tag wrong-tag">Your answer</span>}
                            </div>
                          )
                        })}
                      </div>

                      {q.solution ? (
                        <div className="qd-solution dr-solution">
                          <div className="qd-solution-title">💡 Solution</div>
                          <RichText as="div" className="sol-explain-text" html={q.solution} />
                        </div>
                      ) : (
                        <p className="qd-no-solution">No written solution has been added for this one yet.</p>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
        </section>

        <footer className="dr-result-foot">
          <Link to="/" className="lp-btn lp-btn-ghost">
            Back to dashboard
          </Link>
          <Link to="/drills" className="lp-btn lp-btn-primary">
            Progress &amp; history <span aria-hidden="true">→</span>
          </Link>
        </footer>
      </main>

      <LandingFooter />
    </div>
  )
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="dr-stat">
      <span className="dr-stat-value">{value}</span>
      <span className="dr-stat-label">{label}</span>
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
