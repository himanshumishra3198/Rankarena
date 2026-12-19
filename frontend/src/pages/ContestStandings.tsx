import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import MinimalFooter from '../components/MinimalFooter'
import { examLabel } from '../components/ExamBadge'
import { getTier } from '../lib/tiers'
import { placing } from '../lib/contests'

/**
 * How a finished contest turned out, for anybody who can open it.
 *
 * "View standings" used to point at `/contests/:id/result`, which is a
 * personal result and an answer key: it refuses anyone who did not submit,
 * so a reader who skipped the contest — or one that nobody entered at all —
 * got "Not submitted yet" and nothing else.
 *
 * Standings are not a personal result. This page shows placings and the
 * rating they moved, and never touches answers, drafts or questions; the
 * paper itself stays on `/result` behind its own embargo. The server
 * publishes standings only once a contest has ended, so a live ranking is
 * never visible to somebody who is not sitting it.
 */

interface Entry {
  rank: number
  userId: string
  name: string
  rating: number
  score: number
  delta: number | null
  isCurrentUser: boolean
}

interface Payload {
  contest: {
    id: string; title: string; exam: string
    startTime: string; durationMinutes: number; questionCount: number
  }
  entries: Entry[]
  totalRanked: number
  totalRegistered: number
  settled: boolean
  source: 'settled' | 'live' | 'none'
  me: { registered: boolean; submitted: boolean; rank: number | null; totalParticipants: number | null }
}

export default function ContestStandings() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  usePageMeta(
    data ? `${data.contest.title} — Standings` : 'Contest standings — RankArenas',
    'Final standings, scores and rating changes for a finished RankArenas contest.',
  )

  useEffect(() => {
    let cancelled = false
    api.get(`/contests/${id}/standings`)
      .then(r => { if (!cancelled) setData(r.data) })
      .catch(e => {
        if (cancelled) return
        setError(e?.response?.data?.error ?? 'These standings could not be loaded.')
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [id])

  return (
    <div className="lp db-page">
      <LandingNav active="Contests" />

      <main className="lp-shell ctx-page">
        <header className="ctx-head">
          <div>
            <p className="ctx-crumb"><Link to="/contests?tab=past">← Contests</Link></p>
            <h1 className="ctx-title">{data?.contest.title ?? 'Standings'}</h1>
            {data && (
              <p className="ctx-sub">
                {examLabel(data.contest.exam as 'SSC_CGL')}
                <span className="ctx-sep" aria-hidden="true">·</span>
                {new Date(data.contest.startTime).toLocaleString('en-IN', {
                  day: 'numeric', month: 'short', year: 'numeric',
                  hour: 'numeric', minute: '2-digit', hour12: true,
                })}
                <span className="ctx-sep" aria-hidden="true">·</span>
                {data.contest.durationMinutes} min
                {!!data.contest.questionCount && (
                  <><span className="ctx-sep" aria-hidden="true">·</span>{data.contest.questionCount} questions</>
                )}
              </p>
            )}
          </div>
          {/* Only the people who actually sat it have a paper to read. */}
          {data?.me.submitted && (
            <Link className="ctx-go" to={`/contests/${id}/result`}>Your paper <span aria-hidden="true">→</span></Link>
          )}
        </header>

        {loading ? (
          <ul className="ctx-list">
            {[0, 1, 2].map(i => (
              <li key={i} className="ctx-row"><div className="db-skel" style={{ height: 40, width: '100%' }} /></li>
            ))}
          </ul>
        ) : error ? (
          <div className="ctx-empty" role="status">
            <p className="ctx-empty-title">{error}</p>
            <Link className="ctx-reset" to="/contests?tab=past">Back to contests</Link>
          </div>
        ) : data && data.entries.length === 0 ? (
          /* Two different nothings, told apart rather than collapsed: a
             contest nobody registered for, and one people registered for and
             did not sit. Neither is an error. */
          <div className="ctx-empty" role="status">
            <p className="ctx-empty-title">
              {data.totalRegistered === 0
                ? 'Nobody entered this contest.'
                : 'Nobody submitted a paper.'}
            </p>
            <p className="ctx-empty-body">
              {data.totalRegistered === 0
                ? 'It ran its full window with no registrations, so there is nothing to rank.'
                : `${data.totalRegistered.toLocaleString('en-IN')} registered and none submitted before the clock ran out, so no ranking was produced.`}
            </p>
            <Link className="ctx-reset" to="/contests?tab=past">See other past contests</Link>
          </div>
        ) : data ? (
          <>
            <p className="ctx-count">
              {data.totalRanked.toLocaleString('en-IN')} ranked
              {data.totalRegistered !== data.totalRanked && (
                <span className="ctx-count-note">
                  {' '}· of {data.totalRegistered.toLocaleString('en-IN')} registered
                </span>
              )}
            </p>

            {/* Named columns: a bare 55 beside a bare +50 is two unlabelled
                numbers, and which is the score is not guessable.

                Not aria-hidden — a screen reader reaches the column names
                once, before the list. They are not cell-associated the way a
                real <table> would associate them, and a table is not an
                option here: overriding `display` on table elements drops the
                table semantics in several engines, which would cost more
                than it bought. */}
            <div className="ctx-srow ctx-shead">
              <span>Rank</span><span>Aspirant</span><span>Score</span><span>Rating</span>
            </div>
            <ol className="ctx-list ctx-board">
              {data.entries.map(e => {
                const tier = getTier(e.rating)
                return (
                  <li key={e.userId} className={`ctx-srow ${e.isCurrentUser ? 'is-me' : ''}`}>
                    <span className="ctx-srank">{placing(e.rank, data.totalRanked)}</span>
                    <Link className="ctx-sname" to={`/profile/${e.userId}`} style={{ color: tier.dark }}>
                      {e.name}
                    </Link>
                    <span className="ctx-sscore">{e.score}</span>
                    {/* Zero is a real outcome here, not a missing one. */}
                    <span className={`ctx-sdelta ${e.delta === null ? 'is-none' : e.delta > 0 ? 'is-up' : e.delta < 0 ? 'is-down' : ''}`}>
                      {e.delta === null ? '—' : e.delta === 0 ? '±0' : `${e.delta > 0 ? '+' : '−'}${Math.abs(e.delta)}`}
                    </span>
                  </li>
                )
              })}
            </ol>

            {!data.settled && (
              <p className="ctx-note" role="status">
                This contest has not been closed out yet, so these placings are provisional
                and no rating has moved.
              </p>
            )}
            {data.me.registered && !data.me.submitted && (
              <p className="ctx-note">
                You registered for this contest and did not submit a paper, so you were not ranked.
              </p>
            )}
          </>
        ) : null}
      </main>

      <MinimalFooter />
    </div>
  )
}
