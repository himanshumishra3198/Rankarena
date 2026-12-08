import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../../lib/api'
import { getPreferredLanguage } from '../../lib/language'
import { SUBJECT_COLOR, SUBJECT_SHORT } from '../../lib/practice'
import { examLabel } from '../ExamBadge'
import {
  drillCta,
  REASON_COLOR,
  REASON_LABEL,
  type DrillTodayResponse,
} from '../../lib/drills'

/**
 * Today's drill, on the dashboard.
 *
 * The one thing on this page that is different every morning, so it gets the
 * prominent treatment — a full-width panel with its own accent — and says
 * four things and no more: what today is training, how long it will take, how
 * far through it the candidate is, and how many days they have kept it up.
 *
 * Deliberately not a question. The old daily challenge puts a question
 * straight on the dashboard, which is right for one question with no record
 * attached; a drill is a session, and a session belongs behind a button where
 * it can be timed, resumed and reviewed.
 */

export default function DailyDrill() {
  const [data, setData] = useState<DrillTodayResponse | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')

  useEffect(() => {
    let cancelled = false
    api
      .get('/drills/today', { params: { language: getPreferredLanguage() } })
      .then(r => {
        if (cancelled) return
        setData(r.data)
        setState('ready')
      })
      .catch(() => {
        if (!cancelled) setState('failed')
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (state === 'loading') {
    return (
      <section className="db-card dr-card">
        <div className="db-skel" style={{ height: 136 }} />
      </section>
    )
  }

  if (state === 'failed') {
    return (
      <section className="db-card dr-card">
        <header className="db-card-head">
          <h2 className="db-card-title">Daily Drill</h2>
        </header>
        <p className="db-empty-line">Couldn't load today's drill. Your progress is safe — this is just the card failing to fetch.</p>
      </section>
    )
  }

  const drill = data?.drill ?? null

  // Nothing to draw on. Said plainly, with the reason, because a candidate
  // who is told "no questions" and nothing else assumes the feature is broken.
  if (!data?.available) {
    return (
      <section className="db-card dr-card">
        <header className="db-card-head">
          <h2 className="db-card-title">Daily Drill</h2>
          <span className="dr-exam">{examLabel(data?.exam)}</span>
        </header>
        <p className="db-empty-line">
          {data?.reason === 'DISABLED'
            ? 'Daily drills are switched off for this examination at the moment.'
            : 'No drill yet. Drills are built from questions whose paper has finished, so one appears once a contest has run or a mock test has been published.'}
        </p>
        <Link to="/mocks" className="lp-link-arrow db-card-link">
          Practice a mock test instead <span aria-hidden="true">→</span>
        </Link>
      </section>
    )
  }

  if (!drill) return null

  const cta = drillCta(drill)
  const done = drill.status === 'COMPLETED'
  const pct = drill.totalQuestions ? Math.round((drill.answeredCount / drill.totalQuestions) * 100) : 0

  return (
    <section className={`db-card dr-card ${done ? 'is-done' : ''}`}>
      <header className="dr-head">
        <div>
          <span className="dr-kicker">Daily Drill</span>
          <h2 className="dr-title">
            {done
              ? "Today's drill is done."
              : drill.answeredCount > 0
                ? 'Pick up where you left off.'
                : 'Your personalised session is ready.'}
          </h2>
        </div>
        {drill.streak > 0 && (
          <div className="dr-streak" title={`Longest streak: ${drill.longestStreak} days`}>
            <span className="dr-streak-flame" aria-hidden="true">🔥</span>
            <span className="dr-streak-n">{drill.streak}</span>
            <span className="dr-streak-label">day{drill.streak === 1 ? '' : 's'}</span>
          </div>
        )}
      </header>

      <div className="dr-meta">
        <span className="dr-chip">{drill.totalQuestions} questions</span>
        <span className="dr-chip">~{drill.estimatedMinutes} min</span>
        <span className="dr-chip dr-chip-accent">{drill.diagnostic ? 'Diagnostic' : 'Adaptive'}</span>
        <span className="dr-chip">{examLabel(drill.exam)}</span>
      </div>

      {drill.focus.length > 0 && (
        <div className="dr-focus">
          <div className="dr-focus-label">
            {drill.diagnostic ? "Finding your level across" : "Today's focus"}
          </div>
          <ul className="dr-focus-list">
            {drill.focus.map(f => (
              <li key={f.conceptId} className="dr-focus-item">
                <span className="dr-focus-dot" style={{ background: SUBJECT_COLOR[f.subject] }} aria-hidden="true" />
                <span className="dr-focus-name">{f.label}</span>
                <span className="dr-focus-sub">{SUBJECT_SHORT[f.subject] ?? f.subject}</span>
                {!drill.diagnostic && (
                  <span className="dr-focus-why" style={{ color: REASON_COLOR[f.reason] }}>
                    {REASON_LABEL[f.reason]}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="dr-progress">
        <div className="dr-progress-bar">
          <div className="dr-progress-fill" style={{ width: `${pct}%` }} />
        </div>
        <span className="dr-progress-text">
          {drill.answeredCount} / {drill.totalQuestions}
        </span>
      </div>

      {drill.short && (
        <p className="dr-note">
          Today's drill is shorter than usual — there aren't enough questions in the bank for your weaker topics yet.
        </p>
      )}

      <footer className="dr-foot">
        {cta && (
          <Link to={cta.to} className="lp-btn lp-btn-primary dr-go">
            {cta.label} <span aria-hidden="true">→</span>
          </Link>
        )}
        <Link to="/drills" className="lp-link-arrow db-card-link">
          Progress &amp; history <span aria-hidden="true">→</span>
        </Link>
      </footer>
    </section>
  )
}
