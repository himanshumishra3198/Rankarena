import { Link } from 'react-router-dom'
import { SUBJECT_LABEL } from '../../lib/practice'
import type { MockTestListItem } from '../../lib/types'

/**
 * One practice recommendation, chosen by `selectPractice`.
 *
 * One, not a grid. The page previously carried a "recommended practice" hero
 * and a three-card "recommended for you" strip drawn from the same list, so
 * the same paper could appear twice on one screen; the fix is a single card
 * with the duplicate excluded at selection, not a tidier grid.
 *
 * Where a weakness is named, the number that justifies it comes with it.
 * "17%" alone is a claim the reader cannot check; "17% across 35 answered"
 * is a fact they can.
 */
export default function PracticeOpportunity({
  pick,
}: {
  pick: { mock: MockTestListItem; weakSubject: string | null; accuracy: number | null; answered: number } | null
}) {
  if (!pick) {
    return (
      <section className="dh-opp">
        <h3 className="dh-opp-title">Practice</h3>
        <p className="dh-opp-lead">You have sat every published paper.</p>
        <p className="dh-opp-meta">The problemset has every released question, browsable by topic.</p>
        <Link className="dh-opp-link" to="/practice">Browse problems <span aria-hidden="true">→</span></Link>
      </section>
    )
  }

  const { mock, weakSubject, accuracy, answered } = pick

  return (
    <section className="dh-opp">
      <h3 className="dh-opp-title">{weakSubject ? 'Improve a weak area' : 'Try a paper'}</h3>
      <p className="dh-opp-lead">
        {weakSubject ? SUBJECT_LABEL[weakSubject] ?? weakSubject : mock.title}
      </p>
      <p className="dh-opp-meta">
        {weakSubject && <>{mock.title}<span className="dh-dot" aria-hidden="true">·</span></>}
        {mock.questionCount} questions<span className="dh-dot" aria-hidden="true">·</span>{mock.durationMinutes} min
      </p>
      {weakSubject && accuracy !== null && (
        /* Named as accuracy, with the sample size, because "17%" on its own
           could be a score, a mastery figure or a percentile. */
        <p className="dh-opp-note">{accuracy}% accuracy across {answered} answered</p>
      )}
      <Link className="dh-opp-link" to={`/mocks/${mock.id}`}>
        {weakSubject ? `Practise ${SUBJECT_LABEL[weakSubject] ?? weakSubject}` : 'Start this paper'} <span aria-hidden="true">→</span>
      </Link>
    </section>
  )
}
