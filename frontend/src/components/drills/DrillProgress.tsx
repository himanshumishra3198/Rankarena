import type { Segment, SegmentState } from './segments'

/**
 * The session's progress, one segment per question.
 *
 * A continuous bar answers "how far through am I" and nothing else. A
 * training session's progress is not one number — it is a record of what has
 * happened so far, and a candidate glancing up should be able to see three
 * wrong in the middle and a clean run since.
 *
 * Colour is never the only signal. Each segment carries its own label, the
 * strip is a list for a screen reader, and the current question is marked by
 * a ring as well as a hue — so this reads the same to somebody who cannot
 * tell the green from the red.
 */

const WORD: Record<SegmentState, string> = {
  correct: 'correct',
  incorrect: 'incorrect',
  skipped: 'skipped',
  upcoming: 'not reached yet',
}

export default function DrillProgress({
  segments,
  onJump,
}: {
  segments: Segment[]
  /** Given, each answered segment becomes a button back to that question. */
  onJump?: (position: number) => void
}) {
  return (
    <ol className="dq-seg" aria-label="Question progress">
      {segments.map(s => {
        const where = s.current ? ' — you are here' : ''
        const text = `Question ${s.position}, ${s.label} — ${WORD[s.state]}${where}`
        const answered = s.state !== 'upcoming'
        return (
          <li
            key={s.position}
            className={`dq-seg-item is-${s.state} ${s.current ? 'is-current' : ''}`}
            aria-current={s.current ? 'step' : undefined}
          >
            {onJump && answered ? (
              <button
                type="button"
                className="dq-seg-hit"
                aria-label={`${text}. Review it.`}
                title={text}
                onClick={() => onJump(s.position)}
              />
            ) : (
              // Not a button when there is nothing to go to: an upcoming
              // question is not reviewable, and a focusable element that does
              // nothing is worse than none.
              <span className="dq-seg-hit" role="img" aria-label={text} title={text} />
            )}
          </li>
        )
      })}
    </ol>
  )
}
