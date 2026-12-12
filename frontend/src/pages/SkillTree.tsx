import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import { EXAM_KEYS, type Exam } from '../lib/types'
import { examLabel } from '../components/ExamBadge'
import { SUBJECT_SHORT } from '../lib/practice'
import {
  CONFIDENCE_LABEL,
  CONFIDENCE_NOTE,
  practiceHref,
  relativeDay,
  STATE_LABEL,
  type SkillNode,
  type SkillTreeResponse,
} from '../lib/skillTree'

/**
 * The skill tree.
 *
 * A map of the syllabus rather than a list of what has been practised: every
 * concept the bank can teach is here, including the ones never touched,
 * because the useful question is "what is left" and a list of past activity
 * cannot answer it.
 *
 * Two things are drawn that a mastery score alone cannot say, and both are
 * given room rather than tucked into a tooltip:
 *
 *   confidence  how much evidence the score stands on. A candidate at 85 on
 *               four questions and one at 85 on forty see the same number
 *               everywhere else on the platform; here they do not.
 *   coverage    how much of the concept they have actually met, which is a
 *               different question from how well they did on it.
 *
 * There are no prerequisite edges. The roadmap asks for them and says they
 * should be defined by subject experts; drawing a dependency graph nobody
 * had agreed to would be a confident-looking fiction that candidates would
 * plan around.
 */

type Phase = 'loading' | 'failed' | 'ready'

export default function SkillTree() {
  usePageMeta('Skill tree — RankArena', 'Every concept in the syllabus, and where you stand on it.')

  const [phase, setPhase] = useState<Phase>('loading')
  const [data, setData] = useState<SkillTreeResponse | null>(null)
  const [exam, setExam] = useState<string | null>(null)
  const [selected, setSelected] = useState<SkillNode | null>(null)
  /** 'all' or one of the five states, as a filter over every section. */
  const [filter, setFilter] = useState<string>('all')

  const load = useCallback(async (which: Exam | null) => {
    setPhase('loading')
    try {
      const { data } = await api.get<SkillTreeResponse>('/skill-tree', {
        params: which ? { exam: which } : {},
      })
      setData(data)
      setExam(data.exam)
      setPhase('ready')
    } catch {
      setPhase('failed')
    }
  }, [])

  useEffect(() => { void load(null) }, [load])

  const visible = useCallback(
    (n: SkillNode) => {
      if (filter === 'all') return true
      if (filter === 'REVISION_DUE') return n.revisionDue
      if (filter === 'LOW_CONFIDENCE') return n.lowConfidenceMastery
      return n.state === filter
    },
    [filter],
  )

  const counts = useMemo(() => {
    if (!data) return null
    const all = data.sections.flatMap(s => s.concepts)
    return {
      all: all.length,
      NOT_ASSESSED: all.filter(n => n.state === 'NOT_ASSESSED').length,
      LEARNING: all.filter(n => n.state === 'LEARNING').length,
      DEVELOPING: all.filter(n => n.state === 'DEVELOPING').length,
      PROFICIENT: all.filter(n => n.state === 'PROFICIENT').length,
      MASTERED: all.filter(n => n.state === 'MASTERED').length,
      REVISION_DUE: all.filter(n => n.revisionDue).length,
      LOW_CONFIDENCE: all.filter(n => n.lowConfidenceMastery).length,
    }
  }, [data])

  if (phase === 'loading') {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell dq-page"><div className="db-skel" style={{ height: 460 }} /></main>
      </div>
    )
  }
  if (phase === 'failed' || !data || !counts) {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell dq-page">
          <div className="dq-error">
            <p>The skill tree could not be loaded.</p>
            <Link className="lp-btn lp-btn-primary lp-btn-sm" to="/drills">Back to training</Link>
          </div>
        </main>
      </div>
    )
  }

  const o = data.overall
  const coverage = o.questionsAvailable
    ? Math.round((o.questionsSeen / o.questionsAvailable) * 100)
    : 0

  return (
    <div className="lp db-page">
      <LandingNav active="Daily Drill" />
      <main className="lp-shell dq-page">
        <header className="st-head">
          <div>
            <p className="dq-crumb">Skill tree</p>
            <h1>{data.examLabel}</h1>
            <p className="dq-muted">
              Every concept the question bank can teach, and where you stand on each.
            </p>
          </div>
          {/* The same picker the drills page uses, and for the same reason:
              progress is kept per examination, so the tree is one exam's. */}
          <div className="dr-exam-pick st-exam" role="group" aria-label="Examination">
            {EXAM_KEYS.map(e => (
              <button
                key={e}
                type="button"
                className={`mk-chip ${exam === e ? 'is-on' : ''}`}
                aria-pressed={exam === e}
                onClick={() => { setSelected(null); void load(e) }}
              >
                {examLabel(e)}
              </button>
            ))}
          </div>
        </header>

        <div className="st-overview">
          <Stat value={`${o.assessed} / ${o.concepts}`} label="Concepts assessed" />
          <Stat value={o.mastered} label="Mastered" />
          <Stat
            value={`${coverage}%`}
            label="Syllabus seen"
            note={`${o.questionsSeen} of ${o.questionsAvailable} questions`}
          />
          <Stat value={o.averageMastery ?? '—'} label="Average mastery" />
          {o.revisionDue > 0 && <Stat value={o.revisionDue} label="Due for revision" tone="due" />}
          {o.lowConfidence > 0 && (
            <Stat
              value={o.lowConfidence}
              label="Strong, on thin evidence"
              tone="warn"
              note="High scores standing on very few questions."
            />
          )}
        </div>

        <div className="st-filters">
          {([
            ['all', `All ${counts.all}`],
            ['NOT_ASSESSED', `Not assessed ${counts.NOT_ASSESSED}`],
            ['LEARNING', `Learning ${counts.LEARNING}`],
            ['DEVELOPING', `Developing ${counts.DEVELOPING}`],
            ['PROFICIENT', `Proficient ${counts.PROFICIENT}`],
            ['MASTERED', `Mastered ${counts.MASTERED}`],
            ...(counts.REVISION_DUE ? [['REVISION_DUE', `Revision due ${counts.REVISION_DUE}`]] : []),
            ...(counts.LOW_CONFIDENCE ? [['LOW_CONFIDENCE', `Thin evidence ${counts.LOW_CONFIDENCE}`]] : []),
          ] as [string, string][]).map(([key, label]) => (
            <button
              key={key}
              className={`st-filter ${filter === key ? 'is-on' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="st-body">
          <div className="st-map">
            {data.sections.map(section => {
              const shown = section.concepts.filter(visible)
              if (shown.length === 0) return null
              return (
                <section key={section.subject} className="st-section">
                  <h2>
                    {SUBJECT_SHORT[section.subject] ?? section.subject}
                    <span className="dq-muted">
                      {section.summary.assessed} of {section.summary.total} assessed
                      {section.summary.averageMastery !== null && ` · avg ${section.summary.averageMastery}`}
                    </span>
                  </h2>
                  <div className="st-grid">
                    {shown.map(n => (
                      <button
                        key={n.conceptId}
                        className={[
                          'st-node',
                          `is-${n.state.toLowerCase().replace('_', '-')}`,
                          n.revisionDue ? 'is-due' : '',
                          selected?.conceptId === n.conceptId ? 'is-selected' : '',
                        ].filter(Boolean).join(' ')}
                        onClick={() => setSelected(n)}
                      >
                        <span className="st-node-label">{n.label}</span>
                        <span className="st-node-meta">
                          {n.state === 'NOT_ASSESSED' ? 'Not assessed' : n.masteryScore}
                          {n.lowConfidenceMastery && <span className="st-thin" title="Thin evidence">?</span>}
                        </span>
                        {/* Two bars, because the two facts are different:
                            how well they did, and how much they have met. */}
                        <span className="st-bars">
                          <span className="st-bar">
                            <i style={{ width: `${n.masteryScore}%` }} />
                          </span>
                          <span className="st-bar is-coverage">
                            <i style={{ width: `${n.coverage ?? 0}%` }} />
                          </span>
                        </span>
                        {n.revisionDue && <span className="st-due-dot" aria-label="Revision due" />}
                      </button>
                    ))}
                  </div>
                </section>
              )
            })}
          </div>

          <aside className="st-detail">
            {selected ? <NodeDetail node={selected} /> : (
              <div className="st-detail-empty">
                <h2>Pick a concept</h2>
                <p className="dq-muted">
                  Every tile shows two bars: the upper one is your mastery, the lower one how much of
                  that concept you have actually seen. They are different questions, and a high score
                  on a concept you have barely met is worth less than it looks.
                </p>
                <p className="dq-muted">
                  There are no prerequisite arrows here. The roadmap asks for them to be drawn by
                  subject experts, and a dependency graph nobody had agreed to would be a guess you
                  could plan around.
                </p>
              </div>
            )}
          </aside>
        </div>
      </main>
    </div>
  )
}

function Stat({ value, label, note, tone }: {
  value: string | number; label: string; note?: string; tone?: 'due' | 'warn'
}) {
  return (
    <div className={`st-stat ${tone ? `is-${tone}` : ''}`}>
      <b>{value}</b>
      <span>{label}</span>
      {note && <small>{note}</small>}
    </div>
  )
}

function NodeDetail({ node: n }: { node: SkillNode }) {
  const seenNote = n.coverage === null
    ? 'No released questions on this concept yet.'
    : `${n.questionsSeen} of ${n.questionsAvailable} questions seen`

  return (
    <div className="st-detail-card">
      <p className="dq-crumb">{SUBJECT_SHORT[n.subject] ?? n.subject}</p>
      <h2>{n.label}</h2>

      <div className="st-chips">
        <span className={`st-chip is-${n.state.toLowerCase().replace('_', '-')}`}>{STATE_LABEL[n.state]}</span>
        {n.revisionDue && <span className="st-chip is-due">Revision due</span>}
        {n.lowConfidenceMastery && <span className="st-chip is-warn">Thin evidence</span>}
      </div>

      {n.nextStep && <p className="st-next">{n.nextStep}</p>}

      <dl className="st-facts">
        {/* The score alone. The raw mastery band is deliberately not printed
            beside it: a score of 85 sits in the band named "Mastered", and
            showing that next to a Proficient chip reads as a contradiction
            rather than as the point. The chip above is the judgement; this
            is the number it was made from. */}
        <div><dt>Mastery score</dt><dd>{n.attempts ? `${n.masteryScore} / 100` : '—'}</dd></div>
        <div>
          <dt>Evidence</dt>
          <dd>
            {n.attempts ? `${n.attempts} answer${n.attempts === 1 ? '' : 's'}` : 'none'}
            <small>{CONFIDENCE_LABEL[n.confidence]}</small>
          </dd>
        </div>
        <div>
          <dt>Coverage</dt>
          <dd>{n.coverage === null ? '—' : `${n.coverage}%`}<small>{seenNote}</small></dd>
        </div>
        {n.accuracy !== null && <div><dt>Accuracy</dt><dd>{n.accuracy}%</dd></div>}
        {n.lastAttemptedAt && <div><dt>Last seen</dt><dd>{relativeDay(n.lastAttemptedAt)}</dd></div>}
        <div>
          <dt>Questions</dt>
          <dd>
            {n.questionsAvailable}
            <small>{n.byDifficulty.EASY} easy · {n.byDifficulty.MEDIUM} medium · {n.byDifficulty.HARD} hard</small>
          </dd>
        </div>
      </dl>

      <p className="st-conf-note">{CONFIDENCE_NOTE[n.confidence]}</p>

      {n.questionsAvailable > 0 ? (
        <div className="st-actions">
          <Link className="lp-btn lp-btn-primary lp-btn-sm" to={practiceHref(n)}>
            Practise this concept
          </Link>
          {/* Offered only where the band actually holds questions, so no
              link leads to an empty problemset. */}
          {(['EASY', 'MEDIUM', 'HARD'] as const)
            .filter(d => n.byDifficulty[d] > 0)
            .map(d => (
              <Link key={d} className="lp-btn lp-btn-ghost lp-btn-sm" to={practiceHref(n, d)}>
                {d[0] + d.slice(1).toLowerCase()}
              </Link>
            ))}
          <Link className="st-evidence" to={`/drills/mastery/${n.conceptId}`}>See the evidence</Link>
        </div>
      ) : (
        <p className="dq-muted">
          Nothing to practise here yet — no question on this concept has been released.
        </p>
      )}
    </div>
  )
}
