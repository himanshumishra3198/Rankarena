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
 * Two panels, in the order they matter while solving — how the session is
 * going, and where the current concept stands with the one reason this
 * question is in front of them. Everything here comes from the server: the
 * mastery score is the stored one and the reason was written against the
 * stored record.
 *
 * A concept nobody has been asked about shows "Not assessed" and no number.
 * It used to show 0/100, an empty bar and "Beginner" alongside those words —
 * three ways of describing a measured low ability, for a concept that has
 * not been measured at all.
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
  elapsed,
  /** The movement the last answer caused, while that answer is on screen. */
  lastDelta,
}: {
  totals: SessionTotals
  concept: ConceptStanding | null
  focus: QuestionFocus | null
  /** Session time so far, pre-formatted. The header's clock is the question's. */
  elapsed: string | null
  lastDelta: number | null
}) {
  const [open, setOpen] = useState(false)
  const accuracy = accuracyOf(totals)
  /* The server returns 'NEW' exactly when `totalAttempts === 0`. Both are
     checked, so neither a stale state nor a stale count can reintroduce a
     score for a concept nobody has been asked about. */
  const assessed = Boolean(concept && concept.totalAttempts > 0 && concept.state !== 'NEW')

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
          <h2 className="dq-panel-title">Session progress</h2>
          <p className="dq-count">
            {totals.completed}<span className="dq-count-of">/{totals.total}</span>
          </p>
          {/* Before the first answer there is nothing to count. Six zeros and
              a dash told the learner less than one sentence does, and read as
              a scoreboard on a page that is not a test. */}
          {totals.completed === 0 ? (
            <p className="dq-pre">Accuracy appears after your first answer.</p>
          ) : (
            <>
              <p className="dq-tally">
                <span className="is-good">{totals.correct} correct</span>
                <span className="dq-dot" aria-hidden="true">·</span>
                <span className="is-bad">{totals.incorrect} incorrect</span>
                {totals.skipped > 0 && (
                  <>
                    <span className="dq-dot" aria-hidden="true">·</span>
                    <span>{totals.skipped} skipped</span>
                  </>
                )}
              </p>
              {accuracy !== null && (
                <p className="dq-acc">
                  {accuracy}% accuracy
                  <span className="dq-muted"> across {totals.correct + totals.incorrect} answered</span>
                </p>
              )}
            </>
          )}
          {elapsed !== null && (
            /* Session time lives here; the header's clock is the question's.
               One figure labelled "elapsed" served as both and changed
               meaning as the session went on. */
            <p className="dq-session-time">
              <span className="dq-muted">Session time</span> <span className="lp-num">{elapsed}</span>
            </p>
          )}
        </section>

        {concept && (
          <section className="dq-panel">
            <h2 className="dq-panel-title">Concept mastery</h2>
            <p className="dq-concept-name">{concept.label}</p>

            {assessed ? (
              <>
                <div className="dq-concept-row">
                  <span className="dq-concept-score">{concept.masteryScore}<span className="dq-of">/100</span></span>
                  {lastDelta !== null && lastDelta !== 0 && (
                    <span className={lastDelta > 0 ? 'dq-delta is-up' : 'dq-delta is-down'}>
                      {signed(lastDelta)} this answer
                    </span>
                  )}
                </div>
                <MasteryBar score={concept.masteryScore} />
                <p className="dq-panel-foot">
                  <span className="dq-muted">{concept.level.name}</span>
                  <span style={{ color: CONCEPT_STATE_COLOR[concept.state] }}>{concept.stateLabel}</span>
                </p>
                <p className="dq-concept-meta">
                  {concept.correctAttempts} of {concept.totalAttempts} right on this concept ·{' '}
                  {SUBJECT_SHORT[concept.subject] ?? concept.subject}
                </p>
              </>
            ) : (
              /* No evidence yet. A score of 0, a bar at zero and the label
                 "Beginner" all describe a measured low ability, which is a
                 different thing from never having been asked — and the panel
                 was showing all three beside the words "Not assessed". */
              <p className="dq-unassessed">Not assessed</p>
            )}

            {/* The one selection reason, here rather than in a panel of its
                own: "Finding your level" sat on the question card while
                "Training focus" repeated it in longer words below. */}
            {focus?.detail && <p className="dq-why">{focus.detail}</p>}
          </section>
        )}
      </div>
    </aside>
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
