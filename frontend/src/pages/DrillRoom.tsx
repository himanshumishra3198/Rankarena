import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import { QuestionContext } from '../components/QuestionContent'
import { RichText } from '../components/RichText'
import LanguageToggle from '../components/LanguageToggle'
import { getPreferredLanguage, setPreferredLanguage, type Language } from '../lib/language'
import { SUBJECT_COLOR, SUBJECT_SHORT, titleCase } from '../lib/practice'
import { hasOption, OPTIONS, toggleOption, type Answer } from '../lib/answers'
import {
  duration,
  REASON_HINT,
  REASON_LABEL,
  REASON_COLOR,
  signed,
  type DrillRoomQuestion,
  type DrillRoomResponse,
  type SubmitResponse,
} from '../lib/drills'

/**
 * The drill room.
 *
 * A training session, not an examination. One question at a time, no paper to
 * navigate, no palette, no clock counting down — and the answer the moment it
 * is submitted, because being told you were wrong and why is the entire point.
 *
 * Everything the screen shows comes from the server on load, and after each
 * answer from the server's reply. The client keeps no verdict of its own and
 * cannot: the key arrives only in the response to the submission. That is
 * what makes a refresh, a second device, a flat battery and a dropped
 * connection all recover to exactly the same place — and what makes the
 * mastery score unspoofable from here.
 */

type Phase = 'loading' | 'failed' | 'ready' | 'gone'

export default function DrillRoom() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  usePageMeta('Daily Drill — RankArena', 'Your personalised practice session.')

  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState<string | null>(null)
  const [drill, setDrill] = useState<DrillRoomResponse | null>(null)
  const [language, setLanguage] = useState<Language>(getPreferredLanguage)

  /** Which question is on screen. An index into `drill.questions`. */
  const [cursor, setCursor] = useState(0)
  const [picked, setPicked] = useState<Answer | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  /** The server's reply to the question currently on screen. */
  const [verdict, setVerdict] = useState<SubmitResponse | null>(null)

  /** Seconds on the current question, for the server's pace figures. */
  const [elapsed, setElapsed] = useState(0)
  // Stamped when a question is put on screen, not at render: reading the
  // clock during render is impure, and the value would be wrong anyway —
  // the question the candidate is looking at arrives after the first render.
  const startedAt = useRef(0)

  // ── Load, or resume ──────────────────────────────────────────────────────
  //
  // `/drills/today` has no id, so it is resolved first and then replaced in
  // the address bar with the drill's own URL — a link to a drill should be a
  // link to that drill, not to whatever today happens to be.
  //
  // The phase is never reset to 'loading' on a re-read. On first mount it
  // already is, and a language change does not move the questions — so the
  // drill stays on screen while the translated copy arrives.
  //
  // `cancelled` matters: switching language twice quickly would otherwise let
  // the first response land after the second and put the room back into the
  // language the candidate just left.
  useEffect(() => {
    let cancelled = false

    void (async () => {
      try {
        let drillId = id
        if (!drillId || drillId === 'today') {
          const today = await api.get('/drills/today', { params: { language } })
          if (cancelled) return
          if (!today.data?.available || !today.data.drill) {
            setError(
              today.data?.reason === 'DISABLED'
                ? 'Daily drills are switched off for this examination at the moment.'
                : 'There are no drill questions available yet. One appears once a contest has run or a mock test has been published.',
            )
            setPhase('gone')
            return
          }
          drillId = today.data.drill.id
          navigate(`/drills/${drillId}`, { replace: true })
        }

        // `start` is idempotent and returns the same payload as a plain read,
        // so there is no separate "have I started this" branch to get wrong.
        const res = await api.post(`/drills/${drillId}/start`, {}, { params: { language } })
        if (cancelled) return
        const data = res.data as DrillRoomResponse
        setDrill(data)

        // Resume at the first unanswered question. A candidate coming back
        // should not have to click past the ones they have done.
        const next = data.questions.findIndex(q => !q.answered)
        setCursor(next === -1 ? Math.max(data.questions.length - 1, 0) : next)
        setVerdict(null)
        setPicked(undefined)
        startedAt.current = Date.now()
        setElapsed(0)
        setPhase('ready')
      } catch (e) {
        if (cancelled) return
        const res = (e as { response?: { status?: number; data?: { error?: string; code?: string } } }).response
        if (res?.status === 404) {
          setError('That drill does not exist, or is not yours.')
          setPhase('gone')
          return
        }
        if (res?.data?.code === 'EXPIRED') {
          setError("That drill's day has passed. Today's drill is ready instead.")
          setPhase('gone')
          return
        }
        if (res?.data?.code === 'NO_QUESTIONS') {
          setError('This drill has no questions.')
          setPhase('gone')
          return
        }
        setError(res?.data?.error ?? "Couldn't open the drill.")
        setPhase('failed')
      }
    })()

    return () => {
      cancelled = true
    }
  }, [id, language, navigate])

  // The per-question timer. Counting up, not down — a drill has no deadline,
  // and the figure is there so the engine can tell a fluent answer from a
  // laboured one.
  useEffect(() => {
    if (phase !== 'ready' || verdict) return
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt.current) / 1000)), 1000)
    return () => clearInterval(t)
  }, [phase, verdict, cursor])

  const current: DrillRoomQuestion | undefined = drill?.questions[cursor]

  /** How many right answers in a row, within this session. */
  const streak = useMemo(() => {
    if (!drill) return 0
    let n = 0
    for (const q of drill.questions) {
      if (!q.answered) continue
      if (q.attempt?.result === 'CORRECT') n++
      else n = 0
    }
    return n
  }, [drill])

  const answeredCount = drill?.questions.filter(q => q.answered).length ?? 0
  const total = drill?.questions.length ?? 0

  function changeLanguage(next: Language) {
    setPreferredLanguage(next)
    setLanguage(next)
  }

  /** Replaces one question in place after it has been answered. */
  function recordLocally(questionId: string, res: SubmitResponse) {
    setDrill(d =>
      d
        ? {
            ...d,
            answeredCount: res.answeredCount,
            status: res.drillStatus,
            questions: d.questions.map(q =>
              q.questionId === questionId
                ? {
                    ...q,
                    answered: true,
                    question: {
                      ...q.question,
                      // The key and the explanation, now that they are ours.
                      correctOption: res.reveal.correctOption,
                      correctOptions: res.reveal.correctOptions,
                      solution: res.solution,
                    },
                    attempt: {
                      answer: picked ?? null,
                      result: res.result,
                      timeTakenSeconds: res.timeTakenSeconds,
                      masteryDelta: res.mastery.delta,
                    },
                  }
                : q,
            ),
          }
        : d,
    )
  }

  async function submit(kind: 'answer' | 'skip') {
    if (!drill || !current || submitting || verdict) return
    if (kind === 'answer' && !picked) return
    setSubmitting(true)
    const timeTakenSeconds = Math.max(0, Math.floor((Date.now() - startedAt.current) / 1000))
    try {
      const res = await api.post(
        `/drills/${drill.id}/questions/${current.questionId}/${kind}`,
        kind === 'answer' ? { answer: picked, timeTakenSeconds } : { timeTakenSeconds },
      )
      const body = res.data as SubmitResponse
      setVerdict(body)
      recordLocally(current.questionId, body)
    } catch (e) {
      const res = (e as { response?: { data?: { error?: string; code?: string } } }).response
      if (res?.data?.code === 'EXPIRED') {
        setError("This drill's day has passed, so it can no longer be answered.")
        setPhase('gone')
        return
      }
      // Anything else — a dropped connection, a 500 — leaves the question
      // unanswered and re-submittable. Nothing was recorded, so trying again
      // is safe, and if the request did land the duplicate is returned as the
      // answer of record rather than overwriting it.
      setError(res?.data?.error ?? 'That answer did not reach the server. Try again.')
    } finally {
      setSubmitting(false)
    }
  }

  function next() {
    if (!drill) return
    setError(null)
    const upcoming = drill.questions.findIndex((q, i) => i > cursor && !q.answered)
    if (upcoming === -1) {
      const anyLeft = drill.questions.findIndex(q => !q.answered)
      if (anyLeft === -1) {
        navigate(`/drills/${drill.id}/result`)
        return
      }
      setCursor(anyLeft)
    } else {
      setCursor(upcoming)
    }
    setVerdict(null)
    setPicked(undefined)
    startedAt.current = Date.now()
    setElapsed(0)
  }

  // ── Shells ───────────────────────────────────────────────────────────────

  if (phase === 'loading') {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell">
          <div className="db-skel" style={{ height: 420, marginTop: 30 }} />
        </main>
      </div>
    )
  }

  if (phase === 'gone' || phase === 'failed' || !drill || !current) {
    return (
      <div className="lp db-page">
        <LandingNav active="Daily Drill" />
        <main className="lp-shell">
          <div className="mk-empty" style={{ marginTop: 40 }}>
            <div className="mk-empty-icon" aria-hidden="true">🎯</div>
            <p className="mk-empty-title">{error ?? "Couldn't open the drill."}</p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
              <button className="lp-btn lp-btn-primary lp-btn-sm" onClick={() => navigate('/drills/today')}>
                Today's drill
              </button>
              <button className="lp-btn lp-btn-ghost lp-btn-sm" onClick={() => navigate('/drills')}>
                Progress &amp; history
              </button>
            </div>
          </div>
        </main>
      </div>
    )
  }

  const q = current.question
  const answered = Boolean(verdict) || current.answered
  const shownVerdict = verdict ?? (current.attempt ? fromAttempt(current) : null)
  const multi = q.questionType === 'MSQ'
  const pct = total ? Math.round((answeredCount / total) * 100) : 0

  return (
    <div className="lp db-page dr-room-page">
      <LandingNav active="Daily Drill" />

      <main className="lp-shell dr-room">
        {/* ── Progress ───────────────────────────────────────────────── */}
        <div className="dr-room-top">
          <div className="dr-room-count">
            Question <b>{cursor + 1}</b> of {total}
          </div>
          <div className="dr-room-bar">
            <div className="dr-room-bar-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="dr-room-right">
            {streak >= 2 && (
              <span className="dr-room-streak" title="Correct answers in a row">
                <span aria-hidden="true">⚡</span> {streak} in a row
              </span>
            )}
            <span className="dr-room-timer" aria-label="Time on this question">
              {duration(answered ? (shownVerdict?.timeTakenSeconds ?? elapsed) : elapsed)}
            </span>
            <LanguageToggle value={language} onChange={changeLanguage} />
          </div>
        </div>

        {/* ── The question ───────────────────────────────────────────── */}
        <section className="dr-q">
          <header className="dr-q-head">
            <span className="dr-q-subject" style={{ color: SUBJECT_COLOR[q.subject] }}>
              {SUBJECT_SHORT[q.subject] ?? q.subject}
            </span>
            <span className="dr-q-concept">{current.conceptLabel}</span>
            <span className={`mk-diff mk-diff-${current.difficulty.toLowerCase()}`}>
              {titleCase(current.difficulty)}
            </span>
            <span
              className="dr-q-reason"
              style={{ color: REASON_COLOR[current.selectionReason] }}
              title={REASON_HINT[current.selectionReason]}
            >
              {REASON_LABEL[current.selectionReason]}
            </span>
          </header>

          <QuestionContext q={{ ...q, questionType: q.questionType, language }} />
          {q.imageUrl && (
            <div className="qd-image">
              <img src={q.imageUrl} alt="Question diagram" />
            </div>
          )}
          {q.text && <RichText as="div" className="dr-q-text" html={q.text} />}

          {/* Options. The same letters and the same shapes as the exam room,
              so a candidate is not learning a second interface. */}
          <div className="dr-opts">
            {OPTIONS.map(opt => {
              const isPicked = hasOption(answered ? (current.attempt?.answer as Answer) ?? picked : picked, opt)
              const isKey = answered && isKeyOption(shownVerdict, q, opt)
              const cls = answered
                ? isKey
                  ? 'is-correct'
                  : isPicked
                    ? 'is-wrong'
                    : ''
                : isPicked
                  ? 'is-picked'
                  : ''
              return (
                <button
                  key={opt}
                  type="button"
                  className={`dr-opt ${cls}`}
                  disabled={answered || submitting}
                  aria-pressed={isPicked}
                  onClick={() =>
                    setPicked(prev => (multi ? toggleOption(prev, opt) : opt))
                  }
                >
                  <span className="dr-opt-letter">{opt}</span>
                  <span className="dr-opt-text">
                    <RichText html={optionText(q, opt)} />
                  </span>
                  {answered && isKey && <span className="opt-tag correct-tag">✓ Correct</span>}
                  {answered && isPicked && !isKey && <span className="opt-tag wrong-tag">Your answer</span>}
                </button>
              )
            })}
          </div>

          {multi && !answered && (
            <p className="xa-multi-hint">
              <strong>More than one option is correct.</strong> Tick every one that applies.
            </p>
          )}

          {/* ── The verdict ──────────────────────────────────────────── */}
          {answered && shownVerdict && (
            <div className={`dr-verdict ${verdictClass(shownVerdict.result)}`}>
              <div className="dr-verdict-top">
                <span className="dr-verdict-text">
                  {shownVerdict.result === 'CORRECT'
                    ? '✓ Correct'
                    : shownVerdict.result === 'SKIPPED'
                      ? '— Skipped'
                      : '✗ Not this time'}
                </span>
                {/* The real figure the engine calculated, or nothing. A drill
                    never invents a mastery change for the sake of the screen. */}
                {shownVerdict.mastery.delta !== 0 && (
                  <span className="dr-verdict-mastery">
                    {current.conceptLabel} {signed(shownVerdict.mastery.delta)}
                    {shownVerdict.mastery.level.name && (
                      <span className="dr-verdict-level"> · {shownVerdict.mastery.level.name}</span>
                    )}
                  </span>
                )}
              </div>
              {shownVerdict.result !== 'CORRECT' && (
                <p className="dr-verdict-hint">{REASON_HINT[current.selectionReason]}</p>
              )}
            </div>
          )}

          {answered &&
            (q.solution ? (
              <div className="qd-solution dr-solution">
                <div className="qd-solution-title">💡 Solution</div>
                <RichText as="div" className="sol-explain-text" html={q.solution} />
              </div>
            ) : (
              <p className="qd-no-solution">No written solution has been added for this one yet.</p>
            ))}

          {error && <p className="dr-room-error">{error}</p>}

          {/* ── Controls ─────────────────────────────────────────────── */}
          <footer className="dr-q-foot">
            {!answered ? (
              <>
                <button
                  className="lp-btn lp-btn-primary"
                  disabled={!picked || submitting}
                  onClick={() => submit('answer')}
                >
                  {submitting ? 'Checking…' : 'Submit Answer'}
                </button>
                <button
                  className="lp-btn lp-btn-ghost"
                  disabled={submitting}
                  onClick={() => submit('skip')}
                >
                  Skip
                </button>
              </>
            ) : (
              <button className="lp-btn lp-btn-primary" onClick={next}>
                {answeredCount >= total ? 'See your summary' : 'Next Question'}{' '}
                <span aria-hidden="true">→</span>
              </button>
            )}
            <span className="dr-q-foot-note">
              {answered ? 'Nothing is scored here — this is practice.' : 'Answer or skip to see the explanation.'}
            </span>
          </footer>
        </section>
      </main>
    </div>
  )
}

function optionText(q: DrillRoomQuestion['question'], opt: string): string {
  return ({ A: q.optionA, B: q.optionB, C: q.optionC, D: q.optionD } as Record<string, string>)[opt] ?? ''
}

function verdictClass(result: SubmitResponse['result']): string {
  return result === 'CORRECT' ? 'is-right' : result === 'SKIPPED' ? 'is-skipped' : 'is-wrong'
}

/**
 * Whether an option is part of the key.
 *
 * Reads the submission's own reveal where there is one — it is the freshest
 * answer and the only one a just-submitted question has — and falls back to
 * the question's fields, which is where a resumed drill's already-answered
 * questions carry theirs.
 */
function isKeyOption(
  verdict: SubmitResponse | null,
  q: DrillRoomQuestion['question'],
  opt: string,
): boolean {
  const correctOptions = verdict?.reveal.correctOptions ?? q.correctOptions
  if (q.questionType === 'MSQ') return (correctOptions ?? []).includes(opt)
  const single = verdict?.reveal.correctOption ?? q.correctOption
  return opt === single
}

/**
 * The verdict for a question answered before this page was opened.
 *
 * Rebuilt from the stored attempt rather than kept in a second piece of
 * state, so a resumed drill renders its answered questions exactly as it
 * rendered them when they were submitted.
 */
function fromAttempt(row: DrillRoomQuestion): SubmitResponse | null {
  if (!row.attempt) return null
  return {
    duplicate: false,
    result: row.attempt.result,
    correct: row.attempt.result === 'CORRECT',
    reveal: {
      correctOption: row.question.correctOption ?? null,
      correctOptions: row.question.correctOptions ?? null,
    },
    solution: row.question.solution ?? null,
    mastery: {
      conceptId: row.conceptId,
      label: row.conceptLabel,
      subject: row.question.subject,
      before: 0,
      after: 0,
      delta: row.attempt.masteryDelta,
      level: { level: 0, name: '' },
      difficultyChange: 'SAME',
      nextRevisionAt: null,
    },
    answeredCount: 0,
    totalQuestions: 0,
    drillStatus: 'IN_PROGRESS',
    completion: null,
    timeTakenSeconds: row.attempt.timeTakenSeconds,
  }
}
