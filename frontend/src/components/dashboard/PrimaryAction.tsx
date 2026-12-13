import { Link, useNavigate } from 'react-router-dom'
import { splitDuration, useCountdown } from '../landing/hooks'
import { contestPhase } from '../../lib/types'
import { SUBJECT_LABEL } from '../../lib/practice'
import { drillCta } from '../../lib/drills'
import type { PrimaryAction as Action } from '../../lib/dashboard'

/**
 * The one thing to do next.
 *
 * Exactly one filled accent button exists on this page and it is here. Every
 * other action on the dashboard is a text link, which is what makes this one
 * readable at a glance rather than one of five equally-weighted invitations.
 *
 * The branch is chosen by `selectPrimaryAction`, not here — this component
 * only draws what it is handed, so the priority rules can be tested without
 * a browser.
 */
export default function PrimaryAction({
  action, onEnterContest, entering,
}: {
  action: Action
  onEnterContest: () => void
  entering: boolean
}) {
  const navigate = useNavigate()
  const c = action.contest
  const phase = c ? contestPhase(c) : null
  const endsAt = c
    ? new Date(new Date(c.startTime).getTime() + c.durationMinutes * 60_000).toISOString()
    : null
  const left = useCountdown(phase === 'live' ? endsAt : c?.startTime)
  const t = left !== null ? splitDuration(left) : null

  if (action.kind === 'ENTER_CONTEST' && c) {
    const live = phase === 'live'
    return (
      <Hero
        tag={live ? 'LIVE NOW' : 'STARTING SOON'}
        live={live}
        title={c.title}
        meta={[
          c.questionCount ? `${c.questionCount} questions` : null,
          `${c.durationMinutes} min`,
          'Rated',
          t ? (live ? `${t.hh}:${t.mm}:${t.ss} left` : `starts in ${t.days > 0 ? `${t.days}d ` : ''}${t.hh}:${t.mm}`) : null,
        ]}
        note={c.hasJoined ? "You're registered" : null}
        cta={
          <button className="lp-btn lp-btn-primary lp-btn-lg" disabled={entering} onClick={onEnterContest}>
            {entering ? 'Entering…' : live ? <>Enter contest <span aria-hidden="true">→</span></> : <>Register <span aria-hidden="true">→</span></>}
          </button>
        }
        secondary={<Link to={`/contests/${c.id}`}>Contest details</Link>}
      />
    )
  }

  if (action.kind === 'RESUME_MOCK' && action.mock) {
    const { mock, answered } = action.mock
    return (
      <Hero
        tag="UNFINISHED PAPER"
        title={mock.title}
        meta={[`${answered} of ${mock.questionCount} answered`, `${mock.durationMinutes} min paper`]}
        note="Your answers are saved on this device."
        cta={
          <button className="lp-btn lp-btn-primary lp-btn-lg" onClick={() => navigate(`/mocks/${mock.id}`)}>
            Resume paper <span aria-hidden="true">→</span>
          </button>
        }
        secondary={<Link to="/mocks">All mock tests</Link>}
      />
    )
  }

  if ((action.kind === 'START_DRILL' || action.kind === 'RESUME_DRILL') && action.drill) {
    const d = action.drill
    const cta = drillCta(d)
    return (
      <Hero
        tag="YOUR TRAINING TODAY"
        title="Daily Drill"
        meta={[
          `${d.totalQuestions} personalised questions`,
          `~${d.estimatedMinutes} min`,
          d.diagnostic ? 'Diagnostic' : null,
        ]}
        /* The reason the engine chose today's questions, in its own words —
           never a generic line, and never when there is nothing to say.

           A diagnostic is described by section rather than by concept. It
           deliberately spreads one question per concept across the whole
           syllabus, so three concept names cover a fifth of it and mislead
           about the rest: a drill that was seven-fifteenths Quant read as
           "Working on Reading Comprehension, Indian Polity, Series". */
        reason={drillReason(d)}
        progress={{ done: d.answeredCount, total: d.totalQuestions }}
        tone="training"
        /* Label and destination come from the shared contract, so this hero
           and the Daily Drill page cannot drift apart again. */
        cta={
          <Link className="lp-btn lp-btn-primary lp-btn-lg" to={cta?.to ?? `/drills/${d.id}`}>
            {cta?.label ?? "Start today's drill"} <span aria-hidden="true">→</span>
          </Link>
        }
        secondary={<Link to="/drills">Progress &amp; history</Link>}
        aside="Practice only — not rated"
      />
    )
  }

  if (action.kind === 'REVIEW_DRILL' && action.drill) {
    const d = action.drill
    return (
      <Hero
        tag="TODAY'S TRAINING — DONE"
        tone="training"
        title="Drill complete"
        meta={[`${d.totalQuestions} questions answered`, 'Back tomorrow morning']}
        cta={
          <Link className="lp-btn lp-btn-primary lp-btn-lg" to={drillCta(d)?.to ?? `/drills/${d.id}/result`}>
            {drillCta(d)?.label ?? 'Review your drill'} <span aria-hidden="true">→</span>
          </Link>
        }
        secondary={<Link to="/skill-tree">See your skill tree</Link>}
      />
    )
  }

  // Nothing eligible. Said plainly rather than dressed up as an errand.
  return (
    <Hero
      tag="NOTHING SCHEDULED"
      title="No training waiting"
      meta={['Browse the problemset or a mock test']}
      cta={<Link className="lp-btn lp-btn-primary lp-btn-lg" to="/practice">Browse practice <span aria-hidden="true">→</span></Link>}
      secondary={<Link to="/contests">See contests</Link>}
    />
  )
}

/** One line describing what today's drill is, in the terms that fit it. */
function drillReason(d: {
  diagnostic: boolean
  focus: { label: string }[]
  spread?: { subject: string; questions: number }[]
}): string | null {
  if (d.diagnostic && d.spread?.length) {
    const parts = d.spread.map(s => `${SUBJECT_LABEL[s.subject] ?? s.subject} (${s.questions})`)
    return `Covering ${parts.join(', ')}`
  }
  if (d.focus.length) return `Working on ${d.focus.slice(0, 3).map(f => f.label).join(', ')}`
  return null
}

function Hero({
  tag, title, meta, note, reason, progress, cta, secondary, aside, live, tone,
}: {
  tag: string
  title: string
  meta: (string | null)[]
  note?: string | null
  reason?: string | null
  progress?: { done: number; total: number }
  cta: React.ReactNode
  secondary?: React.ReactNode
  aside?: React.ReactNode
  live?: boolean
  /** 'training' tints the eyebrow violet; rated work stays brand blue. */
  tone?: 'training'
}) {
  return (
    <section className={`dh-hero ${live ? 'is-live' : ''}`}>
      <div className="dh-hero-top">
        <span className={`dh-hero-tag ${tone === 'training' ? 'is-training' : ''}`}>
          {live && <i className="ct-dot" aria-hidden="true" />}{tag}
        </span>
        {progress && (
          <span className="dh-hero-count">{progress.done} / {progress.total} completed</span>
        )}
      </div>

      <h2 className="dh-hero-title">{title}</h2>
      <p className="dh-hero-meta">
        {meta.filter(Boolean).map((m, i) => (
          <span key={i}>{i > 0 && <span className="dh-dot" aria-hidden="true">·</span>}{m}</span>
        ))}
      </p>
      {reason && <p className="dh-hero-reason">{reason}</p>}
      {note && <p className="dh-hero-note">{note}</p>}

      {progress && (
        <div className="dh-hero-bar" role="progressbar" aria-valuenow={progress.done} aria-valuemin={0} aria-valuemax={progress.total}>
          <span
            className={tone === 'training' ? 'is-training' : undefined}
            style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }}
          />
        </div>
      )}

      <div className="dh-hero-foot">
        <div className="dh-hero-cta">
          {cta}
          {secondary && <span className="dh-hero-secondary">{secondary}</span>}
        </div>
        {aside && <p className="dh-hero-aside">{aside}</p>}
      </div>
    </section>
  )
}
