import { CARD, connector, percent, slotFor, trunkSpan, VIEW } from '../../lib/tree/layout'
import type { SectionSummary } from '../../lib/skillTree'

/**
 * The examination overview: a trunk, and one card per subject.
 *
 * Deliberately not botanical. The previous version drew every concept as a
 * leaf here, which put fifty labels on one canvas and needed zoom to read —
 * three pairs of subject labels overlapped outright at 1440px. The syllabus
 * does not fit in one picture, so this view answers one question only:
 * which subject, and how far into it.
 *
 * Positions are fixed by index: two columns either side of the trunk, rows
 * down the page. Nothing moves when mastery does, nothing can collide, and
 * no connector crosses another.
 */

export interface ExamBranch {
  subject: string
  label: string
  summary: SectionSummary
}

const TRUNK_X = VIEW.width / 2

export default function ExamTree({
  branches, examLabel, onOpen,
}: {
  branches: ExamBranch[]
  examLabel: string
  onOpen: (subject: string) => void
}) {
  const { top: trunkTop, bottom: trunkBottom } = trunkSpan(branches.length)

  return (
    <div className="xt">
      <div className="xt-stage">
        <svg className="xt-svg" viewBox={`0 0 ${VIEW.width} ${VIEW.height}`} role="presentation" aria-hidden="true"
             preserveAspectRatio="xMidYMid meet">
          {/* Roots, then the trunk. One stroke each: subtle, not a drawing. */}
          <path className="xt-root" d={`M ${TRUNK_X} ${trunkBottom} C ${TRUNK_X - 40} ${trunkBottom + 14}, ${TRUNK_X - 80} ${trunkBottom + 16}, ${TRUNK_X - 124} ${trunkBottom + 26}`} />
          <path className="xt-root" d={`M ${TRUNK_X} ${trunkBottom} C ${TRUNK_X + 40} ${trunkBottom + 14}, ${TRUNK_X + 80} ${trunkBottom + 16}, ${TRUNK_X + 124} ${trunkBottom + 26}`} />
          <path className="xt-root" d={`M ${TRUNK_X} ${trunkBottom} C ${TRUNK_X - 14} ${trunkBottom + 18}, ${TRUNK_X - 34} ${trunkBottom + 22}, ${TRUNK_X - 56} ${trunkBottom + 30}`} />
          <path className="xt-root" d={`M ${TRUNK_X} ${trunkBottom} C ${TRUNK_X + 14} ${trunkBottom + 18}, ${TRUNK_X + 34} ${trunkBottom + 22}, ${TRUNK_X + 56} ${trunkBottom + 30}`} />
          <line className="xt-trunk" x1={TRUNK_X} y1={trunkTop} x2={TRUNK_X} y2={trunkBottom} />

          {branches.map((b, i) => (
            <path
              key={b.subject}
              className={`xt-branch is-${tone(b.summary)}`}
              d={connector(slotFor(i))}
            />
          ))}
        </svg>

        {branches.map((b, i) => {
          const s = slotFor(i)
          return (
            <button
              key={b.subject}
              type="button"
              className={`xt-card is-${tone(b.summary)}`}
              style={{
                ...percent({ x: s.cx, y: s.cy }),
                width: `${(CARD.width / VIEW.width) * 100}%`,
              }}
              onClick={() => onOpen(b.subject)}
            >
              <span className="xt-card-name">{b.label}</span>
              <span className="xt-card-meta">
                {b.summary.assessed} / {b.summary.total} assessed
                {b.summary.revisionDue > 0 && (
                  <span className="xt-card-due"> · {b.summary.revisionDue} due</span>
                )}
              </span>
              <span className="xt-card-go" aria-hidden="true">›</span>
            </button>
          )
        })}

        <span
          className="xt-base"
          style={percent({ x: TRUNK_X, y: trunkBottom })}
          aria-hidden="true"
        >
          <span className="xt-base-name">{examLabel}</span>
          <span className="xt-base-meta">Your journey</span>
        </span>
      </div>

      <p className="xt-note">Branches organise the syllabus. No topics are locked.</p>
    </div>
  )
}

/** Four steps, from the share of the subject that has been assessed. */
function tone(s: SectionSummary): string {
  if (s.total === 0 || s.assessed === 0) return 'bare'
  const share = s.assessed / s.total
  return share >= 0.66 ? 'full' : share >= 0.25 ? 'growing' : 'sparse'
}
