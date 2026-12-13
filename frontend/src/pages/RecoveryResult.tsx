import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import { RichText } from '../components/RichText'
import { getPreferredLanguage } from '../lib/language'
import {
  KIND_LABEL,
  recoveryHeadline,
  REASON_LABEL,
  signed,
  type RecoveryResultResponse,
} from '../lib/recovery'

/**
 * What a recovery session actually demonstrated.
 *
 * The page refuses to flatter. A candidate who re-answered their own
 * questions correctly after reading the explanations has shown nothing yet,
 * so the retries are reported separately and the headline counts only the
 * unseen questions. That is the number that means anything, and putting the
 * two together would turn the whole feature into a participation badge.
 */
export default function RecoveryResult() {
  const { id } = useParams<{ id: string }>()
  usePageMeta('Recovery summary — RankArenas', 'What you put right.')

  const [data, setData] = useState<RecoveryResultResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.get<RecoveryResultResponse>(`/recovery/${id}/result`, {
          params: { language: getPreferredLanguage() },
        })
        setData(res.data)
      } catch {
        setError('That summary could not be loaded.')
      }
    })()
  }, [id])

  if (error) {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell dq-page">
          <div className="dq-error">
            <p>{error}</p>
            <Link className="lp-btn lp-btn-primary lp-btn-sm" to="/drills">Back to training</Link>
          </div>
        </main>
      </div>
    )
  }
  if (!data) {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell dq-page"><div className="db-skel" style={{ height: 420 }} /></main>
      </div>
    )
  }

  const s = data.summary
  const back = data.sourceType === 'CONTEST'
    ? `/contests/${data.sourceId}/result`
    : `/mocks/${data.sourceId}/result`

  return (
    <div className="lp db-page">
      <LandingNav active="Daily Drill" />
      <main className="lp-shell dq-page">
        <div className="rv-result">
          <header className="rv-result-head">
            <p className="dq-crumb">Recovery</p>
            <h1>{recoveryHeadline(s)}</h1>
            <p className="dq-muted">
              From a paper that cost you <b>{data.recoverableMarks}</b> mark
              {data.recoverableMarks === 1 ? '' : 's'} on the questions you went back to.
            </p>
          </header>

          <div className="rv-stats">
            <div className="rv-stat">
              <b>{s.transfersCorrect} / {s.transfersAnswered}</b>
              <span>New questions right</span>
              <small>The only evidence that a concept transferred.</small>
            </div>
            <div className="rv-stat is-quiet">
              <b>{s.retriesCorrect} / {s.retriesAnswered}</b>
              <span>Own questions re-answered</span>
              <small>Recorded, but not counted — you had already seen them.</small>
            </div>
            <div className="rv-stat">
              <b>{s.conceptsRecovered}</b>
              <span>Concept{s.conceptsRecovered === 1 ? '' : 's'} recovered</span>
              <small>At least one unseen question right.</small>
            </div>
          </div>

          {s.concepts.length > 0 && (
            <section className="rv-card">
              <h2>Concept by concept</h2>
              <table className="rv-table">
                <thead>
                  <tr><th>Concept</th><th>New questions</th><th>Mastery</th></tr>
                </thead>
                <tbody>
                  {s.concepts.map(c => (
                    <tr key={c.conceptId}>
                      <td>{c.label}</td>
                      <td>{c.correct} of {c.attempted} right</td>
                      <td className={c.delta > 0 ? 'is-up' : c.delta < 0 ? 'is-down' : ''}>
                        {c.delta === 0 ? '—' : signed(c.delta)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {data.plan?.uncovered?.length ? (
            <section className="rv-card">
              <h2>What this session could not cover</h2>
              <p className="dq-muted">
                These mistakes had no unseen question on the same concept to offer, so they
                were left out rather than filled with something unrelated.
              </p>
              <ul className="rv-uncovered-list">
                {data.plan.uncovered.map(u => (
                  <li key={u.questionId}><b>{u.conceptLabel}</b> — {u.why}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="rv-card">
            <h2>Every question</h2>
            {data.items.map(i => (
              <details key={i.id} className="rv-review">
                <summary>
                  <span className={`rv-kind is-${i.kind.toLowerCase()}`}>{KIND_LABEL[i.kind]}</span>
                  <span className={`rv-verdict is-${(i.result ?? 'skipped').toLowerCase()}`}>
                    {i.result === 'CORRECT' ? 'Correct' : i.result === 'INCORRECT' ? 'Wrong' : 'Skipped'}
                  </span>
                  <span className="dq-muted">{i.conceptLabel}</span>
                </summary>
                <div className="rv-review-body">
                  <p className="rv-why">{REASON_LABEL[i.reason]}.</p>
                  {i.question ? (
                    <>
                      <div className="dq-stem"><RichText html={i.question.text} /></div>
                      {i.question.solution && (
                        <div className="dq-solution">
                          <div className="dq-solution-label">Explanation</div>
                          <div className="dq-solution-text"><RichText html={i.question.solution} /></div>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="dq-muted">This question is no longer available.</p>
                  )}
                </div>
              </details>
            ))}
          </section>

          <div className="rv-result-actions">
            <Link className="lp-btn lp-btn-primary" to="/drills">Back to training</Link>
            <Link className="lp-btn lp-btn-ghost" to={back}>See the original paper</Link>
          </div>
        </div>
      </main>
    </div>
  )
}
