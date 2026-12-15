import { Link } from 'react-router-dom'
import {
  CONFIDENCE_LABEL,
  CONFIDENCE_NOTE,
  practiceHref,
  relativeDay,
  STATE_LABEL,
  type SkillNode,
} from '../../lib/skillTree'
import { SUBJECT_LABEL } from '../../lib/practice'

/**
 * One concept, in full.
 *
 * A side panel on a wide screen and a sheet on a narrow one, from the same
 * markup — the difference is entirely CSS, so there is one set of states to
 * keep right.
 *
 * Every figure is the engine's. Where there is nothing to report the row
 * says so and the panel moves on: an unassessed concept shows no score,
 * because a zero is a measurement and this has not been measured. Mastery,
 * exposure and revision are given separately and never folded into one
 * number, since they answer different questions — how well, how much of it,
 * and when next.
 */
export default function ConceptDetail({
  node: n,
  onClose,
}: {
  node: SkillNode
  onClose: () => void
}) {
  const assessed = n.attempts > 0 && n.state !== 'NOT_ASSESSED'
  const seenNote = n.coverage === null
    ? 'no questions released yet'
    : `${n.questionsSeen} of ${n.questionsAvailable} released questions`

  return (
    <aside className="tr-detail" aria-label={`${n.label} details`}>
      <div className="tr-detail-top">
        <p className="tr-detail-kicker">Selected concept</p>
        <button type="button" className="tr-detail-close" onClick={onClose} aria-label="Close details">×</button>
      </div>

      <h2 className="tr-detail-title">{n.label}</h2>
      <p className="tr-detail-path">
        {SUBJECT_LABEL[n.subject] ?? n.subject}
        {n.topic && n.topic !== n.label && <> · {n.topic}</>}
      </p>

      <div className="tr-detail-mastery">
        <span className="tr-detail-label">Mastery</span>
        {assessed ? (
          <>
            <p className="tr-detail-score">{n.masteryScore}<span className="tr-detail-of">/100</span></p>
            <p className="tr-detail-level">{n.level.name} · {STATE_LABEL[n.state]}</p>
            <div className="tr-meter" role="progressbar" aria-valuenow={n.masteryScore} aria-valuemin={0} aria-valuemax={100}>
              <i style={{ width: `${n.masteryScore}%` }} />
            </div>
          </>
        ) : (
          /* No evidence. Not a zero — a zero is a measurement, and nothing
             has been measured here. */
          <p className="tr-detail-unassessed">Not assessed</p>
        )}
        <p className="tr-detail-note">
          {assessed
            ? 'An assessed score from your own answers, not a measure of ability. It moves as you practise.'
            : CONFIDENCE_NOTE[n.confidence]}
        </p>
      </div>

      <dl className="tr-facts">
        <div>
          <dt>Evidence</dt>
          <dd>
            {n.attempts > 0 ? `${n.attempts} answer${n.attempts === 1 ? '' : 's'}` : 'none yet'}
            <small>{CONFIDENCE_LABEL[n.confidence]}</small>
          </dd>
        </div>
        {n.accuracy !== null && (
          <div><dt>Accuracy</dt><dd>{n.accuracy}%<small>across {n.attempts} answered</small></dd></div>
        )}
        <div>
          <dt>Questions met</dt>
          {/* Exposure, labelled as exposure. Meeting questions is not the
              same as covering a concept, and this denominator is the bank's
              size rather than the syllabus's. */}
          <dd>{n.questionsSeen}<small>{seenNote}</small></dd>
        </div>
        {n.questionsAvailable > 0 && (
          <div>
            <dt>Bank</dt>
            <dd>
              {n.questionsAvailable}
              <small>{n.byDifficulty.EASY} easy · {n.byDifficulty.MEDIUM} medium · {n.byDifficulty.HARD} hard</small>
            </dd>
          </div>
        )}
        {n.lastAttemptedAt && (
          <div><dt>Last practised</dt><dd>{relativeDay(n.lastAttemptedAt)}</dd></div>
        )}
        {/* Revision stands apart from mastery on purpose: being due says
            when, not how well. */}
        <div>
          <dt>Revision</dt>
          <dd>
            {n.revisionDue ? 'Due now' : n.nextRevisionAt ? 'Scheduled' : 'Not scheduled'}
            {n.nextRevisionAt && !n.revisionDue && <small>next on {new Date(n.nextRevisionAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</small>}
          </dd>
        </div>
      </dl>

      {n.nextStep && <p className="tr-next"><span className="tr-next-label">Next step</span> {n.nextStep}</p>}

      {n.questionsAvailable > 0 ? (
        <div className="tr-detail-actions">
          <Link className="lp-btn lp-btn-primary tr-practise" to={practiceHref(n)}>
            Practise this concept <span aria-hidden="true">→</span>
          </Link>
          <Link className="tr-detail-link" to={`/drills/mastery/${n.conceptId}`}>
            See your past attempts <span aria-hidden="true">→</span>
          </Link>
          <p className="tr-detail-foot">Practice only — not rated, and separate from your daily drill.</p>
        </div>
      ) : (
        /* No dead ends: say why, and offer the thing that does exist. */
        <div className="tr-detail-actions">
          <p className="tr-detail-none">
            No question on this concept has been released yet. A question becomes available once a paper
            it appeared on has finished.
          </p>
          <Link className="tr-detail-link" to="/mocks">Browse mock tests <span aria-hidden="true">→</span></Link>
        </div>
      )}
    </aside>
  )
}
