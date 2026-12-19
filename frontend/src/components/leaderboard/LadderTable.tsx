import { Link } from 'react-router-dom'
import { getTier } from '../../lib/tiers'
import { deltaClass, deltaColumn, deltaOf, formatDelta, type LeaderEntry, type Period } from '../../lib/leaderboard'

/**
 * The ladder, as a table.
 *
 * A real `<table>` with a real `<thead>`: these are six columns of the same
 * six facts on every row, and a screen reader should hear which column it is
 * in. The previous markup was nested divs with a row of `<span>` headings,
 * so every cell was read as loose text.
 *
 * Rank comes from the server's `RANK()`, so ties share a place and the next
 * rank skips — 1, 2, 2, 4 — and it stays the same number when a search
 * narrows the list, because a rank is a position on the ladder rather than
 * an index into whatever happens to be on screen.
 *
 * On a phone the same table reflows: rank and identity on one line, rating
 * and its delta beneath, and the two secondary columns are dropped from the
 * row rather than squeezed — they are on the profile the name links to.
 */
export default function LadderTable({
  entries, period, meId, highlightId,
}: {
  entries: LeaderEntry[]
  period: Period
  meId: string | null
  /** Set by Find my rank so the row can be found after the jump. */
  highlightId: string | null
}) {
  const delta = deltaColumn(period)

  return (
    <div className="lbx-table-wrap">
      <table className="lbx-table">
        <caption className="dq-sr">
          Rankings, ordered by rating. Equal ratings share a rank.
        </caption>
        <thead>
          <tr>
            <th scope="col" className="lbx-c-rank">Rank</th>
            <th scope="col" className="lbx-c-name">Aspirant</th>
            <th scope="col" className="lbx-c-num">Rating</th>
            <th scope="col" className="lbx-c-num" title={delta.title}>{delta.label}</th>
            <th scope="col" className="lbx-c-num lbx-c-hide">Rated contests</th>
            <th scope="col" className="lbx-c-num lbx-c-hide">Best rank</th>
          </tr>
        </thead>
        <tbody>
          {entries.map(e => {
            const tier = getTier(e.rating)
            const d = deltaOf(e, period)
            const isMe = e.id === meId
            return (
              <tr
                key={e.id}
                id={`lbx-row-${e.id}`}
                className={`${isMe ? 'is-me' : ''} ${e.id === highlightId ? 'is-found' : ''}`}
                tabIndex={e.id === highlightId ? -1 : undefined}
              >
                <td className="lbx-c-rank">
                  {e.rank}
                  {isMe && <span className="dq-sr"> — your position</span>}
                </td>
                <td className="lbx-c-name">
                  <Link to={isMe ? '/profile' : `/profile/${e.id}`} style={{ color: tier.dark }}>
                    {e.name}
                  </Link>
                  <span className="lbx-tier">{tier.label}</span>
                </td>
                <td className="lbx-c-num lbx-rating" style={{ color: tier.dark }}>
                  {e.rating.toLocaleString('en-IN')}
                </td>
                <td className={`lbx-c-num lbx-delta ${deltaClass(d)}`}>
                  <span className="dq-sr">{delta.label}: </span>{formatDelta(d)}
                </td>
                <td className="lbx-c-num lbx-c-hide">{e.contests}</td>
                <td className="lbx-c-num lbx-c-hide">{e.bestRank ? `#${e.bestRank}` : '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
