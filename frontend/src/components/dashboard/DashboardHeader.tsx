import { examLabel } from '../ExamBadge'
import type { Exam } from '../../lib/types'

/**
 * The greeting, and the two facts that belong beside it.
 *
 * Everything else that used to sit here — five shortcut buttons duplicating
 * the navigation, a second rating badge duplicating the one in the nav — is
 * gone rather than restyled. The exam and the streak stay because they are
 * context for the action below, not destinations of their own.
 */
export default function DashboardHeader({
  name, exam, streak, hasHistory, now, line,
}: {
  name: string
  exam: Exam | undefined
  streak: number
  /**
   * Whether this account has ever answered anything. A reader who answered
   * twelve questions this week but broke their run two days ago was being
   * told to "start your training streak", which reads as though the platform
   * had not noticed them at all.
   */
  hasHistory: boolean
  /** The page's own clock, so the greeting is a pure function of state. */
  now: number
  /**
   * One sentence about this reader, chosen by `greetingLine`, or null when
   * their record has nothing worth saying. Null renders nothing at all
   * rather than falling back to a tagline.
   */
  line: string | null
}) {
  const hour = new Date(now).getHours()
  const part = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'

  return (
    <header className="dh">
      <div className="dh-main">
        <h1 className="dh-title">Good {part}, {name.split(' ')[0]}</h1>
        {line && <p className="dh-sub">{line}</p>}
      </div>
      <div className="dh-side">
        <span className="dh-exam">{examLabel(exam)}</span>
        {/* Nought is said plainly rather than hidden: "start your streak" is
            an invitation, where a missing chip is just an absence. */}
        <span className="dh-streak">
          {streak > 0
            ? <>{streak} day{streak === 1 ? '' : 's'} <span aria-hidden="true">🔥</span></>
            : hasHistory ? 'No streak running' : 'Start your training streak'}
        </span>
      </div>
    </header>
  )
}
