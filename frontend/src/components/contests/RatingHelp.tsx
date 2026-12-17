import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'

/**
 * How the rating actually moves, on request.
 *
 * This replaces a full page section headed "Every Contest Changes Your
 * Rating", which was not true. `computeContestRatings` spreads a linear
 * delta across the field — +50 at the top, −50 at the bottom, and exactly
 * zero at the median — and returns a flat zero when the field is one person.
 * The audited account has a contest that did precisely that: rank 1 of 1,
 * 1500 to 1500.
 *
 * Every statement below is read off that function rather than written as
 * marketing copy, which is also why it is a dialog: it is reference, and
 * reference does not belong between a reader and the contest list.
 */
export default function RatingHelp({ onClose }: { onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return }
      if (e.key !== 'Tab') return
      // Keep Tab inside the dialog; without this the page behind it is still
      // reachable while a modal covers it.
      const focusable = panelRef.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
      if (!focusable || focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [onClose])

  return (
    <div className="ctx-modal-wrap" role="dialog" aria-modal="true" aria-labelledby="ctx-help-h">
      <div className="ctx-modal-scrim" onClick={onClose} />
      <div className="ctx-modal" ref={panelRef}>
        <div className="ctx-modal-head">
          <h2 id="ctx-help-h">How contest rating works</h2>
          <button ref={closeRef} type="button" className="ctx-modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        <dl className="ctx-help">
          <dt>What counts</dt>
          <dd>
            A contest rates you once you submit it. Registering is not sitting it, and a
            contest you registered for and skipped leaves your rating where it was.
          </dd>

          <dt>Your rank</dt>
          <dd>
            Participants are ordered by score. Two equal scores are separated by
            submission time — the earlier submission ranks higher, so no two people
            share a place.
          </dd>

          <dt>The change</dt>
          <dd>
            The delta is spread across the field: about +50 at the top, about −50 at the
            bottom, and <strong>zero in the middle</strong>. A contest with one
            participant moves nothing at all.
          </dd>

          <dt>One ladder per examination</dt>
          <dd>
            SSC and CAT ratings are separate. A CAT result never moves an SSC rating.
          </dd>
        </dl>

        <div className="ctx-modal-foot">
          <Link className="ctx-go" to="/profile" onClick={onClose}>Your rating history <span aria-hidden="true">→</span></Link>
          <Link className="ctx-go" to="/leaderboard" onClick={onClose}>Leaderboard</Link>
        </div>
      </div>
    </div>
  )
}
