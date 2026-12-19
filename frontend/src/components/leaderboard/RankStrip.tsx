import { Link } from 'react-router-dom'
import { getTier } from '../../lib/tiers'
import { rankLabel, type Placing } from '../../lib/leaderboard'
import { examLabel } from '../ExamBadge'
import type { Exam } from '../../lib/types'

/**
 * Where the reader stands on the ladder they are looking at.
 *
 * Three figures, from the one server answer the table is ranked by, so the
 * card and the rows cannot disagree. The card it replaces read
 * `stats.globalRank` — a whole-platform placing over `users.rating` — and so
 * said "#38 of 38" above a table of 34, and kept saying it while CAT was
 * selected and the CAT ladder was empty.
 *
 * Peak rating, best contest rank and the rating chart are gone from here;
 * they live on the profile this links to. They are a record of a candidate's
 * history, not of where they stand today, and they were the bulk of the
 * height between the heading and the rankings.
 */
export default function RankStrip({
  placing, exam, signedIn, onHelp,
}: {
  placing: Placing | null
  exam: Exam
  signedIn: boolean
  onHelp: () => void
}) {
  if (!signedIn) {
    return (
      <section className="lbx-strip lbx-strip-guest" aria-label="Your standing">
        <p className="lbx-guest-line">Sit a rated contest to take a place on this ladder.</p>
        <div className="lbx-strip-links">
          <Link className="lbx-go is-primary" to="/register">Create an account <span aria-hidden="true">→</span></Link>
          <Link className="lbx-go" to="/login">Log in</Link>
        </div>
      </section>
    )
  }

  if (!placing) {
    return (
      <section className="lbx-strip" aria-label="Your standing">
        <div className="db-skel" style={{ height: 40, width: '100%' }} />
      </section>
    )
  }

  /* Never rated on this ladder. A seeded 1500 is not a placing, and showing
     it with a rank was the whole of the "zero-contest Specialists" problem —
     28 of the 34 SSC rows were accounts that had never sat a contest. */
  if (!placing.rated) {
    return (
      <section className="lbx-strip lbx-strip-unrated" aria-label="Your standing">
        <div className="lbx-stat">
          <span className="lbx-stat-label">Your {examLabel(exam)} rating</span>
          <b>Not rated</b>
        </div>
        <p className="lbx-unrated-why">
          {placing.period === 'all'
            ? `No rated ${examLabel(exam)} contest yet, so you are not on this ladder.`
            : `You were not rated in this period. Your overall standing is on the Overall board.`}
        </p>
        <div className="lbx-strip-links">
          <Link className="lbx-go" to={`/contests?exam=${exam}`}>
            Browse {examLabel(exam)} contests <span aria-hidden="true">→</span>
          </Link>
          <button type="button" className="lbx-help-btn" onClick={onHelp}>How rating works</button>
        </div>
      </section>
    )
  }

  const tier = placing.rating !== null ? getTier(placing.rating) : null

  return (
    <section className="lbx-strip" aria-label="Your standing">
      <div className="lbx-stat">
        <span className="lbx-stat-label">Your rank</span>
        <b>{rankLabel(placing.rank, placing.total)}</b>
        <span className="lbx-stat-sub">{examLabel(exam)}</span>
      </div>
      <div className="lbx-stat">
        <span className="lbx-stat-label">Rating</span>
        <b style={tier ? { color: tier.dark } : undefined}>
          {placing.rating?.toLocaleString('en-IN') ?? '—'}
          {tier && <span className="lbx-stat-tier">{tier.label}</span>}
        </b>
      </div>
      <div className="lbx-stat">
        <span className="lbx-stat-label">Rated contests</span>
        <b>{placing.contests}</b>
      </div>
      <div className="lbx-strip-links">
        <Link className="lbx-link" to="/profile">View profile</Link>
        <button type="button" className="lbx-help-btn" onClick={onHelp}>How rating works</button>
      </div>
    </section>
  )
}
