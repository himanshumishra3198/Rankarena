import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import { QuestionContext } from '../components/QuestionContent'
import { RichText } from '../components/RichText'
import ReportModal from '../components/ReportModal'
import DrillProgress from '../components/drills/DrillProgress'
import { segmentState, type Segment } from '../components/drills/segments'
import SessionRail, { type SessionTotals } from '../components/drills/SessionRail'
import { getPreferredLanguage, setPreferredLanguage, LANGUAGES, type Language } from '../lib/language'
import { SUBJECT_COLOR, SUBJECT_SHORT, titleCase } from '../lib/practice'
import { hasOption, OPTIONS, toggleOption, type Answer } from '../lib/answers'
import { examLabel } from '../components/ExamBadge'
import {
  drillSoundOn,
  playCorrect,
  playDrillComplete,
  playIncorrect,
  setDrillSound,
  unlockAudio,
} from '../lib/sound'
import {
  duration,
  signed,
  type DrillRoomQuestion,
  type DrillRoomResponse,
  type SubmitResponse,
} from '../lib/drills'

/**
 * The drill room.
 *
 * A training session, not an examination. One question holds the left of the
 * screen; the right carries what is happening to the candidate while they
 * work — how the session is going, where this concept stands, and why the
 * engine chose this question. There is no palette, no countdown and no
 * submit-at-the-end, because none of those is how a skill is practised.
 *
 * Everything shown comes from the server: on load, and after each answer from
 * the server's reply. The client holds no verdict of its own and cannot — the
 * key arrives only in the response to the submission. That is what makes a
 * refresh, a second device and a dropped connection all recover to the same
 * place, and what makes the mastery score unspoofable from here.
 */

type Phase = 'loading' | 'failed' | 'ready' | 'gone'

/** Keys that pick an option, in the order the options are drawn. */
const OPTION_KEYS = ['a', 'b', 'c', 'd']

export default function DrillRoom() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  usePageMeta('Daily Training — RankArenas', 'Your personalised practice session.')

  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState<string | null>(null)
  const [drill, setDrill] = useState<DrillRoomResponse | null>(null)
  const [language, setLanguage] = useState<Language>(getPreferredLanguage)

  const [cursor, setCursor] = useState(0)
  const [picked, setPicked] = useState<Answer | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  /** The server's reply to the question currently on screen. */
  const [verdict, setVerdict] = useState<SubmitResponse | null>(null)

  const [elapsed, setElapsed] = useState(0)
  const startedAt = useRef(0)

  const [focusMode, setFocusMode] = useState(false)
  const [soundOn, setSoundOn] = useState(drillSoundOn)
  const [reporting, setReporting] = useState(false)
  const [bookmarkBusy, setBookmarkBusy] = useState(false)
  /** Replays the enter animation when the question changes. */
  const [entering, setEntering] = useState(false)

  // ── Load, or resume ──────────────────────────────────────────────────────
  //
  // `/drills/today` has no id, so it is resolved first and the address bar is
  // then replaced with the drill's own URL — a shared link should point at
  // that drill, not at whatever today happens to be.
  //
  // The phase is never reset to 'loading' on a re-read: on first mount it
  // already is, and a language change does not move the questions, so the
  // drill stays on screen while the translated copy arrives.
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

  const current: DrillRoomQuestion | undefined = drill?.questions[cursor]
  const answered = Boolean(verdict) || Boolean(current?.answered)

  // The per-question timer. Counting up, not down — a drill has no deadline,
  // and the figure exists so the engine can tell a fluent answer from a
  // laboured one. It stops the moment the answer is in.
  useEffect(() => {
    if (phase !== 'ready' || answered) return
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt.current) / 1000)), 1000)
    return () => clearInterval(t)
  }, [phase, answered, cursor])

  // ── Derived session state ───────────────────────────────────────────────

  const totals: SessionTotals = useMemo(() => {
    const qs = drill?.questions ?? []
    let correct = 0
    let incorrect = 0
    let skipped = 0
    let streak = 0
    for (const q of qs) {
      const r = q.attempt?.result
      if (!r) continue
      if (r === 'CORRECT') {
        correct++
        streak++
      } else {
        if (r === 'INCORRECT') incorrect++
        else skipped++
        streak = 0
      }
    }
    return { completed: correct + incorrect + skipped, total: qs.length, correct, incorrect, skipped, streak }
  }, [drill])

  const segments: Segment[] = useMemo(
    () =>
      (drill?.questions ?? []).map((q, i) => ({
        position: q.position,
        label: q.conceptLabel,
        state: segmentState(q.attempt?.result),
        current: i === cursor,
      })),
    [drill, cursor],
  )

  /** Session time: what has been recorded, plus the question in hand. */
  const sessionSeconds = (drill?.answeredSeconds ?? 0) + (answered ? 0 : elapsed)
  /* This question alone. Once answered it shows what the attempt actually
     took — the figure the engine recorded — rather than freezing at whatever
     the running clock happened to say. */
  const questionSeconds = answered ? (current?.attempt?.timeTakenSeconds ?? elapsed) : elapsed

  function changeLanguage(nextLanguage: Language) {
    setPreferredLanguage(nextLanguage)
    setLanguage(nextLanguage)
  }

  /** Folds the server's reply into the question it answered. */
  function recordLocally(questionId: string, res: SubmitResponse, given: Answer | null) {
    setDrill(d =>
      d
        ? {
            ...d,
            answeredCount: res.answeredCount,
            status: res.drillStatus,
            answeredSeconds: d.answeredSeconds + res.timeTakenSeconds,
            questions: d.questions.map(q =>
              q.questionId === questionId
                ? {
                    ...q,
                    answered: true,
                    tip: res.tip,
                    outcomeNote: res.outcomeNote,
                    concept: {
                      ...q.concept,
                      masteryScore: res.mastery.after,
                      level: res.mastery.level,
                      state: res.conceptState.state,
                      stateLabel: res.conceptState.label,
                      totalAttempts: q.concept.totalAttempts + 1,
                      correctAttempts: q.concept.correctAttempts + (res.result === 'CORRECT' ? 1 : 0),
                      incorrectAttempts: q.concept.incorrectAttempts + (res.result === 'INCORRECT' ? 1 : 0),
                    },
                    question: {
                      ...q.question,
                      // The key and the explanation, now that they are ours.
                      correctOption: res.reveal.correctOption,
                      correctOptions: res.reveal.correctOptions,
                      solution: res.solution,
                    },
                    attempt: {
                      answer: given,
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

  const submit = useCallback(
    async (kind: 'answer' | 'skip') => {
      if (!drill || !current || submitting || answered) return
      if (kind === 'answer' && !picked) return
      setSubmitting(true)
      setError(null)
      const timeTakenSeconds = Math.max(0, Math.floor((Date.now() - startedAt.current) / 1000))
      try {
        const res = await api.post(
          `/drills/${drill.id}/questions/${current.questionId}/${kind}`,
          kind === 'answer' ? { answer: picked, timeTakenSeconds } : { timeTakenSeconds },
        )
        const body = res.data as SubmitResponse
        setVerdict(body)
        recordLocally(current.questionId, body, kind === 'answer' ? (picked ?? null) : null)
        if (body.result === 'CORRECT') playCorrect()
        else if (body.result === 'INCORRECT') playIncorrect()
        if (body.drillStatus === 'COMPLETED') playDrillComplete()
      } catch (e) {
        const res = (e as { response?: { data?: { error?: string; code?: string } } }).response
        if (res?.data?.code === 'EXPIRED') {
          setError("This drill's day has passed, so it can no longer be answered.")
          setPhase('gone')
          return
        }
        // Anything else leaves the question unanswered and re-submittable.
        // Nothing was recorded, so retrying is safe — and if the request did
        // land, the duplicate comes back as the answer of record rather than
        // overwriting it.
        setError(res?.data?.error ?? 'That answer did not reach the server. Try again.')
      } finally {
        setSubmitting(false)
      }
    },
    [drill, current, submitting, answered, picked],
  )

  const goNext = useCallback(() => {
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
    setEntering(true)
  }, [drill, cursor, navigate])

  const toggleBookmark = useCallback(async () => {
    if (!current || bookmarkBusy) return
    setBookmarkBusy(true)
    try {
      const res = await api.post(`/bookmarks/${current.questionId}`)
      const on = Boolean(res.data?.bookmarked)
      setDrill(d =>
        d
          ? {
              ...d,
              questions: d.questions.map(q =>
                q.questionId === current.questionId ? { ...q, bookmarked: on } : q,
              ),
            }
          : d,
      )
    } catch {
      setError("Couldn't save that bookmark.")
    } finally {
      setBookmarkBusy(false)
    }
  }, [current, bookmarkBusy])

  // Replays the enter transition, then clears the class so it can fire again.
  useEffect(() => {
    if (!entering) return
    const t = setTimeout(() => setEntering(false), 280)
    return () => clearTimeout(t)
  }, [entering])

  // ── Keyboard ─────────────────────────────────────────────────────────────
  //
  // What somebody working at speed actually wants: pick with A–D or 1–4,
  // commit with Enter, skip with S. Suppressed while a field has focus or a
  // modifier is held, so they never fight the browser or a form.
  useEffect(() => {
    if (phase !== 'ready') return

    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      if (reporting) return

      const key = e.key.toLowerCase()

      if (key === 'enter') {
        e.preventDefault()
        if (answered) goNext()
        else if (picked) void submit('answer')
        return
      }
      if (key === 'f') {
        e.preventDefault()
        setFocusMode(f => !f)
        return
      }
      if (key === 'm') {
        e.preventDefault()
        const nextOn = !drillSoundOn()
        setDrillSound(nextOn)
        setSoundOn(nextOn)
        if (nextOn) unlockAudio()
        return
      }
      // Bookmark is K, not B. A-D pick options and must always win: a
      // candidate reaching for option B and bookmarking the question instead
      // is a shortcut that actively gets in the way.
      if (key === 'k') {
        e.preventDefault()
        void toggleBookmark()
        return
      }
      if (answered) return

      if (key === 's') {
        e.preventDefault()
        void submit('skip')
        return
      }
      const byLetter = OPTION_KEYS.indexOf(key)
      const byDigit = '1234'.indexOf(key)
      const index = byLetter >= 0 ? byLetter : byDigit
      if (index >= 0) {
        e.preventDefault()
        const opt = OPTIONS[index]
        const multi = current?.question.questionType === 'MSQ'
        setPicked(prev => (multi ? toggleOption(prev, opt) : opt))
      }
    }

    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, answered, picked, reporting, current, submit, goNext, toggleBookmark])

  // Escape leaves focus mode, which is the only way out without a mouse.
  useEffect(() => {
    if (!focusMode) return
    function onEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setFocusMode(false)
    }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [focusMode])

  // ── Shells ───────────────────────────────────────────────────────────────

  if (phase === 'loading') {
    return (
      <div className="lp db-page dq-room">
        <main className="lp-shell dq-page">
          {/* The same compact header the loaded page has, so nothing jumps
              when the questions arrive. */}
          <header className="dq-head">
            <div className="dq-head-main">
              <Link to="/drills" className="dq-back"><span aria-hidden="true">‹</span> Daily Training</Link>
            </div>
          </header>
          <div className="db-skel" style={{ height: 64, marginBottom: 18 }} />
          <div className="dq-layout">
            <div className="db-skel" style={{ height: 460 }} />
            <div className="db-skel" style={{ height: 460 }} />
          </div>
        </main>
      </div>
    )
  }

  if (phase === 'gone' || phase === 'failed' || !drill || !current) {
    return (
      <div className="lp db-page dq-room">
        <main className="lp-shell dq-page">
          <header className="dq-head">
            <div className="dq-head-main">
              <Link to="/drills" className="dq-back"><span aria-hidden="true">‹</span> Daily Training</Link>
            </div>
          </header>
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
  const shownVerdict = verdict ?? (current.attempt ? rebuild(current) : null)
  const multi = q.questionType === 'MSQ'
  const given = (current.attempt?.answer ?? picked) as Answer | undefined
  const finished = totals.completed >= totals.total

  return (
    <div className={`lp db-page dq-room ${focusMode ? 'is-focused' : ''}`}>
      {/* No global navigation. The reference replaces it with the compact
          training header below, and the point of this page is that the
          learner can read, answer, understand and advance without
          navigating away — the back link and "Save and exit" are the two
          ways out, and both lead to the drill overview. */}

      <main className="lp-shell dq-page">
        {/* ── Header ─────────────────────────────────────────────────── */}
        {/* One compact line. The old header spent a breadcrumb, a 38px
            title and a tagline on a page the reader is already inside, and
            pushed the question itself below the fold on a laptop. */}
        <header className="dq-head">
          <div className="dq-head-main">
            <Link to="/drills" className="dq-back">
              <span aria-hidden="true">‹</span> Daily Training
            </Link>
            <span className="dq-exam">{examLabel(drill.exam)}</span>
            {drill.streak > 0 && (
              <>
                <span className="dq-dot" aria-hidden="true">·</span>
                <span className="dq-streak" title={`Longest streak: ${drill.longestStreak} days`}>
                  {drill.streak}-day streak
                </span>
              </>
            )}
          </div>

          <div className="dq-head-side">
            <div className="dq-tools">
              <button
                type="button"
                className={`dq-tool ${soundOn ? 'is-on' : ''}`}
                aria-pressed={soundOn}
                title={soundOn ? 'Mute feedback sounds (M)' : 'Unmute feedback sounds (M)'}
                onClick={() => {
                  const nextOn = !soundOn
                  setSoundOn(nextOn)
                  setDrillSound(nextOn)
                  if (nextOn) unlockAudio()
                }}
              >
                <SoundIcon on={soundOn} />
                <span className="dq-sr">{soundOn ? 'Sound on' : 'Sound off'}</span>
              </button>
              <button
                type="button"
                className={`dq-tool ${focusMode ? 'is-on' : ''}`}
                aria-pressed={focusMode}
                title={focusMode ? 'Leave focus mode (F or Esc)' : 'Focus mode (F)'}
                onClick={() => setFocusMode(f => !f)}
              >
                <FocusIcon on={focusMode} />
                <span className="dq-sr">Focus mode</span>
              </button>
            </div>
          </div>
        </header>

        {/* ── Progress ───────────────────────────────────────────────── */}
        <div className="dq-progress">
          <div className="dq-progress-top">
            <span className="dq-progress-count">
              Question <b>{cursor + 1}</b> of {totals.total}
            </span>
            <span className="dq-progress-meta">
              {/* Named, and the question's own. The old figure was the
                  session total plus the live question, labelled only
                  "elapsed" — on question 1 that reads as a question timer
                  and by question 9 it is something else. The session total
                  is in the rail now, labelled as such, and the
                  "n/15 completed" that sat here is the strip below. */}
              <span className="dq-time-label">{answered ? 'Time taken' : 'Question time'}</span>{' '}
              <span className="lp-num">{duration(questionSeconds)}</span>
              <span className="dq-dot" aria-hidden="true">·</span>
              <span className="dq-lang" role="group" aria-label="Question language">
                {LANGUAGES.map(l => (
                  <button
                    key={l.code}
                    type="button"
                    className={`dq-lang-btn ${language === l.code ? 'is-on' : ''}`}
                    aria-pressed={language === l.code}
                    onClick={() => language !== l.code && changeLanguage(l.code)}
                  >
                    {l.native}
                  </button>
                ))}
              </span>
            </span>
          </div>
          <DrillProgress
            segments={segments}
            onJump={pos => {
              const i = drill.questions.findIndex(x => x.position === pos)
              if (i < 0) return
              setCursor(i)
              setVerdict(null)
              setPicked(undefined)
              setEntering(true)
            }}
          />
        </div>

        {/* ── Two columns ────────────────────────────────────────────── */}
        <div className="dq-layout">
          <section className={`dq-card ${entering ? 'is-entering' : ''}`}>
            <header className="dq-card-head">
              <span className="dq-subject" style={{ color: SUBJECT_COLOR[q.subject] }}>
                {SUBJECT_SHORT[q.subject] ?? q.subject}
              </span>
              <span className="dq-concept">{current.conceptLabel}</span>
              <span className={`mk-diff mk-diff-${current.difficulty.toLowerCase()}`}>
                {titleCase(current.difficulty)}
              </span>
            </header>

            <div className="dq-body">
              <QuestionContext q={{ ...q, language }} />
              {q.imageUrl && (
                <div className="qd-image">
                  <img src={q.imageUrl} alt="Question diagram" />
                </div>
              )}
              {q.text && <RichText as="div" className="dq-stem" html={q.text} />}

              {multi && !answered && (
                <p className="xa-multi-hint">
                  <strong>More than one option is correct.</strong> Tick every one that applies.
                </p>
              )}

              <div className="dq-opts" role="group" aria-label="Answer options">
                {OPTIONS.map((opt, i) => {
                  const isPicked = hasOption(given, opt)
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
                      className={`dq-opt ${cls}`}
                      disabled={answered || submitting}
                      aria-pressed={isPicked}
                      onClick={() => setPicked(prev => (multi ? toggleOption(prev, opt) : opt))}
                    >
                      <span className="dq-opt-key" aria-hidden="true">{opt}</span>
                      <span className="dq-opt-text">
                        <RichText html={optionText(q, opt)} />
                      </span>
                      {!answered && isPicked && <span className="dq-opt-tag">Selected</span>}
                      {answered && isKey && <span className="dq-opt-tag is-correct">✓ Correct answer</span>}
                      {answered && isPicked && !isKey && <span className="dq-opt-tag is-wrong">Your answer</span>}
                      {!answered && (
                        <span className="dq-sr">{` Press ${OPTION_KEYS[i].toUpperCase()} to choose`}</span>
                      )}
                    </button>
                  )
                })}
              </div>

              {/* ── Feedback ─────────────────────────────────────────── */}
              {answered && shownVerdict && (
                <div className={`dq-feedback is-${shownVerdict.result.toLowerCase()}`} role="status">
                  <div className="dq-feedback-top">
                    <span className="dq-feedback-verdict">
                      {shownVerdict.result === 'CORRECT'
                        ? '✓ Correct. Well done.'
                        : shownVerdict.result === 'SKIPPED'
                          ? '— Skipped. Here is how it works.'
                          : "✗ Not quite — let's learn."}
                    </span>
                    {/* The figure the engine actually calculated, or nothing.
                        A nominal "+0 mastery" would be worse than silence. */}
                    {shownVerdict.mastery.delta !== 0 && (
                      <span
                        className={
                          shownVerdict.mastery.delta > 0
                            ? 'dq-feedback-delta is-up'
                            : 'dq-feedback-delta is-down'
                        }
                      >
                        {signed(shownVerdict.mastery.delta)} mastery
                      </span>
                    )}
                  </div>

                  {q.solution ? (
                    <div className="dq-solution">
                      <span className="dq-solution-label">Solution</span>
                      <RichText as="div" className="dq-solution-text" html={q.solution} />
                    </div>
                  ) : (
                    <p className="dq-no-solution">
                      No written solution has been added for this question yet — the correct option is marked
                      above.
                    </p>
                  )}

                  {/* Authored tip first, then what the engine did. Both are
                      optional, and an absent one renders nothing at all. */}
                  {current.tip && (
                    <p className="dq-tip">
                      <span className="dq-tip-label">Quick rule</span> {current.tip}
                    </p>
                  )}
                  {current.outcomeNote && <p className="dq-note">{current.outcomeNote}</p>}
                </div>
              )}

              {error && <p className="dq-error">{error}</p>}
            </div>

            {/* ── Actions ────────────────────────────────────────────── */}
            <footer className="dq-actions">
              {!answered ? (
                <>
                  <button
                    type="button"
                    className="dq-skip"
                    disabled={submitting}
                    onClick={() => submit('skip')}
                  >
                    Skip question
                  </button>
                  <button
                    className="lp-btn lp-btn-primary dq-primary"
                    disabled={!picked || submitting}
                    onClick={() => submit('answer')}
                  >
                    {submitting ? 'Checking…' : 'Check answer'} <span aria-hidden="true">→</span>
                  </button>
                </>
              ) : (
                <>
                  <div className="dq-minor">
                    <button
                      type="button"
                      className={`dq-minor-btn ${current.bookmarked ? 'is-on' : ''}`}
                      disabled={bookmarkBusy}
                      aria-pressed={current.bookmarked}
                      onClick={toggleBookmark}
                    >
                      {current.bookmarked ? '★ Bookmarked' : '☆ Bookmark'}
                      <span className="dq-sr"> (K)</span>
                    </button>
                    <span className="dq-dot" aria-hidden="true">·</span>
                    <button type="button" className="dq-minor-btn" onClick={() => setReporting(true)}>
                      Report issue
                    </button>
                  </div>
                  <button className="lp-btn lp-btn-primary dq-primary" onClick={goNext}>
                    {finished ? 'See your summary' : 'Next question'} <span aria-hidden="true">→</span>
                  </button>
                </>
              )}
            </footer>

            <div className="dq-foot">
              <span>Practice only · Rating unaffected</span>
              <span className="dq-kbd-hint">
                {answered ? 'Enter to continue · K to bookmark' : 'A–D to choose · Enter to submit · S to skip'}
              </span>
            </div>
          </section>

          <SessionRail
            totals={totals}
            concept={current.concept}
            focus={current.focus}
            elapsed={duration(sessionSeconds)}
            lastDelta={verdict ? verdict.mastery.delta : (current.attempt?.masteryDelta ?? null)}
          />
        </div>

        {focusMode ? (
          <p className="dq-focus-exit">
            Focus mode — press <kbd>Esc</kbd> to bring the rest of the page back
          </p>
        ) : (
          <div className="dq-leave">
            <Link to="/drills" className="lp-link-arrow">
              Save and exit <span aria-hidden="true">→</span>
            </Link>
            <span className="dq-muted">Your answers are saved as you go.</span>
          </div>
        )}
      </main>

      {reporting && (
        <ReportModal
          questionId={current.questionId}
          source={`drill:${drill.id}`}
          questionLabel={`Question ${current.position}`}
          onClose={() => setReporting(false)}
        />
      )}
    </div>
  )
}

/**
 * The two tool icons, drawn rather than typed.
 *
 * Emoji were the obvious thing and the wrong one: 🔇 and ⛶ render as a
 * coloured glyph and a hairline box respectively, at sizes and weights the
 * surrounding chrome does not control, and they look like a mistake next to
 * everything else on the page. These inherit `currentColor`, so they pick up
 * the button's own hover and pressed states.
 */
function SoundIcon({ on }: { on: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M7.2 2.6 4.3 5H2.3a.8.8 0 0 0-.8.8v4.4c0 .44.36.8.8.8h2l2.9 2.4a.5.5 0 0 0 .8-.38V3a.5.5 0 0 0-.8-.4Z"
        fill="currentColor"
      />
      {on ? (
        <>
          <path d="M10.6 5.6a3.4 3.4 0 0 1 0 4.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <path d="M12.6 3.6a6.2 6.2 0 0 1 0 8.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </>
      ) : (
        <path d="M10.6 6.2 14 9.6M14 6.2l-3.4 3.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      )}
    </svg>
  )
}

function FocusIcon({ on }: { on: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {on ? (
        // Arrows pointing in: leaving focus mode.
        <path
          d="M6.5 2v3a1.5 1.5 0 0 1-1.5 1.5H2M9.5 2v3A1.5 1.5 0 0 0 11 6.5h3M6.5 14v-3A1.5 1.5 0 0 0 5 9.5H2M9.5 14v-3a1.5 1.5 0 0 1 1.5-1.5h3"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        // Arrows pointing out: entering it.
        <path
          d="M2 5.5v-2a1.5 1.5 0 0 1 1.5-1.5h2M14 5.5v-2A1.5 1.5 0 0 0 12.5 2h-2M2 10.5v2A1.5 1.5 0 0 0 3.5 14h2M14 10.5v2a1.5 1.5 0 0 1-1.5 1.5h-2"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  )
}

function optionText(q: DrillRoomQuestion['question'], opt: string): string {
  return ({ A: q.optionA, B: q.optionB, C: q.optionC, D: q.optionD } as Record<string, string>)[opt] ?? ''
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
  return opt === (verdict?.reveal.correctOption ?? q.correctOption)
}

/**
 * The verdict for a question answered before this page was opened.
 *
 * Rebuilt from the stored attempt rather than kept in a second piece of
 * state, so a resumed drill renders its answered questions exactly as it
 * rendered them when they were submitted.
 */
function rebuild(row: DrillRoomQuestion): SubmitResponse | null {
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
    tip: row.tip,
    outcomeNote: row.outcomeNote,
    conceptState: { state: row.concept.state, label: row.concept.stateLabel },
    mastery: {
      conceptId: row.conceptId,
      label: row.conceptLabel,
      subject: row.question.subject,
      before: row.concept.masteryScore - row.attempt.masteryDelta,
      after: row.concept.masteryScore,
      delta: row.attempt.masteryDelta,
      level: row.concept.level,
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
