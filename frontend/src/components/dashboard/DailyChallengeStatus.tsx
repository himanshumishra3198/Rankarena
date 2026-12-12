import { useEffect, useState } from 'react'
import api from '../../lib/api'
import { getPreferredLanguage } from '../../lib/language'
import { SUBJECT_SHORT } from '../../lib/practice'
import DailyChallenge from './DailyChallenge'

/**
 * The daily challenge, compressed to one row.
 *
 * It used to render the whole question on the dashboard — stem, four options
 * and, once answered, the full explanation. A finished activity occupying a
 * screen of space is the clearest case of the problem this redesign exists
 * to fix.
 *
 * What survives by default is the subject, the verdict and a disclosure. The
 * question itself is unchanged and one click away, in place: the brief asks
 * for the full question "on demand", and a route of its own does not exist
 * for something that lives only here.
 *
 * The verdict is read from the same local record the challenge itself keeps,
 * because the server does not store an attempt for it — so this row states
 * exactly what the question below would, and cannot drift from it.
 */

const KEY = 'daily-challenge'

function readPick(day: string): string | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}')
    return raw?.day === day ? (raw.picked ?? null) : null
  } catch { return null }
}

export default function DailyChallengeStatus() {
  const [state, setState] = useState<{ subject: string; correct: boolean | null } | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    api
      .get('/practice/daily', { params: { language: getPreferredLanguage() } })
      .then(r => {
        if (cancelled || !r.data?.question) return
        const picked = readPick(r.data.day)
        setState({
          subject: r.data.question.subject,
          correct: picked === null ? null : picked === r.data.question.correctOption,
        })
      })
      .catch(() => { /* the least important row on the page simply stays away */ })
    return () => { cancelled = true }
  }, [])

  if (!state) return null

  const done = state.correct !== null
  const subject = SUBJECT_SHORT[state.subject] ?? state.subject

  return (
    <div className="dh-challenge-wrap">
      <div className="dh-challenge">
        <span
          className={`dh-challenge-dot ${done ? (state.correct ? 'is-correct' : 'is-wrong') : ''}`}
          aria-hidden="true"
        />
        <span className="dh-challenge-label">Today&rsquo;s Challenge</span>
        <span className="dh-challenge-state">
          {subject}
          <span className="dh-dot" aria-hidden="true">·</span>
          {done ? (state.correct ? 'Correct answer' : 'Not quite') : 'Not attempted'}
        </span>
        <button
          className="dh-challenge-link"
          aria-expanded={open}
          onClick={() => setOpen(o => !o)}
        >
          {open ? 'Hide' : done ? 'Review' : 'Answer it'} <span aria-hidden="true">{open ? '↑' : '→'}</span>
        </button>
      </div>
      {open && <div className="dh-challenge-body"><DailyChallenge /></div>}
    </div>
  )
}
