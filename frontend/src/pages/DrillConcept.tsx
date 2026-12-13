import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import LandingFooter from '../components/landing/LandingFooter'
import { SUBJECT_COLOR, SUBJECT_LABEL, titleCase } from '../lib/practice'
import {
  drillDateLabel,
  duration,
  masteryColor,
  REASON_COLOR,
  REASON_LABEL,
  signed,
  type MasteryLevel,
  type SelectionReason,
} from '../lib/drills'
import type { Difficulty, Section } from '../lib/types'

/**
 * One concept, and the evidence behind its score.
 *
 * A mastery number is only worth having if a candidate can see what produced
 * it. This page is that: every drill attempt on the concept, what it was
 * worth, how long it took, and why the engine chose it — so "41, Developing"
 * is a claim they can check rather than one they have to accept.
 */

interface AttemptRow {
  drillId: string
  drillDate: string
  difficulty: Difficulty
  selectionReason: SelectionReason
  result: 'CORRECT' | 'INCORRECT' | 'SKIPPED'
  timeTakenSeconds: number
  masteryDelta: number
  answeredAt: string
  questionId: string | null
}

interface ConceptDetail {
  exam: string
  conceptId: string
  label: string
  subject: Section | null
  masteryScore: number
  level: MasteryLevel
  currentDifficulty: Difficulty
  totalAttempts: number
  correctAttempts: number
  incorrectAttempts: number
  skippedAttempts: number
  avgTimeSeconds: number
  nextRevisionAt: string | null
  revisionStage: number
  history: AttemptRow[]
}

export default function DrillConcept() {
  // The concept id is a slug path ("QUANT/percentage"), so the route is a
  // wildcard and the segments arrive in `*`.
  const params = useParams()
  const conceptId = (params['*'] ?? '').replace(/^\/+|\/+$/g, '')

  usePageMeta('Concept progress — RankArenas', 'Your record on one concept.')

  const [data, setData] = useState<ConceptDetail | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .get(`/drills/mastery/${conceptId}`)
      .then(r => {
        if (cancelled) return
        setData(r.data)
        setState('ready')
      })
      .catch(e => {
        if (cancelled) return
        setError(e?.response?.data?.error ?? "Couldn't load this concept.")
        setState('failed')
      })
    return () => {
      cancelled = true
    }
  }, [conceptId])

  if (state === 'loading') {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell">
          <div className="db-skel" style={{ height: 260, marginTop: 30 }} />
        </main>
      </div>
    )
  }

  if (state === 'failed' || !data) {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell">
          <div className="mk-empty" style={{ marginTop: 40 }}>
            <div className="mk-empty-icon" aria-hidden="true">📘</div>
            <p className="mk-empty-title">{error}</p>
            <p className="mk-empty-body">
              A concept appears here once a drill has asked you about it.
            </p>
            <Link to="/drills" className="lp-btn lp-btn-primary lp-btn-sm">
              Back to your drills
            </Link>
          </div>
        </main>
        <LandingFooter />
      </div>
    )
  }

  const accuracy = data.totalAttempts
    ? Math.round((data.correctAttempts / data.totalAttempts) * 100)
    : null

  return (
    <div className="lp db-page">
      <LandingNav active="Daily Drill" />

      <main className="lp-shell dr-page">
        <header className="mk-head">
          <Link to="/drills" className="lp-link-arrow dr-back">
            <span aria-hidden="true">←</span> Your drills
          </Link>
          <span className="mk-badge" style={{ color: data.subject ? SUBJECT_COLOR[data.subject] : undefined }}>
            {data.subject ? SUBJECT_LABEL[data.subject] ?? data.subject : 'Concept'}
          </span>
          <h1 className="mk-title">{data.label}</h1>
        </header>

        <section className="db-card">
          <div className="dr-concept-hero">
            <div className="dr-concept-score-big" style={{ color: masteryColor(data.masteryScore) }}>
              {data.masteryScore}
              <span className="dr-concept-level">{data.level.name}</span>
            </div>
            <span className="dr-meter dr-meter-lg">
              <span
                className="dr-meter-fill"
                style={{ width: `${data.masteryScore}%`, background: masteryColor(data.masteryScore) }}
              />
            </span>
          </div>

          <div className="dr-score-stats">
            <Stat value={String(data.totalAttempts)} label="Attempts" />
            <Stat value={accuracy === null ? '—' : `${accuracy}%`} label="Accuracy" />
            <Stat value={String(data.correctAttempts)} label="Correct" />
            <Stat value={String(data.incorrectAttempts)} label="Incorrect" />
            <Stat value={String(data.skippedAttempts)} label="Skipped" />
            <Stat value={duration(data.avgTimeSeconds)} label="Average time" />
            <Stat value={titleCase(data.currentDifficulty)} label="Asked at" />
            <Stat
              value={data.nextRevisionAt ? drillDateLabel(data.nextRevisionAt.slice(0, 10)) : '—'}
              label="Next revision"
              hint={data.revisionStage > 0 ? `Stage ${data.revisionStage}` : undefined}
            />
          </div>
        </section>

        <section className="db-card">
          <header className="db-card-head">
            <h2 className="db-card-title">Every attempt</h2>
          </header>
          {data.history.length === 0 ? (
            <p className="db-empty-line">No attempts recorded.</p>
          ) : (
            <div className="dr-hist-wrap">
              <table className="dr-hist">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Result</th>
                    <th>Difficulty</th>
                    <th>Why asked</th>
                    <th>Time</th>
                    <th>Mastery</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.history.map((a, i) => (
                    <tr key={`${a.drillId}-${i}`}>
                      <td>{drillDateLabel(a.drillDate)}</td>
                      <td>
                        <span className={`dr-review-verdict ${verdictClass(a.result)}`}>
                          {a.result === 'CORRECT' ? '✓' : a.result === 'SKIPPED' ? '—' : '✗'}
                        </span>{' '}
                        {titleCase(a.result)}
                      </td>
                      <td>
                        <span className={`mk-diff mk-diff-${a.difficulty.toLowerCase()}`}>
                          {titleCase(a.difficulty)}
                        </span>
                      </td>
                      <td style={{ color: REASON_COLOR[a.selectionReason] }}>
                        {REASON_LABEL[a.selectionReason]}
                      </td>
                      <td className="lp-num">{duration(a.timeTakenSeconds)}</td>
                      <td className={`lp-num ${a.masteryDelta > 0 ? 'dr-up' : a.masteryDelta < 0 ? 'dr-down' : ''}`}>
                        {a.masteryDelta === 0 ? '—' : signed(a.masteryDelta)}
                      </td>
                      <td>
                        <Link to={`/drills/${a.drillId}/result`} className="lp-link-arrow">
                          Drill <span aria-hidden="true">→</span>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="dr-legend-note">
            Mastery moves on evidence, never on the calendar: a day you do not drill changes nothing here. A
            single attempt is capped in how far it can move the score, and the score cannot pass a ceiling that
            rises with the number of attempts behind it.
          </p>
        </section>
      </main>

      <LandingFooter />
    </div>
  )
}

function Stat({ value, label, hint }: { value: string; label: string; hint?: string }) {
  return (
    <div className="dr-stat">
      <span className="dr-stat-value">{value}</span>
      <span className="dr-stat-label">{label}</span>
      {hint && <span className="dr-stat-hint">{hint}</span>}
    </div>
  )
}

function verdictClass(result: string): string {
  return result === 'CORRECT' ? 'is-right' : result === 'SKIPPED' ? 'is-skipped' : 'is-wrong'
}
