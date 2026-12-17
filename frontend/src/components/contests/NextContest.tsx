import { Link } from 'react-router-dom'
import { splitDuration, useCountdown } from '../landing/hooks'
import { contestAction, contestHref } from '../../lib/contests'
import { examLabel } from '../ExamBadge'
import type { Contest } from '../../lib/types'

/**
 * The one event above the catalogue — or a compact line saying there is none.
 *
 * It replaces a full-height marketing hero, a leaderboard preview that
 * duplicated /leaderboard, and a separate "featured contest" panel that
 * showed the same contest the catalogue showed directly beneath it. One
 * contest, its real facts, one action.
 *
 * Every contest on this platform is rated: `settleContest` writes a rating
 * row for every eligible participant of every contest and there is no
 * unrated flag to read. So this says "Rated" as a fact about the paper, and
 * nowhere does it claim the rating will move — the delta is zero at the
 * median of the field, and zero for a field of one.
 */
export default function NextContest({
  contest, onJoin, joining,
}: {
  contest: Contest | null
  onJoin: (c: Contest) => void
  joining: boolean
}) {
  if (!contest) return <QuietArena />
  return <Event contest={contest} onJoin={onJoin} joining={joining} />
}

function QuietArena() {
  return (
    <section className="ctx-quiet" aria-labelledby="ctx-quiet-h">
      <div>
        <h2 className="ctx-quiet-title" id="ctx-quiet-h">No contest scheduled right now</h2>
        {/* This used to say finished contests stay open for practice. They do
            not: `/join` refuses anything past its end time and there is no
            virtual or upsolve path, so the claim pointed at a door that is
            shut. What is true is that an ended paper releases its questions
            into the practice archive, one at a time. */}
        <p className="ctx-quiet-body">
          Finished contests are listed below with their standings. Their questions
          join the practice archive once a contest closes.
        </p>
      </div>
      <div className="ctx-quiet-actions">
        <Link className="ctx-go is-primary" to="/contests?tab=past">Browse past contests <span aria-hidden="true">→</span></Link>
        <Link className="ctx-go" to="/mocks">Practise a mock</Link>
      </div>
    </section>
  )
}

function Event({ contest, onJoin, joining }: { contest: Contest; onJoin: (c: Contest) => void; joining: boolean }) {
  const action = contestAction(contest)
  const live = action.phase === 'live'
  const endsAt = new Date(new Date(contest.startTime).getTime() + contest.durationMinutes * 60_000)
  // A live contest counts down to its own end; a scheduled one to its start.
  const left = useCountdown(live ? endsAt.toISOString() : contest.startTime)
  const t = left !== null ? splitDuration(left) : null

  const start = new Date(contest.startTime)
  // The reader's own zone, named — a start time without one is a guess.
  const zone = new Intl.DateTimeFormat('en-IN', { timeZoneName: 'short' })
    .formatToParts(start).find(p => p.type === 'timeZoneName')?.value ?? ''

  return (
    <section className={`ctx-event ${live ? 'is-live' : ''}`} aria-labelledby="ctx-event-h">
      <div className="ctx-event-main">
        <p className="ctx-event-kicker">
          <span className={`ctx-state is-${action.phase}`}>
            {live && <i className="ctx-dot" aria-hidden="true" />}
            {live ? 'Live now' : 'Next contest'}
          </span>
          <span className="ctx-sep" aria-hidden="true">·</span>
          {examLabel(contest.exam ?? 'SSC_CGL')}
          <span className="ctx-sep" aria-hidden="true">·</span>
          Rated
        </p>

        <h2 className="ctx-event-title" id="ctx-event-h">
          <Link to={contestHref(contest)}>{contest.title}</Link>
        </h2>

        <p className="ctx-event-when">
          {start.toLocaleString('en-IN', {
            weekday: 'short', day: 'numeric', month: 'short',
            hour: 'numeric', minute: '2-digit', hour12: true,
          })}
          {zone && ` ${zone}`}
        </p>

        <dl className="ctx-facts">
          {!!contest.questionCount && (
            <div><dt>Questions</dt><dd>{contest.questionCount}</dd></div>
          )}
          <div><dt>Duration</dt><dd>{contest.durationMinutes} min</dd></div>
          <div>
            <dt>{live ? 'Entrants' : 'Registered'}</dt>
            <dd>{(contest._count?.participations ?? 0).toLocaleString('en-IN')}</dd>
          </div>
        </dl>
      </div>

      <div className="ctx-event-side">
        {t && (
          <p className="ctx-clock">
            {/* aria-live off: a per-second update read aloud every second is
                unusable. The same figure is in the start time above, which
                assistive technology reads once and in full. */}
            <span className="ctx-clock-label">{live ? 'Time remaining' : 'Starts in'}</span>
            <span className="ctx-clock-value" aria-hidden="true">
              {t.days > 0 && <>{t.days}d </>}{t.hh}:{t.mm}:{t.ss}
            </span>
            <span className="dq-sr">
              {live ? 'Time remaining' : 'Starts in'} {t.days > 0 ? `${t.days} days ` : ''}
              {Number(t.hh)} hours {Number(t.mm)} minutes
            </span>
          </p>
        )}

        <p className={`ctx-event-status is-${action.state.toLowerCase()}`}>{action.status}</p>

        {action.to
          ? <Link className="ctx-go is-primary" to={action.to}>{action.label} <span aria-hidden="true">→</span></Link>
          : (
            <button
              type="button"
              className="ctx-go is-primary"
              disabled={joining}
              onClick={() => onJoin(contest)}
            >
              {joining ? 'Working…' : <>{action.label} <span aria-hidden="true">→</span></>}
            </button>
          )}
      </div>
    </section>
  )
}
