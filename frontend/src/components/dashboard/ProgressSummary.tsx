import { useState } from 'react'
import { Link } from 'react-router-dom'
import { getTier } from '../../lib/tiers'
import { selectStanding } from '../../lib/dashboard'
import { examLabel } from '../ExamBadge'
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
export default function ProgressSummary({
  p, exam,
}: {
  p: ProfileData
  /** The exam this reader is training for, so the placing is scoped to it. */
  exam: string | undefined
}) {
  const { stats } = p
  const standing = selectStanding(p, exam)
  const tier = getTier(standing.rating)
  const rated = standing.rated
  const [span, setSpan] = useState<'week' | 'all'>('all')
  const week = stats.weekly

  /* Every source behind the number, named. The count used to credit drill
     questions to nothing at all — it excluded them — while the strapline
     read "contests · mocks", so neither the figure nor its caption
     described the work the page's main button produces. */
  const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
  const sources = [
    stats.totalContests ? count(stats.totalContests, 'contest') : null,
    stats.totalMocks ? count(stats.totalMocks, 'mock') : null,
    stats.totalDrills ? count(stats.totalDrills, 'drill') : null,
  ].filter(Boolean)

  /* The weekly view answers a different question from the lifetime one —
     "am I working" rather than "how far have I come" — so it swaps the
     figures rather than adding a second row of them. Same verdicts and the
     same three sources behind both; only the window changes. */
  const toggle = (
    <div className="dh-span" role="group" aria-label="Time span">
      {(['week', 'all'] as const).map(k => (
        <button
          key={k}
          type="button"
          className={`dh-span-btn ${span === k ? 'is-on' : ''}`}
          aria-pressed={span === k}
          onClick={() => setSpan(k)}
        >
          {k === 'week' ? 'This week' : 'All time'}
        </button>
      ))}
    </div>
  )

  if (span === 'week') {
    const delta = week.accuracy !== null && week.prevAccuracy !== null
      ? week.accuracy - week.prevAccuracy
      : null
    return (
      <section className="dh-progress" aria-labelledby="dh-progress-h">
        <h2 className="dh-sr-only" id="dh-progress-h">Your progress this week</h2>
        <div className="dh-metrics">
          <div className="dh-metric">
            <b>{week.solved.toLocaleString('en-IN')}</b>
            <span>Questions solved</span>
            <small>
              {week.prevSolved > 0
                ? `${week.solved - week.prevSolved >= 0 ? '+' : ''}${week.solved - week.prevSolved} vs last week`
                : 'Last 7 days'}
            </small>
          </div>
          <div className="dh-metric">
            <b>{week.accuracy !== null ? `${week.accuracy}%` : '—'}</b>
            <span>Accuracy</span>
            {/* Only shown when there is a previous week to compare with.
                A "+0%" against an empty week is not a measurement. */}
            <small>
              {delta !== null
                ? `${delta >= 0 ? '+' : ''}${delta} points vs last week`
                : week.accuracy !== null ? 'Of questions answered' : 'Nothing answered yet'}
            </small>
          </div>
          <div className="dh-metric">
            <b>{week.days}<span className="dh-metric-of">/7</span></b>
            <span>Training days</span>
            <small>Days you answered something</small>
          </div>
          {toggle}
          <Link className="dh-more" to="/profile">View full performance <span aria-hidden="true">→</span></Link>
        </div>
      </section>
    )
  }

  return (
    <section className="dh-progress" aria-labelledby="dh-progress-h">
      <h2 className="dh-sr-only" id="dh-progress-h">Your progress</h2>

      <div className="dh-metrics">
        <div className="dh-metric">
          <b style={rated ? { color: tier.fg } : undefined}>{standing.rating}</b>
          <span>Contest rating</span>
          <small>{rated ? tier.label : 'Provisional'}</small>
        </div>
        <div className="dh-metric">
          <b>{rated && standing.rank !== null ? `#${standing.rank}` : '—'}</b>
          {/* Named by the ladder it was earned on. "Global rank" beneath an
              SSC CGL badge was a placing against CAT candidates too. */}
          <span>{standing.exam ? `${examLabel(standing.exam as never)} rank` : 'Global rank'}</span>
          {/* The denominator always: a rank without a field size is not a
              fact a reader can weigh. */}
          <small>
            {!rated
              ? 'After your first contest'
              : standing.total
                ? `of ${standing.total.toLocaleString('en-IN')}`
                : 'unranked'}
          </small>
        </div>
        <div className="dh-metric">
          <b>{stats.totalSolved.toLocaleString('en-IN')}</b>
          <span>Questions solved</span>
          <small>{sources.length ? sources.join(' · ') : 'Nothing sat yet'}</small>
        </div>

        {toggle}
        <Link className="dh-more" to="/profile">View full performance <span aria-hidden="true">→</span></Link>
      </div>
    </section>
  )
}
