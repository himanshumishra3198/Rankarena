import { Link } from 'react-router-dom'
import { contestPhase, type Contest } from '../../lib/types'
import type { ContestFallback } from '../../lib/dashboard'

/**
 * The contest slot.
 *
 * Shows a real event when one exists and a neutral invitation when none
 * does. There is deliberately no countdown in the fallback: a dashboard that
 * manufactures urgency for an event that has not been scheduled is lying to
 * make itself feel livelier.
 *
 * A contest urgent enough to act on has already been promoted to the primary
 * action above, so this card never repeats it.
 */
export default function ContestOpportunity({
  contest, fallback,
}: {
  contest: Contest | null
  /** What to offer instead, when nothing is scheduled. */
  fallback: ContestFallback
}) {
  if (!contest) {
    // No scheduled contest. Offer the reader's own finished paper, then the
    // archive, then nothing — rather than a dead end that reads "nothing
    // scheduled" and stops. There are no virtual contests to offer, so this
    // never pretends a past contest can be re-entered under its clock.
    if (fallback.kind === 'REVIEW') {
      return (
        <section className="dh-opp">
          <h3 className="dh-opp-title">Contest arena</h3>
          <p className="dh-opp-lead">{fallback.contest.title}</p>
          <p className="dh-opp-meta">
            No contest scheduled.
            {fallback.contest.myRank != null && (
              <>
                <span className="dh-dot" aria-hidden="true">·</span>
                You finished #{fallback.contest.myRank}
                {fallback.contest.myTotalParticipants != null && ` of ${fallback.contest.myTotalParticipants}`}
              </>
            )}
          </p>
          <Link className="dh-opp-link" to={`/contests/${fallback.contest.id}/result`}>
            Review your last contest <span aria-hidden="true">→</span>
          </Link>
        </section>
      )
    }

    if (fallback.kind === 'ARCHIVE') {
      return (
        <section className="dh-opp">
          <h3 className="dh-opp-title">Contest arena</h3>
          <p className="dh-opp-lead">Nothing scheduled</p>
          <p className="dh-opp-meta">
            {fallback.count} past contest{fallback.count === 1 ? '' : 's'} to look through. Their
            questions are in the problemset once released.
          </p>
          <Link className="dh-opp-link" to="/contests?tab=past">
            Past contests <span aria-hidden="true">→</span>
          </Link>
        </section>
      )
    }

    return (
      <section className="dh-opp">
        <h3 className="dh-opp-title">Contest arena</h3>
        <p className="dh-opp-lead">No contests yet</p>
        <p className="dh-opp-meta">Rated contests are announced here. Until then, the problemset has every released question.</p>
        <Link className="dh-opp-link" to="/practice">Browse problems <span aria-hidden="true">→</span></Link>
      </section>
    )
  }

  const phase = contestPhase(contest)
  const when = new Date(contest.startTime).toLocaleString('en-IN', {
    weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })

  return (
    <section className="dh-opp">
      <h3 className="dh-opp-title">Contest arena</h3>
      <p className="dh-opp-lead">{contest.title}</p>
      <p className="dh-opp-meta">
        {phase === 'live' ? 'Running now' : when}
        <span className="dh-dot" aria-hidden="true">·</span>
        {contest.durationMinutes} min
        <span className="dh-dot" aria-hidden="true">·</span>Rated
      </p>
      {contest.hasJoined && <p className="dh-opp-note">You&rsquo;re registered</p>}
      <Link className="dh-opp-link" to={`/contests/${contest.id}`}>
        {contest.hasJoined ? 'View contest' : 'See details'} <span aria-hidden="true">→</span>
      </Link>
    </section>
  )
}
