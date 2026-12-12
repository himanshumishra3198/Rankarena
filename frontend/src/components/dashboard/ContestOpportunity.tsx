import { Link } from 'react-router-dom'
import { contestPhase, type Contest } from '../../lib/types'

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
export default function ContestOpportunity({ contest }: { contest: Contest | null }) {
  if (!contest) {
    return (
      <section className="dh-opp">
        <h3 className="dh-opp-title">Contest arena</h3>
        <p className="dh-opp-lead">Rated contests</p>
        <p className="dh-opp-meta">Nothing scheduled right now.</p>
        <Link className="dh-opp-link" to="/contests">Explore contests <span aria-hidden="true">→</span></Link>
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
