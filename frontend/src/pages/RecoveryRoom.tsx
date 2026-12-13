import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import { QuestionContext } from '../components/QuestionContent'
import { RichText } from '../components/RichText'
import { getPreferredLanguage, type Language } from '../lib/language'
import { SUBJECT_SHORT } from '../lib/practice'
import { hasOption, OPTIONS, toggleOption, type Answer } from '../lib/answers'
import {
  KIND_LABEL,
  KIND_NOTE,
  REASON_LABEL,
  signed,
  type RecoveryItem,
  type RecoverySession,
  type SubmitRecoveryResponse,
} from '../lib/recovery'

/**
 * The recovery room.
 *
 * Questions come in pairs and the pairing is the lesson: the one you got
 * wrong, then one you have never seen on the same concept. The room says
 * which is which at every step, because the difference is the only reason
 * the session is worth sitting.
 *
 * In particular it says, before you answer and again afterwards, that the
 * retry does not move your mastery. A candidate who answers their own
 * question correctly and sees nothing change should know that is the rule
 * rather than a fault — and should know the next question is the one that
 * counts.
 *
 * Every verdict comes from the server. The key is not in the page until the
 * answer has been submitted, so a refresh, a second tab or a dropped
 * connection all recover to the same place.
 */

type Phase = 'loading' | 'failed' | 'ready'

const OPTION_KEYS = ['a', 'b', 'c', 'd']

export default function RecoveryRoom() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  usePageMeta('Recovery — RankArenas', 'Put right what went wrong on your last paper.')

  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState<string | null>(null)
  const [session, setSession] = useState<RecoverySession | null>(null)
  const [language] = useState<Language>(getPreferredLanguage)

  const [cursor, setCursor] = useState(0)
  const [picked, setPicked] = useState<Answer | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const [verdict, setVerdict] = useState<SubmitRecoveryResponse | null>(null)

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<RecoverySession>(`/recovery/${id}`, { params: { language } })
      setSession(data)
      // Open on the first question still unanswered, so returning to a
      // half-finished session carries on rather than starting again.
      const next = data.items.findIndex(i => !i.answered)
      setCursor(next === -1 ? Math.max(0, data.items.length - 1) : next)
      setPhase('ready')
    } catch {
      setError('That recovery session could not be opened.')
      setPhase('failed')
    }
  }, [id, language])

  useEffect(() => { void load() }, [load])

  const item: RecoveryItem | null = session?.items[cursor] ?? null
  const answered = !!(item?.answered || verdict)
  const total = session?.items.length ?? 0

  // The retry that this transfer follows, so the room can name what it varies.
  const partner = useMemo(() => {
    if (!session || !item || item.kind !== 'TRANSFER') return null
    return session.items.find(i => i.kind === 'RETRY' && i.originQuestionId === item.originQuestionId) ?? null
  }, [session, item])

  const pick = useCallback((option: string) => {
    if (answered || submitting || !item?.question) return
    const multi = item.question.questionType === 'MSQ'
    setPicked(prev => (multi ? toggleOption(prev, option) : option))
  }, [answered, submitting, item])

  const submit = useCallback(async (kind: 'answer' | 'skip') => {
    if (!session || !item || submitting || answered) return
    setSubmitting(true)
    try {
      const { data } = await api.post<SubmitRecoveryResponse>(
        `/recovery/${session.id}/items/${item.id}/${kind}`,
        { answer: kind === 'answer' ? picked : undefined, timeTakenSeconds: 0 },
      )
      setVerdict(data)
      setSession(s => s && ({
        ...s,
        answered: data.answered,
        items: s.items.map(i => i.id === item.id
          ? { ...i, answered: true, result: data.result, masteryDelta: data.mastery?.delta ?? 0 }
          : i),
      }))
    } catch {
      setError('That answer could not be recorded. Try again.')
    } finally {
      setSubmitting(false)
    }
  }, [session, item, submitting, answered, picked])

  const advance = useCallback(() => {
    if (!session) return
    if (cursor + 1 >= session.items.length) {
      navigate(`/recovery/${session.id}/result`)
      return
    }
    setCursor(c => c + 1)
    setPicked(undefined)
    setVerdict(null)
  }, [session, cursor, navigate])

  // Keyboard: options, then submit or advance on Enter.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      const k = e.key.toLowerCase()
      const oi = OPTION_KEYS.indexOf(k)
      if (oi >= 0) { e.preventDefault(); pick(OPTIONS[oi]); return }
      if (e.key === 'Enter') {
        e.preventDefault()
        if (answered) advance()
        else if (picked !== undefined) void submit('answer')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pick, submit, advance, answered, picked])

  if (phase === 'loading') {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell dq-page">
          <div className="dq-layout">
            <div className="db-skel" style={{ height: 460 }} />
            <div className="db-skel" style={{ height: 300 }} />
          </div>
        </main>
      </div>
    )
  }
  if (phase === 'failed' || !session || !item) {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell dq-page">
          <div className="dq-error">
            <p>{error ?? 'That recovery session could not be opened.'}</p>
            <Link className="lp-btn lp-btn-primary lp-btn-sm" to="/drills">Back to training</Link>
          </div>
        </main>
      </div>
    )
  }

  const q = item.question
  const reveal = verdict?.reveal.correctOption ?? q?.correctOption ?? null
  const solution = verdict?.solution ?? q?.solution ?? null

  return (
    <div className="lp db-page">
      <LandingNav active="Daily Drill" />
      <main className="lp-shell dq-page">
        <div className="dq-layout rv-layout">
          <section className="dq-main">
            {/* The pair, drawn as pairs rather than as a flat strip, so the
                retry and its transfer read as one unit of work. */}
            <div className="rv-progress">
              {session.items.map((it, i) => (
                <span
                  key={it.id}
                  className={[
                    'rv-seg',
                    `is-${it.kind.toLowerCase()}`,
                    it.answered ? `is-${(it.result ?? 'skipped').toLowerCase()}` : 'is-todo',
                    i === cursor ? 'is-current' : '',
                  ].filter(Boolean).join(' ')}
                  aria-hidden="true"
                />
              ))}
              <span className="dq-progress-count">{cursor + 1} / {total}</span>
            </div>

            <div className="dq-card">
              <div className="dq-card-head">
                <span className={`rv-kind is-${item.kind.toLowerCase()}`}>{KIND_LABEL[item.kind]}</span>
                <span className="dq-concept">{item.conceptLabel}</span>
                <span className="dq-dot">·</span>
                <span className="dq-muted">{SUBJECT_SHORT[q?.subject ?? ''] ?? q?.subject}</span>
              </div>

              <p className="rv-why">
                {REASON_LABEL[item.reason]}
                {item.kind === 'TRANSFER' && partner ? ' — here is a different one on the same idea.' : '.'}
              </p>
              <p className="rv-kind-note">{KIND_NOTE[item.kind]}</p>

              {q ? (
                <>
                  <QuestionContext q={q as never} />
                  <div className="dq-stem"><RichText html={q.text} /></div>

                  <div className="dq-opts">
                    {OPTIONS.map((letter, i) => {
                      const text = (q as unknown as Record<string, string>)[`option${letter}`]
                      if (!text) return null
                      const chosen = hasOption(picked, letter)
                      const isKey = answered && reveal === letter
                      const isWrong = answered && chosen && reveal !== letter
                      return (
                        <button
                          key={letter}
                          type="button"
                          className={[
                            'dq-opt',
                            chosen ? 'is-picked' : '',
                            isKey ? 'is-correct' : '',
                            isWrong ? 'is-wrong' : '',
                          ].filter(Boolean).join(' ')}
                          disabled={answered || submitting}
                          onClick={() => pick(letter)}
                        >
                          <span className="dq-opt-key">{OPTION_KEYS[i].toUpperCase()}</span>
                          <span className="dq-opt-text"><RichText html={text} /></span>
                          {isKey && <span className="dq-opt-tag is-correct">Correct</span>}
                          {isWrong && <span className="dq-opt-tag is-wrong">Your answer</span>}
                        </button>
                      )
                    })}
                  </div>
                </>
              ) : (
                <p className="dq-muted">This question is no longer available.</p>
              )}

              {answered && (
                <div className={`dq-feedback ${verdict?.correct ? 'is-correct' : 'is-incorrect'}`}>
                  <div className="dq-feedback-top">
                    <span className="dq-feedback-verdict">
                      {verdict?.result === 'SKIPPED' ? 'Skipped' : verdict?.correct ? 'Correct' : 'Not quite'}
                    </span>
                    {/* The headline of the whole feature: what this answer
                        did, or deliberately did not do, to their mastery. */}
                    {verdict?.mastery ? (
                      <span className="rv-mastery">
                        {verdict.mastery.label} {signed(verdict.mastery.delta)} → {verdict.mastery.after}
                      </span>
                    ) : (
                      <span className="rv-mastery is-withheld">No change to mastery</span>
                    )}
                  </div>
                  {verdict?.masteryWithheldBecause && (
                    <p className="rv-withheld-note">{verdict.masteryWithheldBecause}</p>
                  )}
                  {solution ? (
                    <div className="dq-solution">
                      <div className="dq-solution-label">Explanation</div>
                      <div className="dq-solution-text"><RichText html={solution} /></div>
                    </div>
                  ) : (
                    <p className="dq-no-solution">No written explanation has been added for this question yet.</p>
                  )}
                </div>
              )}

              <div className="dq-actions">
                {!answered ? (
                  <>
                    <button
                      className="lp-btn lp-btn-primary dq-primary"
                      disabled={picked === undefined || submitting}
                      onClick={() => void submit('answer')}
                    >
                      Check answer
                    </button>
                    <button className="dq-skip" disabled={submitting} onClick={() => void submit('skip')}>
                      Skip
                    </button>
                  </>
                ) : (
                  <button className="lp-btn lp-btn-primary dq-primary" onClick={advance}>
                    {cursor + 1 >= total ? 'See your summary' : 'Next question'}
                  </button>
                )}
                <span className="dq-kbd-hint">A–D to pick · Enter to continue</span>
              </div>
            </div>
          </section>

          <aside className="dq-rail">
            <div className="rv-rail-card">
              <h2>This session</h2>
              <p className="dq-muted">
                Recovering {session.plan?.opportunitiesUsed ?? 0} mistake
                {(session.plan?.opportunitiesUsed ?? 0) === 1 ? '' : 's'} from your paper, worth{' '}
                <b>{session.recoverableMarks}</b> mark{session.recoverableMarks === 1 ? '' : 's'}.
              </p>
              <p className="dq-muted">
                Each one is your own question first, then a new question on the same concept.
                <b> Only the new question changes your mastery.</b>
              </p>
              {session.plan?.uncovered?.length ? (
                <div className="rv-uncovered">
                  <h3>Not covered</h3>
                  <ul>
                    {session.plan.uncovered.map(u => (
                      <li key={u.questionId}>
                        <b>{u.conceptLabel}</b> — {u.why}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <Link className="dq-leave" to="/drills">Leave for now</Link>
            </div>
          </aside>
        </div>
      </main>
    </div>
  )
}
