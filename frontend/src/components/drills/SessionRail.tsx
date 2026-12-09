import { useEffect, useRef, useState } from 'react'
import { SUBJECT_SHORT } from '../../lib/practice'
import {
  CONCEPT_STATE_COLOR,
  masteryColor,
  signed,
  type ConceptStanding,
  type QuestionFocus,
} from '../../lib/drills'

/**
 * The session rail: what is happening to the candidate as they work.
 *
 * Three panels, in the order they matter while solving — how the session is
 * going, where the current concept stands, and why this question is in front
 * of them. Everything here comes from the server: the mastery score is the
 * stored one, the focus sentence was written against the stored record, and
 * a panel with nothing true to say renders nothing rather than filler.
 *
 * On a narrow screen the whole rail collapses behind one summary row, which
 * is the mobile design: the question keeps the screen, and the statistics are
 * one tap away.
 */

export interface SessionTotals {
  completed: number
  total: number
  correct: number
  incorrect: number
  skipped: number
  /** Consecutive correct answers within this session. */
  streak: number
}

function accuracyOf(t: SessionTotals): number | null {
  const attempted = t.correct + t.incorrect
  return attempted > 0 ? Math.round((t.correct / attempted) * 100) : null
}

export default function SessionRail({
  totals,
  concept,
  focus,
  nextUp,
  /** The movement the last answer caused, while that answer is on screen. */
  lastDelta,
}: {
  totals: SessionTotals
  concept: ConceptStanding | null
  focus: QuestionFocus | null
  nextUp: string | null
  lastDelta: number | null
}) {
  const [open, setOpen] = useState(false)
  const accuracy = accuracyOf(totals)

  return (
    <aside className="dq-rail" aria-label="Session statistics">
      {/* Mobile only: the whole rail behind one row. */}
      <button
        type="button"
        className="dq-rail-toggle"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        <span className="dq-rail-toggle-label">Session stats</span>
        <span className="dq-rail-toggle-value">
          {totals.completed}/{totals.total} · {accuracy === null ? '—' : `${accuracy}%`} accuracy
          <span className="dq-rail-chev" aria-hidden="true">{open ? '▴' : '▾'}</span>
        </span>
      </button>

      <div className={`dq-rail-body ${open ? 'is-open' : ''}`}>
        <section className="dq-panel">
          <h2 className="dq-panel-title">Today's performance</h2>
          <div className="dq-grid">
            <Figure
              label="Accuracy"
              value={accuracy === null ? '—' : `${accuracy}%`}
              tone={accuracy === null ? 'none' : accuracy >= 60 ? 'good' : 'bad'}
            />
            <Figure label="Completed" value={`${totals.completed}/${totals.total}`} />
            <Figure label="Correct" value={String(totals.correct)} tone="good" />
            <Figure label="Incorrect" value={String(totals.incorrect)} tone="bad" />
          </div>
          <div className="dq-panel-foot">
            <span className={totals.streak > 0 ? 'dq-run' : 'dq-run is-none'}>
              {totals.streak} correct in a row
            </span>
            <span className="dq-muted">{totals.skipped} skipped</span>
          </div>
        </section>

        {concept && (
          <section className="dq-panel">
            <h2 className="dq-panel-title">Concept mastery</h2>
            <div className="dq-concept-row">
              <span className="dq-concept-name">{concept.label}</span>
              <span className="dq-concept-score">{concept.masteryScore}/100</span>
            </div>
            <MasteryBar score={concept.masteryScore} />
            <div className="dq-panel-foot">
              <span className="dq-muted">{concept.level.name}</span>
              {lastDelta !== null && lastDelta !== 0 ? (
                <span className={lastDelta > 0 ? 'dq-delta is-up' : 'dq-delta is-down'}>
                  {signed(lastDelta)} this answer
                </span>
              ) : (
                <span style={{ color: CONCEPT_STATE_COLOR[concept.state] }}>{concept.stateLabel}</span>
              )}
            </div>
            {concept.totalAttempts > 0 && (
              <p className="dq-concept-meta">
                {concept.correctAttempts} of {concept.totalAttempts} right on this concept ·{' '}
                {SUBJECT_SHORT[concept.subject] ?? concept.subject}
              </p>
            )}
          </section>
        )}

        {/* Rendered only when the server had something true to say. A panel
            headed "Training focus" with invented copy under it is exactly
            what this feature is not allowed to do. */}
        {(focus?.detail || nextUp) && (
          <section className="dq-panel">
            <h2 className="dq-panel-title">Training focus</h2>
            {focus?.detail && <p className="dq-focus-text">{focus.detail}</p>}
            {nextUp && (
              <div className="dq-panel-foot">
                <span className="dq-muted">Next up</span>
                <span className="dq-next">{nextUp}</span>
              </div>
            )}
          </section>
        )}
      </div>
    </aside>
  )
}

function Figure({
  label,
  value,
  tone = 'none',
}: {
  label: string
  value: string
  tone?: 'good' | 'bad' | 'none'
}) {
  return (
    <div className="dq-figure">
      <span className="dq-figure-label">{label}</span>
      <span className={`dq-figure-value is-${tone}`}>{value}</span>
    </div>
  )
}

/**
 * The mastery meter, animated on change.
 *
 * The animation is the point of the panel: a bar that jumps is a number, a
 * bar that slides is progress. It eases from the previous value rather than
 * from zero, so a re-render does not replay the whole fill — and it is
 * skipped entirely for anyone who has asked for reduced motion.
 */
function MasteryBar({ score }: { score: number }) {
  const [shown, setShown] = useState(score)
  const previous = useRef(score)

  useEffect(() => {
    if (previous.current === score) return
    previous.current = score
    // Always a frame behind, so the CSS transition has a value to move from
    // — and so the write is never synchronous inside the effect. Reduced
    // motion is handled in CSS, where the transition itself is switched off.
    const id = requestAnimationFrame(() => setShown(score))
    return () => cancelAnimationFrame(id)
  }, [score])

  return (
    <div
      className="dq-meter"
      role="progressbar"
      aria-valuenow={score}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Concept mastery"
    >
      <div
        className="dq-meter-fill"
        style={{ width: `${shown}%`, background: masteryColor(score) }}
      />
    </div>
  )
}
