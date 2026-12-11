import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../lib/api'
import type { GenerationPlan, RecoverySourceType } from '../lib/recovery'

/**
 * The offer to put right what went wrong, shown on a result page.
 *
 * Deliberately read-only on mount. Opening a result page asks only whether
 * a session exists; the session itself is generated when the candidate asks
 * for it, so a page view never leaves a half-finished session behind.
 *
 * Says nothing rather than something when there is nothing to say. A paper
 * answered correctly throughout, a paper still running, a paper whose
 * concepts have no unseen questions left — each gets an honest line or no
 * card at all, never a button that leads somewhere empty.
 */

interface Existing {
  available: boolean
  sessionId: string | null
  status?: string
  itemCount?: number
  answered?: number
  recoverableMarks?: number
  plan?: GenerationPlan | null
  code?: string
  reason?: string
}

export default function RecoveryCta({
  sourceType,
  sourceId,
}: {
  sourceType: RecoverySourceType
  sourceId: string
}) {
  const navigate = useNavigate()
  const [state, setState] = useState<Existing | null>(null)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const { data } = await api.get<Existing>('/recovery/for', { params: { sourceType, sourceId } })
        if (!cancelled) setState(data)
      } catch {
        if (!cancelled) setState({ available: false, sessionId: null })
      }
    })()
    return () => { cancelled = true }
  }, [sourceType, sourceId])

  const start = useCallback(async () => {
    setBusy(true)
    setRefused(null)
    try {
      const { data } = await api.post<{ sessionId: string }>('/recovery/sessions', { sourceType, sourceId })
      navigate(`/recovery/${data.sessionId}`)
    } catch (e) {
      const payload = (e as { response?: { data?: { reason?: string } } }).response?.data
      setRefused(payload?.reason ?? 'A recovery session could not be built for this paper.')
    } finally {
      setBusy(false)
    }
  }, [sourceType, sourceId, navigate])

  if (!state?.available) return null

  const existing = state.sessionId
  const done = existing && state.status === 'COMPLETED'
  const partway = existing && !done && (state.answered ?? 0) > 0

  return (
    <section className="rv-cta">
      <div className="rv-cta-body">
        <h2>Put it right</h2>
        {refused ? (
          <p className="rv-cta-note">{refused}</p>
        ) : done ? (
          <p className="rv-cta-note">You have already worked through this paper&rsquo;s mistakes.</p>
        ) : (
          <p className="rv-cta-note">
            Retry the questions you missed, read the explanations, then solve a question you
            have not seen on each of the same concepts.{' '}
            <b>Only the unseen questions change your mastery.</b>
          </p>
        )}
        {existing && !refused && (
          <p className="rv-cta-meta">
            {done
              ? `${state.itemCount} questions · finished`
              : `${state.answered} of ${state.itemCount} done`}
            {state.recoverableMarks ? ` · ${state.recoverableMarks} marks at stake` : ''}
          </p>
        )}
      </div>
      {/* The plain `btn` family, not `lp-btn`: this card is embedded in the
          contest and mock result pages, which are light-themed. The lp-
          variants are built for the dark landing surfaces and render
          near-invisible here. */}
      {!refused && (
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={() => (existing ? navigate(`/recovery/${existing}${done ? '/result' : ''}`) : void start())}
        >
          {busy ? 'Building…' : done ? 'See summary' : partway ? 'Carry on' : 'Start recovery'}
        </button>
      )}
    </section>
  )
}
