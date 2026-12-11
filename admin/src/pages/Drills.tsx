import { useCallback, useEffect, useState } from 'react'
import api from '../lib/api'
import Navbar from '../components/Navbar'
import { useExams } from '../lib/exams'
import type { Exam, Section } from '../lib/types'

/**
 * The daily drill engine's controls.
 *
 * Three things an admin needs and cannot get anywhere else:
 *
 *   Settings    every number the selection engine weighs, as a form. None of
 *               them is knowable in advance, so none of them is a constant in
 *               the code.
 *   Coverage    which concepts have too few questions to drill. A topic with
 *               two eligible questions serves the same two for weeks, and
 *               this is where that is noticed before candidates notice it.
 *   Engagement  whether the feature is being used at all.
 *
 * Questions themselves are managed on the Questions page, where they already
 * are. There is deliberately no separate drill question bank — a drill draws
 * from the same questions as the papers, and the only drill-specific thing
 * about a question is one switch on its form.
 */

type Tab = 'settings' | 'coverage' | 'solutions' | 'tips' | 'metrics'

interface Distribution {
  WEAKNESS: number
  REVISION: number
  EXPLORATION: number
  PROGRESSION: number
}

interface Weights {
  weakness: number
  revision: number
  recentFailure: number
  learningProgress: number
  exploration: number
  recentExposure: number
}

interface MasteryParams {
  gain: Record<'EASY' | 'MEDIUM' | 'HARD', number>
  loss: Record<'EASY' | 'MEDIUM' | 'HARD', number>
  skipPenalty: number
  maxDeltaPerAttempt: number
  ceilingBase: number
  ceilingPerAttempt: number
  slowFactor: number
  fastFactor: number
  baselineSeconds: number
  promoteAfter: number
  demoteAfter: number
}

interface DrillConfig {
  enabled: boolean
  questionCount: number
  distribution: Distribution
  weights: Weights
  revisionIntervals: number[]
  cooldownDays: number
  wrongCooldownDays: number
  conceptGranularity: 'TOPIC' | 'SUBTOPIC'
  subjects: Section[]
  weakThreshold: number
  strongThreshold: number
  rampDrills: number
  diagnosticConcepts: number
  exposureWindow: number
  secondsPerQuestion: number
  mastery: MasteryParams
}

interface ConfigResponse {
  exams: {
    exam: Exam
    label: string
    sections: { key: Section; label: string; short: string }[]
    config: DrillConfig
    customisedAt: string | null
  }[]
  defaults: DrillConfig
}

/**
 * Where each question's difficulty came from, and what the attempts say.
 *
 * Sits beside coverage because it answers the same question from the other
 * side: coverage asks whether a concept has enough questions, this asks
 * whether they are spread across difficulties at all. A concept with nine
 * questions all marked medium still cannot be drilled up or down.
 */
interface DifficultyReport {
  exam: Exam
  rules: { minAnswered: number; easyAbove: number; hardBelow: number; hysteresis: number }
  sources: { IMPORTED: number; HEURISTIC: number; CALIBRATED: number; ADMIN: number }
  bands: { EASY: number; MEDIUM: number; HARD: number }
  evidence: { measured: number; pending: number }
  disagreements: {
    questionId: string
    subject: string
    topic: string | null
    preview: string
    stored: 'EASY' | 'MEDIUM' | 'HARD'
    suggested: 'EASY' | 'MEDIUM' | 'HARD'
    correctRate: number | null
    answered: number
    skipped: number
  }[]
}

/**
 * How much of the bank explains itself, and who wrote the explanations.
 *
 * A drill shows the solution once the candidate has answered, so a question
 * without one just says "wrong" and moves on. The GENERATED ones were solved
 * without the answer key in view and kept only where the answer matched —
 * a real check, but not the same as a person having read it.
 */
interface SolutionReport {
  exam: Exam
  total: number
  missing: number
  sources: { IMPORTED: number; ADMIN: number; GENERATED: number }
  review: {
    questionId: string
    subject: string
    topic: string | null
    preview: string
    answer: string | null
    solution: string | null
  }[]
}

interface Coverage {
  exam: Exam
  conceptGranularity: string
  eligible: number
  totalInBank: number
  excludedCounts: { unreleased: number; adminDisabled: number; nonMcq: number }
  bySubject: { subject: Section; enabled: boolean; concepts: number; questions: number; critical: number }[]
  concepts: {
    conceptId: string
    label: string
    subject: Section
    topic: string | null
    total: number
    difficulties: Record<'EASY' | 'MEDIUM' | 'HARD', number>
    bandsCovered: number
    health: 'GOOD' | 'THIN' | 'CRITICAL'
  }[]
}

interface TipRow {
  id: string
  conceptId: string
  language: 'EN' | 'HI'
  tip: string
  updatedAt: string
}

interface TipsResponse {
  exam: Exam
  languages: ('EN' | 'HI')[]
  tips: TipRow[]
  concepts: { conceptId: string; label: string; subject: Section; questions: number }[]
}

interface Metrics {
  windowDays: number
  since: string
  generated: number
  completed: number
  started: number
  untouched: number
  expired: number
  completionRate: number | null
  activeLearners: number
  enrolledLearners: number
  averageStreak: number
  longestStreak: number
  lifetimeDrillsCompleted: number
  lifetimeQuestions: number
  lifetimeAccuracy: number | null
  conceptRows: number
  averageMastery: number
  perDay: { date: string; generated: number; completed: number }[]
}

const HEALTH_LABEL: Record<string, string> = {
  GOOD: 'Healthy',
  THIN: 'Thin',
  CRITICAL: 'Too few',
}
const HEALTH_COLOR: Record<string, string> = {
  GOOD: '#16a34a',
  THIN: '#d97706',
  CRITICAL: '#dc2626',
}

export default function Drills() {
  const { catalogue } = useExams()
  const [tab, setTab] = useState<Tab>('settings')
  const [exam, setExam] = useState<Exam>('SSC_CGL')

  const [config, setConfig] = useState<ConfigResponse | null>(null)
  const [draft, setDraft] = useState<DrillConfig | null>(null)
  const [coverage, setCoverage] = useState<Coverage | null>(null)
  const [difficulty, setDifficulty] = useState<DifficultyReport | null>(null)
  const [solutions, setSolutions] = useState<SolutionReport | null>(null)
  const [calibrating, setCalibrating] = useState(false)
  const [metrics, setMetrics] = useState<Metrics | null>(null)
  const [tips, setTips] = useState<TipsResponse | null>(null)
  /** Concept id + language -> the text in the box, before it is saved. */
  const [tipDrafts, setTipDrafts] = useState<Record<string, string>>({})
  const [tipLanguage, setTipLanguage] = useState<'EN' | 'HI'>('EN')
  const [savingTip, setSavingTip] = useState<string | null>(null)

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  /**
   * Fetches, and nothing else.
   *
   * Kept free of state writes so both the effect below and the save handler
   * can call it and each decide for itself what to do with the result — the
   * effect has a cancellation flag to respect, the handler does not.
   */
  const fetchConfig = useCallback(() => api.get<ConfigResponse>('/admin/drills/config').then(r => r.data), [])

  const applyConfig = useCallback(
    (data: ConfigResponse, which: Exam) => {
      setConfig(data)
      const mine = data.exams.find(e => e.exam === which)
      setDraft(mine ? structuredClone(mine.config) : null)
    },
    [],
  )

  // `loading` starts true, and switching examination raises it from the
  // handler rather than from here — a synchronous state write inside an
  // effect costs a cascading render for no gain.
  useEffect(() => {
    let cancelled = false

    void (async () => {
      try {
        const [cfg, cov, met, tp, dif, sol] = await Promise.all([
          fetchConfig(),
          api.get<Coverage>('/admin/drills/coverage', { params: { exam } }).then(r => r.data),
          api.get<Metrics>('/admin/drills/metrics', { params: { exam, days: 30 } }).then(r => r.data),
          api.get<TipsResponse>('/admin/drills/tips', { params: { exam } }).then(r => r.data),
          api.get<DifficultyReport>('/admin/drills/difficulty', { params: { exam } }).then(r => r.data),
          api.get<SolutionReport>('/admin/drills/solutions', { params: { exam } }).then(r => r.data),
        ])
        if (cancelled) return
        applyConfig(cfg, exam)
        setCoverage(cov)
        setMetrics(met)
        setTips(tp)
        setDifficulty(dif)
        setSolutions(sol)
        setTipDrafts({})
      } catch {
        if (!cancelled) setError('Could not load the drill settings.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [exam, fetchConfig, applyConfig])

  const current = config?.exams.find(e => e.exam === exam) ?? null

  function patch<K extends keyof DrillConfig>(key: K, value: DrillConfig[K]) {
    setDraft(d => (d ? { ...d, [key]: value } : d))
    setMessage('')
  }

  /**
   * Runs the sweep now rather than waiting for the next scheduled one.
   *
   * `seed` also gives every still-unjudged question a provisional difficulty
   * from its wording. Offered as a separate button because the two are
   * different kinds of claim, and an admin should be able to take the
   * measured half without the estimated half.
   */
  async function recalibrate(seed: boolean) {
    setCalibrating(true)
    setMessage('')
    setError('')
    try {
      const { data } = await api.post<{
        seeded: { changed: number } | null
        calibration: {
          measured: number
          changed: number
          confirmed: number
          adminOverrides: number
        }
      }>('/admin/drills/difficulty/recalibrate', { seed })

      const c = data.calibration
      // Only what actually happened. An override is reported as an aside
      // rather than as an outcome — it is the pass declining to act.
      const did: string[] = []
      if (c.changed > 0) did.push(`${c.changed} moved on real attempts`)
      if (c.confirmed > 0) did.push(`${c.confirmed} confirmed by them`)
      if (data.seeded && data.seeded.changed > 0) {
        did.push(`${data.seeded.changed} given a provisional estimate`)
      }
      const aside =
        c.adminOverrides > 0
          ? ` ${c.adminOverrides} question(s) measured differently from how you set them, and were left as they are.`
          : ''
      setMessage(
        did.length
          ? `Done: ${did.join(', ')}.${aside}`
          : `Nothing moved — nothing has been sat enough times since the last pass.${aside}`,
      )
      setDifficulty(
        (await api.get<DifficultyReport>('/admin/drills/difficulty', { params: { exam } })).data,
      )
    } catch {
      setError('The recalibration did not finish. Nothing was changed.')
    } finally {
      setCalibrating(false)
    }
  }

  async function save() {
    if (!draft) return
    setSaving(true)
    setMessage('')
    setError('')
    try {
      // The whole draft is sent. The endpoint only writes the keys that are
      // present, and every key the form can touch is present here.
      await api.put(`/admin/drills/config/${exam}`, draft)
      setMessage('Saved. The next drill generated for each candidate uses these settings.')
      applyConfig(await fetchConfig(), exam)
    } catch (e) {
      const payload = (e as { response?: { data?: { error?: unknown } } }).response?.data?.error
      setError(typeof payload === 'string' ? payload : 'Those settings were refused. Check the figures.')
    } finally {
      setSaving(false)
    }
  }

  async function reset() {
    setSaving(true)
    setMessage('')
    setError('')
    try {
      await api.post(`/admin/drills/config/${exam}/reset`)
      applyConfig(await fetchConfig(), exam)
      setMessage('Back to the defaults.')
    } catch {
      setError('Could not reset the settings.')
    } finally {
      setSaving(false)
    }
  }

  /** The current text for one concept+language: the draft if edited, else stored. */
  function tipValue(conceptId: string): string {
    const key = `${conceptId}|${tipLanguage}`
    if (key in tipDrafts) return tipDrafts[key]
    return tips?.tips.find(t => t.conceptId === conceptId && t.language === tipLanguage)?.tip ?? ''
  }

  async function saveTip(conceptId: string) {
    const key = `${conceptId}|${tipLanguage}`
    setSavingTip(key)
    setError('')
    try {
      await api.put(`/admin/drills/tips/${exam}`, {
        conceptId,
        language: tipLanguage,
        tip: tipValue(conceptId),
      })
      const fresh = await api.get<TipsResponse>('/admin/drills/tips', { params: { exam } })
      setTips(fresh.data)
      setTipDrafts(d => {
        const { [key]: _gone, ...rest } = d
        void _gone
        return rest
      })
      setMessage('Saved.')
    } catch {
      setError('Could not save that tip.')
    } finally {
      setSavingTip(null)
    }
  }

  const sections = current?.sections ?? []
  const slotTotal = draft
    ? draft.distribution.WEAKNESS + draft.distribution.REVISION + draft.distribution.EXPLORATION + draft.distribution.PROGRESSION
    : 0

  return (
    <>
      <Navbar />
      <div className="page page-wide">
        <div className="page-header">
          <div>
            <h1 style={{ margin: 0 }}>Daily Drills</h1>
            <p style={{ color: 'var(--text-muted)', fontSize: 14, margin: '6px 0 0' }}>
              The adaptive practice engine. Drills draw from the same question bank as papers — a question
              becomes drillable once a contest it is on has ended or a mock test holding it is published.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, marginBottom: 18, flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            className="input"
            style={{ width: 180 }}
            value={exam}
            onChange={e => {
              setLoading(true)
              setError('')
              setMessage('')
              setExam(e.target.value as Exam)
            }}
          >
            {(catalogue?.exams ?? [{ key: 'SSC_CGL', label: 'SSC CGL' }, { key: 'CAT', label: 'CAT' }]).map(e => (
              <option key={e.key} value={e.key}>
                {e.label}
              </option>
            ))}
          </select>
          {([
            ['settings', 'Settings'],
            ['coverage', 'Coverage'],
            ['solutions', 'Solutions'],
            ['tips', 'Concept tips'],
            ['metrics', 'Engagement'],
          ] as [Tab, string][]).map(([key, label]) => (
            <button
              key={key}
              className={`btn btn-sm ${tab === key ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
          {current && (
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)', marginLeft: 'auto' }}>
              {current.customisedAt
                ? `Customised ${new Date(current.customisedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`
                : 'Using the defaults'}
            </span>
          )}
        </div>

        {error && (
          <div className="card" style={{ borderColor: 'var(--danger)', color: 'var(--danger)', marginBottom: 14 }}>
            {error}
          </div>
        )}
        {message && (
          <div className="card" style={{ borderColor: 'var(--success)', color: 'var(--success)', marginBottom: 14 }}>
            {message}
          </div>
        )}

        {loading ? (
          <p style={{ color: 'var(--text-muted)' }}>Loading…</p>
        ) : tab === 'settings' ? (
          !draft ? (
            <p className="empty">No settings for this examination.</p>
          ) : (
            <>
              <div className="card">
                <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>The session</h2>
                <p className="drill-help">
                  How long a drill is, and how its questions are divided between reinforcing weaknesses,
                  revising what is known, exploring new topics and pushing harder where the candidate is strong.
                </p>

                <label className="drill-switch">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={e => patch('enabled', e.target.checked)}
                  />
                  <span>
                    <b>Daily drills are on for {current?.label}</b>
                    <i>Turned off, the dashboard card says so instead of offering a drill.</i>
                  </span>
                </label>

                <div className="form-row" style={{ marginTop: 14 }}>
                  <Field
                    label="Questions per drill"
                    hint="5 to 50."
                    value={draft.questionCount}
                    onChange={v => patch('questionCount', v)}
                  />
                  <Field
                    label="Seconds per question (estimate)"
                    hint="Only used for the “~12 min” on the dashboard card."
                    value={draft.secondsPerQuestion}
                    onChange={v => patch('secondsPerQuestion', v)}
                  />
                </div>

                <h3 className="drill-sub">Slots per category</h3>
                <p className="drill-help">
                  Written as counts because that is how they read on the card. They are rescaled
                  proportionally if they do not add up to the question count — currently they total{' '}
                  <b>{slotTotal}</b> against {draft.questionCount} questions
                  {slotTotal !== draft.questionCount && ', so they will be scaled'}.
                </p>
                <div className="section-limits-grid">
                  {(Object.keys(draft.distribution) as (keyof Distribution)[]).map(key => (
                    <div className="section-limit-item" key={key}>
                      <span className="section-limit-label">{SLOT_LABEL[key]}</span>
                      <input
                        className="input"
                        type="number"
                        min={0}
                        max={50}
                        value={draft.distribution[key]}
                        onChange={e =>
                          patch('distribution', { ...draft.distribution, [key]: Number(e.target.value) })
                        }
                      />
                      <span className="section-limit-unit">{SLOT_HINT[key]}</span>
                    </div>
                  ))}
                </div>

                <h3 className="drill-sub">Sections drills may use</h3>
                <p className="drill-help">
                  Untick a section to keep it out of drills entirely. All of them is the normal setting.
                </p>
                <div className="mk-chips drill-chips">
                  {sections.map(s => {
                    const on = draft.subjects.includes(s.key)
                    return (
                      <button
                        key={s.key}
                        type="button"
                        className={`btn btn-sm ${on ? 'btn-primary' : 'btn-ghost'}`}
                        onClick={() =>
                          patch(
                            'subjects',
                            on ? draft.subjects.filter(x => x !== s.key) : [...draft.subjects, s.key],
                          )
                        }
                      >
                        {s.short}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="card">
                <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Selection weights</h2>
                <p className="drill-help">
                  Each concept gets a priority, and the weights decide what that priority is made of. Every
                  term is normalised to 0–1 first, which is the only reason these numbers are comparable to one
                  another. Raise <i>exploration</i> to spread drills wider; raise <i>recent exposure</i> to stop
                  the same topic appearing every morning.
                </p>
                <div className="section-config-grid">
                  {(Object.keys(draft.weights) as (keyof Weights)[]).map(key => (
                    <div className="section-limit-item" key={key}>
                      <span className="section-limit-label">{WEIGHT_LABEL[key]}</span>
                      <input
                        className="input"
                        type="number"
                        step={0.1}
                        min={0}
                        max={5}
                        value={draft.weights[key]}
                        onChange={e => patch('weights', { ...draft.weights, [key]: Number(e.target.value) })}
                      />
                      <span className="section-limit-unit">
                        default {config?.defaults.weights[key]}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="card">
                <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Revision and repetition</h2>
                <p className="drill-help">
                  How long before a concept comes back, and how long before the same question may be asked
                  again.
                </p>
                <div className="form-group">
                  <label>Revision intervals (days)</label>
                  <input
                    className="input"
                    value={draft.revisionIntervals.join(', ')}
                    onChange={e =>
                      patch(
                        'revisionIntervals',
                        e.target.value
                          .split(',')
                          .map(x => Number(x.trim()))
                          .filter(x => Number.isFinite(x) && x > 0),
                      )
                    }
                  />
                  <span className="section-limit-unit">
                    One per successful reinforcement; the last repeats for ever after. Default 1, 3, 7, 14, 30.
                  </span>
                </div>
                <div className="form-row">
                  <Field
                    label="Question cooldown after a correct answer (days)"
                    hint="Nothing left to learn from it soon."
                    value={draft.cooldownDays}
                    onChange={v => patch('cooldownDays', v)}
                  />
                  <Field
                    label="Cooldown after a wrong answer or a skip (days)"
                    hint="Much shorter on purpose — revisiting what you could not do is the point. Set it as long as the one above and a thin topic can only offer one question a day."
                    value={draft.wrongCooldownDays}
                    onChange={v => patch('wrongCooldownDays', v)}
                  />
                </div>
                <div className="form-row">
                  <Field
                    label="Drills looked back over for exposure"
                    hint="How far back “this topic keeps coming up” is measured."
                    value={draft.exposureWindow}
                    onChange={v => patch('exposureWindow', v)}
                  />
                  <div className="form-group">
                    <label>Concept granularity</label>
                    <select
                      className="input"
                      value={draft.conceptGranularity}
                      onChange={e => patch('conceptGranularity', e.target.value as 'TOPIC' | 'SUBTOPIC')}
                    >
                      <option value="TOPIC">Topic</option>
                      <option value="SUBTOPIC">Subtopic (where tagged)</option>
                    </select>
                    <span className="section-limit-unit">
                      Subtopic is finer and better, but only once questions carry SUBTOPIC tags — until then it
                      produces one concept per topic anyway.
                    </span>
                  </div>
                </div>
              </div>

              <div className="card">
                <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Mastery</h2>
                <p className="drill-help">
                  Mastery is 0–100 per concept and deliberately slow: one attempt is capped in how far it can
                  move the number, and the number cannot pass a ceiling that rises with the attempt count — so
                  nobody reads as “Mastered” off one lucky guess. It is unrelated to contest rating.
                </p>
                <div className="form-row">
                  <Field label="Weak below" hint="A concept at or under this counts as a weakness." value={draft.weakThreshold} onChange={v => patch('weakThreshold', v)} />
                  <Field label="Strong at or above" hint="Worth revising and pushing harder." value={draft.strongThreshold} onChange={v => patch('strongThreshold', v)} />
                </div>
                <div className="form-row">
                  <Field label="Drills before full personalisation" hint="Before this, drills blend towards a diagnostic." value={draft.rampDrills} onChange={v => patch('rampDrills', v)} />
                  <Field label="Concepts before personalisation starts" hint="Below this, a drill is still a diagnostic." value={draft.diagnosticConcepts} onChange={v => patch('diagnosticConcepts', v)} />
                </div>

                <h3 className="drill-sub">Per attempt</h3>
                <div className="section-config-grid">
                  {(['EASY', 'MEDIUM', 'HARD'] as const).map(band => (
                    <div className="section-limit-item" key={`gain-${band}`}>
                      <span className="section-limit-label">Gain · {band.toLowerCase()}</span>
                      <input
                        className="input"
                        type="number"
                        step={0.5}
                        min={0}
                        value={draft.mastery.gain[band]}
                        onChange={e =>
                          patch('mastery', {
                            ...draft.mastery,
                            gain: { ...draft.mastery.gain, [band]: Number(e.target.value) },
                          })
                        }
                      />
                    </div>
                  ))}
                  {(['EASY', 'MEDIUM', 'HARD'] as const).map(band => (
                    <div className="section-limit-item" key={`loss-${band}`}>
                      <span className="section-limit-label">Loss · {band.toLowerCase()}</span>
                      <input
                        className="input"
                        type="number"
                        step={0.5}
                        min={0}
                        value={draft.mastery.loss[band]}
                        onChange={e =>
                          patch('mastery', {
                            ...draft.mastery,
                            loss: { ...draft.mastery.loss, [band]: Number(e.target.value) },
                          })
                        }
                      />
                    </div>
                  ))}
                </div>
                <p className="drill-help" style={{ marginTop: 8 }}>
                  Missing an easy question costs more than missing a hard one: it says more about a gap.
                </p>

                <div className="section-config-grid" style={{ marginTop: 12 }}>
                  <Field label="Skip penalty" value={draft.mastery.skipPenalty} onChange={v => patch('mastery', { ...draft.mastery, skipPenalty: v })} compact />
                  <Field label="Max move per attempt" value={draft.mastery.maxDeltaPerAttempt} onChange={v => patch('mastery', { ...draft.mastery, maxDeltaPerAttempt: v })} compact />
                  <Field label="Ceiling base" value={draft.mastery.ceilingBase} onChange={v => patch('mastery', { ...draft.mastery, ceilingBase: v })} compact />
                  <Field label="Ceiling per attempt" value={draft.mastery.ceilingPerAttempt} onChange={v => patch('mastery', { ...draft.mastery, ceilingPerAttempt: v })} compact />
                  <Field label="Slow factor" step={0.1} value={draft.mastery.slowFactor} onChange={v => patch('mastery', { ...draft.mastery, slowFactor: v })} compact />
                  <Field label="Fast factor" step={0.05} value={draft.mastery.fastFactor} onChange={v => patch('mastery', { ...draft.mastery, fastFactor: v })} compact />
                  <Field label="Baseline seconds" value={draft.mastery.baselineSeconds} onChange={v => patch('mastery', { ...draft.mastery, baselineSeconds: v })} compact />
                  <Field label="Promote after" value={draft.mastery.promoteAfter} onChange={v => patch('mastery', { ...draft.mastery, promoteAfter: v })} compact />
                  <Field label="Demote after" value={draft.mastery.demoteAfter} onChange={v => patch('mastery', { ...draft.mastery, demoteAfter: v })} compact />
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
                <button className="btn btn-primary" disabled={saving} onClick={save}>
                  {saving ? 'Saving…' : 'Save settings'}
                </button>
                <button className="btn btn-ghost" disabled={saving} onClick={reset}>
                  Reset to defaults
                </button>
              </div>
            </>
          )
        ) : tab === 'coverage' ? (
          !coverage ? (
            <p className="empty">No coverage data.</p>
          ) : (
            <>
              <div className="card">
                <h2 style={{ fontSize: 16, margin: '0 0 10px' }}>What drills can draw on</h2>
                <div className="section-config-stats" style={{ gap: 28, flexWrap: 'wrap' }}>
                  <Stat value={coverage.eligible} label="Eligible questions" />
                  <Stat value={coverage.totalInBank} label="In the bank" />
                  <Stat value={coverage.excludedCounts.unreleased} label="Not yet released" />
                  <Stat value={coverage.excludedCounts.nonMcq} label="Not MCQ" />
                  <Stat value={coverage.excludedCounts.adminDisabled} label="Switched off" />
                  <Stat value={coverage.concepts.length} label="Concepts" />
                </div>
                <p className="drill-help" style={{ marginTop: 12 }}>
                  “Not yet released” is almost always the whole of the gap. A drill hands over the answer key
                  the moment a question is submitted, so a question only becomes drillable once a paper it was
                  written for has finished — the same rule the practice problemset runs on. Publishing a mock
                  test is the quickest way to release a batch.
                </p>
              </div>

              {difficulty && (
                <div className="card">
                  <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Difficulty</h2>
                  <p className="drill-help">
                    The ladder is the whole of the adaptive part — a weak concept is asked one step easier, a
                    strong one a step harder — so it only works if questions are actually spread across the
                    three bands. Where enough candidates have sat a question, its band comes from how they
                    did: at least {difficulty.rules.minAnswered} answered attempts, easy above{' '}
                    {Math.round(difficulty.rules.easyAbove * 100)}% correct, hard below{' '}
                    {Math.round(difficulty.rules.hardBelow * 100)}%.
                  </p>
                  <div className="section-config-stats" style={{ gap: 28, flexWrap: 'wrap', marginTop: 12 }}>
                    <Stat value={difficulty.bands.EASY} label="Easy" />
                    <Stat value={difficulty.bands.MEDIUM} label="Medium" />
                    <Stat value={difficulty.bands.HARD} label="Hard" />
                  </div>

                  <h3 style={{ fontSize: 13, margin: '18px 0 4px', color: 'var(--muted)' }}>
                    Where each figure came from
                  </h3>
                  <table className="drill-table">
                    <tbody>
                      <tr>
                        <td>Measured from attempts</td>
                        <td>
                          <b>{difficulty.sources.CALIBRATED}</b>
                        </td>
                        <td className="drill-help" style={{ padding: '6px 8px' }}>
                          The real thing: the share of candidates who got it right.
                        </td>
                      </tr>
                      <tr>
                        <td>Set by an admin</td>
                        <td>
                          <b>{difficulty.sources.ADMIN}</b>
                        </td>
                        <td className="drill-help" style={{ padding: '6px 8px' }}>
                          Changed by hand on the question form. Never overwritten by the data.
                        </td>
                      </tr>
                      <tr>
                        <td>Estimated from the question</td>
                        <td>
                          <b>{difficulty.sources.HEURISTIC}</b>
                        </td>
                        <td className="drill-help" style={{ padding: '6px 8px' }}>
                          A provisional guess from the topic and the shape of the stem, so the ladder has
                          something to climb before anyone has sat the question. Replaced by attempts.
                        </td>
                      </tr>
                      <tr>
                        <td>Still the import default</td>
                        <td>
                          <b>{difficulty.sources.IMPORTED}</b>
                        </td>
                        <td className="drill-help" style={{ padding: '6px 8px' }}>
                          Nobody has judged these and nothing has measured them.
                        </td>
                      </tr>
                    </tbody>
                  </table>

                  <div className="section-config-stats" style={{ gap: 28, flexWrap: 'wrap', marginTop: 16 }}>
                    <Stat value={difficulty.evidence.measured} label="Enough attempts to measure" />
                    <Stat value={difficulty.evidence.pending} label="Seen, but not enough times yet" />
                  </div>

                  <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
                    <button
                      className="btn btn-sm btn-primary"
                      disabled={calibrating}
                      onClick={() => void recalibrate(false)}
                    >
                      {calibrating ? 'Working…' : 'Recalibrate from attempts'}
                    </button>
                    <button
                      className="btn btn-sm btn-ghost"
                      disabled={calibrating}
                      onClick={() => void recalibrate(true)}
                    >
                      Also estimate the unjudged
                    </button>
                  </div>
                  <p className="drill-help" style={{ marginTop: 8 }}>
                    This runs on its own every few hours; the buttons only save you the wait. Running it twice
                    changes nothing the second time.
                  </p>
                </div>
              )}

              {difficulty && difficulty.disagreements.length > 0 && (
                <div className="card">
                  <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>
                    Where the attempts disagree with you
                  </h2>
                  <p className="drill-help">
                    These kept the difficulty you set — your reading of a question beats a statistic. But each
                    one is worth a look: a question marked easy that nobody can do is usually mis-keyed or
                    badly worded, not hard.
                  </p>
                  <table className="drill-table">
                    <thead>
                      <tr>
                        <th>Question</th>
                        <th>Section</th>
                        <th>You set</th>
                        <th>Data says</th>
                        <th>Correct</th>
                        <th>Attempts</th>
                      </tr>
                    </thead>
                    <tbody>
                      {difficulty.disagreements.map(d => (
                        <tr key={d.questionId}>
                          <td style={{ maxWidth: 420 }}>
                            {/* The questions page opens on this search, so the
                                question is one click away rather than a hunt. */}
                            <a href={`/questions?search=${encodeURIComponent(d.preview.slice(0, 60))}`}>
                              {d.preview}
                            </a>
                          </td>
                          <td>{d.topic ?? d.subject}</td>
                          <td>{d.stored}</td>
                          <td style={{ fontWeight: 600 }}>{d.suggested}</td>
                          <td>{d.correctRate === null ? '—' : `${d.correctRate}%`}</td>
                          <td>
                            {d.answered}
                            {d.skipped > 0 && (
                              <span className="drill-help"> (+{d.skipped} skipped)</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="card">
                <h2 style={{ fontSize: 16, margin: '0 0 10px' }}>By section</h2>
                <table className="drill-table">
                  <thead>
                    <tr>
                      <th>Section</th>
                      <th>In drills</th>
                      <th>Concepts</th>
                      <th>Questions</th>
                      <th>Too thin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coverage.bySubject.map(s => (
                      <tr key={s.subject}>
                        <td>{s.subject}</td>
                        <td>{s.enabled ? 'Yes' : 'No'}</td>
                        <td>{s.concepts}</td>
                        <td>{s.questions}</td>
                        <td style={{ color: s.critical > 0 ? 'var(--danger)' : undefined }}>{s.critical}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="card">
                <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Concepts, thinnest first</h2>
                <p className="drill-help">
                  A drill asks a concept at the candidate's own level and withholds what they have seen
                  recently, so a concept needs several questions <i>per difficulty</i> — not several in total.
                  Anything marked “too few” will repeat itself within a fortnight.
                </p>
                <table className="drill-table">
                  <thead>
                    <tr>
                      <th>Concept</th>
                      <th>Section</th>
                      <th>Easy</th>
                      <th>Medium</th>
                      <th>Hard</th>
                      <th>Total</th>
                      <th>Health</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coverage.concepts.map(c => (
                      <tr key={c.conceptId}>
                        <td>{c.label}</td>
                        <td>{c.subject}</td>
                        <td>{c.difficulties.EASY}</td>
                        <td>{c.difficulties.MEDIUM}</td>
                        <td>{c.difficulties.HARD}</td>
                        <td>
                          <b>{c.total}</b>
                        </td>
                        <td style={{ color: HEALTH_COLOR[c.health], fontWeight: 600 }}>
                          {HEALTH_LABEL[c.health]}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )
        ) : tab === 'solutions' ? (
          !solutions ? (
            <p className="empty">No solution data.</p>
          ) : (
            <>
              <div className="card">
                <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Solutions</h2>
                <p className="drill-help">
                  A drill reveals the explanation once a candidate has committed to an answer. A question with
                  no explanation simply tells them they were wrong and moves on, which is the one thing
                  practice is supposed to avoid.
                </p>
                <div className="section-config-stats" style={{ gap: 28, flexWrap: 'wrap', marginTop: 12 }}>
                  <Stat value={solutions.total - solutions.missing} label="Have an explanation" />
                  <Stat value={solutions.missing} label="Still have none" />
                  <Stat
                    value={`${Math.round(((solutions.total - solutions.missing) / Math.max(solutions.total, 1)) * 100)}%`}
                    label="Covered"
                  />
                </div>

                <h3 style={{ fontSize: 13, margin: '18px 0 4px', color: 'var(--muted)' }}>Who wrote them</h3>
                <table className="drill-table">
                  <tbody>
                    <tr>
                      <td>Came with the question</td>
                      <td><b>{solutions.sources.IMPORTED}</b></td>
                      <td className="drill-help" style={{ padding: '6px 8px' }}>
                        Imported alongside the question itself.
                      </td>
                    </tr>
                    <tr>
                      <td>Written or edited here</td>
                      <td><b>{solutions.sources.ADMIN}</b></td>
                      <td className="drill-help" style={{ padding: '6px 8px' }}>
                        A person wrote it, or corrected a generated one. Editing any solution on the question
                        form moves it into this row.
                      </td>
                    </tr>
                    <tr>
                      <td>Generated and answer-checked</td>
                      <td><b>{solutions.sources.GENERATED}</b></td>
                      <td className="drill-help" style={{ padding: '6px 8px' }}>
                        Solved without the answer key in view, then kept only because the answer it argued for
                        matched the stored one. Worth reading — the check proves the conclusion, not the prose.
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {solutions.review.length > 0 && (
                <div className="card">
                  <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Generated solutions, for review</h2>
                  <p className="drill-help">
                    Open any question and edit its solution to take ownership of it — that moves it out of this
                    list. Showing {solutions.review.length} of {solutions.sources.GENERATED}.
                  </p>
                  {solutions.review.map(r => (
                    <details key={r.questionId} className="drill-review">
                      <summary>
                        <span className="drill-help">{r.topic ?? r.subject} · answer {r.answer}</span>
                        <br />
                        {r.preview}
                      </summary>
                      <div
                        style={{ padding: '10px 12px', borderTop: '1px solid var(--border)' }}
                        // The server stores these stripped to a short tag allowlist with
                        // no attributes, which is what makes rendering them here safe.
                        dangerouslySetInnerHTML={{ __html: r.solution ?? '' }}
                      />
                      <div style={{ padding: '0 12px 10px' }}>
                        <a href={`/questions?search=${encodeURIComponent(r.preview.slice(0, 60))}`}>
                          Open this question
                        </a>
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </>
          )
        ) : tab === 'tips' ? (
          !tips ? (
            <p className="empty">No concepts to write about yet.</p>
          ) : (
            <>
              <div className="card">
                <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Concept tips</h2>
                <p className="drill-help">
                  A one-line rule shown beside the solution <i>after</i> a candidate has answered — never
                  before, and never generated. A concept with no tip simply shows none, which is the honest
                  outcome: a hint invented from a topic's name would be worse than silence. Clear the box and
                  save to remove one.
                </p>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12 }}>
                  <span className="section-limit-label">Language</span>
                  {tips.languages.map(l => (
                    <button
                      key={l}
                      className={`btn btn-sm ${tipLanguage === l ? 'btn-primary' : 'btn-ghost'}`}
                      onClick={() => setTipLanguage(l)}
                    >
                      {l === 'EN' ? 'English' : 'Hindi'}
                    </button>
                  ))}
                  <span className="section-limit-unit" style={{ marginLeft: 8 }}>
                    {tips.tips.filter(t => t.language === tipLanguage).length} written of {tips.concepts.length}{' '}
                    concepts
                  </span>
                </div>
              </div>

              <div className="card">
                <table className="drill-table">
                  <thead>
                    <tr>
                      <th style={{ width: '24%' }}>Concept</th>
                      <th style={{ width: 70 }}>Questions</th>
                      <th>Tip</th>
                      <th style={{ width: 90 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {tips.concepts.map(c => {
                      const key = `${c.conceptId}|${tipLanguage}`
                      const stored =
                        tips.tips.find(t => t.conceptId === c.conceptId && t.language === tipLanguage)?.tip ?? ''
                      const value = tipValue(c.conceptId)
                      const dirty = value !== stored
                      return (
                        <tr key={c.conceptId}>
                          <td>
                            <div style={{ fontWeight: 600, color: 'var(--heading)' }}>{c.label}</div>
                            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{c.subject}</div>
                          </td>
                          <td>{c.questions}</td>
                          <td>
                            <input
                              className="input"
                              maxLength={400}
                              placeholder="e.g. For divisibility by 3, check the digit sum."
                              value={value}
                              onChange={e =>
                                setTipDrafts(d => ({ ...d, [key]: e.target.value }))
                              }
                            />
                          </td>
                          <td>
                            <button
                              className={`btn btn-sm ${dirty ? 'btn-primary' : 'btn-ghost'}`}
                              disabled={!dirty || savingTip === key}
                              onClick={() => saveTip(c.conceptId)}
                            >
                              {savingTip === key ? '…' : stored && !value ? 'Remove' : 'Save'}
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )
        ) : !metrics ? (
          <p className="empty">No engagement data.</p>
        ) : (
          <>
            <div className="card">
              <h2 style={{ fontSize: 16, margin: '0 0 10px' }}>Last {metrics.windowDays} days</h2>
              <div className="section-config-stats" style={{ gap: 28, flexWrap: 'wrap' }}>
                <Stat value={metrics.generated} label="Drills generated" />
                <Stat value={metrics.completed} label="Completed" />
                <Stat value={metrics.completionRate === null ? '—' : `${metrics.completionRate}%`} label="Completion rate" />
                <Stat value={metrics.activeLearners} label="Active candidates" />
                <Stat value={metrics.untouched} label="Never opened" />
                <Stat value={metrics.expired} label="Left unfinished" />
              </div>
            </div>

            <div className="card">
              <h2 style={{ fontSize: 16, margin: '0 0 10px' }}>All time</h2>
              <div className="section-config-stats" style={{ gap: 28, flexWrap: 'wrap' }}>
                <Stat value={metrics.enrolledLearners} label="Candidates with a record" />
                <Stat value={metrics.lifetimeDrillsCompleted} label="Drills completed" />
                <Stat value={metrics.lifetimeQuestions} label="Questions answered" />
                <Stat value={metrics.lifetimeAccuracy === null ? '—' : `${metrics.lifetimeAccuracy}%`} label="Accuracy" />
                <Stat value={metrics.averageStreak} label="Average streak" />
                <Stat value={metrics.longestStreak} label="Longest streak" />
                <Stat value={metrics.conceptRows} label="Concept records" />
                <Stat value={metrics.averageMastery} label="Average mastery" />
              </div>
            </div>

            <div className="card">
              <h2 style={{ fontSize: 16, margin: '0 0 10px' }}>Day by day</h2>
              {metrics.perDay.length === 0 ? (
                <p className="empty">Nothing in this window.</p>
              ) : (
                <table className="drill-table">
                  <thead>
                    <tr>
                      <th>Day</th>
                      <th>Generated</th>
                      <th>Completed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...metrics.perDay].reverse().map(d => (
                      <tr key={d.date}>
                        <td>{d.date}</td>
                        <td>{d.generated}</td>
                        <td>{d.completed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
      </div>
    </>
  )
}

const SLOT_LABEL: Record<keyof Distribution, string> = {
  WEAKNESS: 'Weak concepts',
  REVISION: 'Revision',
  EXPLORATION: 'New concepts',
  PROGRESSION: 'Step up',
}
const SLOT_HINT: Record<keyof Distribution, string> = {
  WEAKNESS: 'Getting these wrong',
  REVISION: 'Due to see again',
  EXPLORATION: 'Not met yet',
  PROGRESSION: 'Strong, asked harder',
}
const WEIGHT_LABEL: Record<keyof Weights, string> = {
  weakness: 'Weakness',
  revision: 'Revision urgency',
  recentFailure: 'Recent failure',
  learningProgress: 'Learning progress',
  exploration: 'Exploration',
  recentExposure: 'Recent exposure (subtracted)',
}

function Field({
  label,
  hint,
  value,
  onChange,
  step,
  compact,
}: {
  label: string
  hint?: string
  value: number
  onChange: (v: number) => void
  step?: number
  compact?: boolean
}) {
  return (
    <div className={compact ? 'section-limit-item' : 'form-group'}>
      <label className={compact ? 'section-limit-label' : undefined}>{label}</label>
      <input
        className="input"
        type="number"
        step={step ?? 1}
        value={value}
        onChange={e => onChange(Number(e.target.value))}
      />
      {hint && <span className="section-limit-unit">{hint}</span>}
    </div>
  )
}

function Stat({ value, label }: { value: number | string; label: string }) {
  return (
    <div className="section-stat">
      <span className="section-stat-val">{value}</span>
      <span className="section-stat-label">{label}</span>
    </div>
  )
}
