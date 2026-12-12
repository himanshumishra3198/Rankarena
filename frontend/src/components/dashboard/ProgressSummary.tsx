import { Link } from 'react-router-dom'
import { getTier } from '../../lib/tiers'
import type { ProfileData } from './types'

/**
 * Three numbers, separated by rules rather than boxed into cards.
 *
 * The page used to carry a rating card, a rank card, a mock-count card, a
 * contest-count card, a full rating chart, a subject breakdown, a contest
 * journey panel, a heatmap and a badge grid — nine surfaces for what is
 * really one question: how am I doing. This is that question's answer, and
 * one link leads to all of the detail.
 *
 * Each figure is labelled with what it actually measures, and rank carries
 * its denominator. "#1" means nothing without the size of the field it was
 * won in.
 *
 * A rating nobody has played for is not a rating. Everyone starts at 1500,
 * which on a small field sorts a brand-new account above people who have
 * actually competed — so an account with no rated contest behind it is shown
 * as provisional and given no rank at all, rather than being congratulated
 * for arriving.
 */
export default function ProgressSummary({ p }: { p: ProfileData }) {
  const { user, stats } = p
  const tier = getTier(user.rating)
  const rated = stats.totalContests > 0

  return (
    <section className="dh-progress">
      <header className="dh-progress-head">
        <h2 className="dh-section-title">Your progress</h2>
        <Link className="dh-more" to="/profile">View full performance <span aria-hidden="true">→</span></Link>
      </header>

      <div className="dh-metrics">
        <div className="dh-metric">
          <b style={rated ? { color: tier.fg } : undefined}>{user.rating}</b>
          <span>Contest rating</span>
          <small>{rated ? tier.label : 'Provisional'}</small>
        </div>
        <div className="dh-metric">
          <b>{rated && stats.globalRank !== null ? `#${stats.globalRank}` : '—'}</b>
          <span>Global rank</span>
          {/* The denominator always: a rank without a field size is not a
              fact a reader can weigh. */}
          <small>
            {!rated
              ? 'After your first contest'
              : stats.totalRanked
                ? `of ${stats.totalRanked.toLocaleString('en-IN')}`
                : 'unranked'}
          </small>
        </div>
        <div className="dh-metric">
          <b>{stats.totalSolved.toLocaleString('en-IN')}</b>
          <span>Questions solved</span>
          <small>{stats.totalContests} contests · {stats.totalMocks} mocks</small>
        </div>
      </div>
    </section>
  )
}
