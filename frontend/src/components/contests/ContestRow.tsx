import { Link } from 'react-router-dom'
import { contestAction, contestHref, fieldLabel } from '../../lib/contests'
import { examLabel } from '../ExamBadge'
import type { Contest } from '../../lib/types'

/**
 * One contest, one line — the Codeforces reading, where a contest list is a
 * table you scan rather than a wall of cards you scroll.
 *
 * The three columns are the same three questions in the same order on every
 * row: when it ran and how big it was, what this reader did in it, and the
 * one thing they can do now. The previous card carried a status chip, a
 * RATED chip, a four-item definition list, a countdown and up to two buttons
 * in a 320px box.
 */
export default function ContestRow({
  c, onJoin, joining, showExam,
}: {
  c: Contest
  onJoin: (c: Contest) => void
  joining: boolean
  /** Only when the catalogue actually spans more than one examination. */
  showExam?: boolean
}) {
  const action = contestAction(c)
  const start = new Date(c.startTime)

  return (
    <li className={`ctx-row is-${action.phase}`}>
      <div className="ctx-row-main">
        <h3 className="ctx-row-title">
          <Link to={contestHref(c)}>{c.title}</Link>
          {action.phase === 'live' && (
            <span className="ctx-state is-live"><i className="ctx-dot" aria-hidden="true" />Live</span>
          )}
        </h3>
        <p className="ctx-row-meta">
          {showExam && <>{examLabel(c.exam ?? 'SSC_CGL')}<span className="ctx-sep" aria-hidden="true">·</span></>}
          <time dateTime={start.toISOString()}>
            {start.toLocaleString('en-IN', {
              day: 'numeric', month: 'short', year: 'numeric',
              hour: 'numeric', minute: '2-digit', hour12: true,
            })}
          </time>
          <span className="ctx-sep" aria-hidden="true">·</span>{c.durationMinutes} min
          {!!c.questionCount && (
            <><span className="ctx-sep" aria-hidden="true">·</span>{plural(c.questionCount, 'question')}</>
          )}
          {/* Registered before the contest, ranked after it — two different
              populations that were printed as one number. */}
          <span className="ctx-sep" aria-hidden="true">·</span>{fieldLabel(c)}
        </p>
      </div>

      {/* The reader's own standing, never a global figure dressed as one. */}
      <p className={`ctx-row-status is-${action.state.toLowerCase()}`}>{action.status}</p>

      {/* Never filled. The one dominant action on this page belongs to the
          event card above; a row full of filled buttons is a page with no
          hierarchy, which is what the grid of cards here used to be. */}
      {action.to
        ? <Link className="ctx-go" to={action.to}>{action.label} <span aria-hidden="true">→</span></Link>
        : (
          <button type="button" className="ctx-go" disabled={joining} onClick={() => onJoin(c)}>
            {joining ? 'Working…' : <>{action.label} <span aria-hidden="true">→</span></>}
          </button>
        )}
    </li>
  )
}

/** A field of one is "1 participant", not "1 participants". */
function plural(n: number, word: string): string {
  return `${n.toLocaleString('en-IN')} ${word}${n === 1 ? '' : 's'}`
}
