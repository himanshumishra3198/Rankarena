import { Link } from 'react-router-dom'
import { SUBJECT_LABEL } from '../../lib/practice'
import { attemptAction } from '../../lib/mocks'
import type { MockDraft } from '../../lib/mockDrafts'
import type { MockTestListItem } from '../../lib/types'

/**
 * One paper, in one row.
 *
 * Title, subject, difficulty, length, and what *this reader* has done with
 * it — followed by the one action that state allows. Global participation
 * is not here: how many other people sat a paper is not a fact about the
 * reader, and it was printed in the same breath as their own status.
 *
 * The recommended paper is this same row with a border and a reason, never
 * a second copy of it somewhere else on the page.
 */
export default function MockRow({
  m, draft, recommended, reason,
}: {
  m: MockTestListItem
  draft: MockDraft | undefined
  recommended: boolean
  reason: string | null
}) {
  const action = attemptAction(m, draft)

  return (
    <li className={`mkx-row ${recommended ? 'is-pinned' : ''}`}>
      <div className="mkx-row-main">
        {recommended && reason && (
          <p className="mkx-why">
            <span className="mkx-why-tag">Recommended</span> {reason}
          </p>
        )}
        <h3 className="mkx-row-title">{m.title}</h3>
        <p className="mkx-row-meta">
          {SUBJECT_LABEL[m.subject] ?? m.subject}
          {m.difficulty && <><span className="mkx-dot" aria-hidden="true">·</span>{title(m.difficulty)}</>}
          <span className="mkx-dot" aria-hidden="true">·</span>{m.questionCount} questions
          <span className="mkx-dot" aria-hidden="true">·</span>{m.durationMinutes} min
        </p>
        <p className={`mkx-row-status is-${action.state.toLowerCase()}`}>{action.status}</p>
      </div>
      <Link className={`mkx-go ${recommended ? 'is-primary' : ''}`} to={action.to}>
        {action.label} <span aria-hidden="true">→</span>
      </Link>
    </li>
  )
}

function title(s: string): string {
  return s.charAt(0) + s.slice(1).toLowerCase()
}
