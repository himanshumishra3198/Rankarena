import { useEffect, useRef } from 'react'

export type DateKey = 'all' | 'today' | 'week' | 'month'
export type SortKey = 'soon' | 'recent' | 'participants'
export interface Filters { date: DateKey; sort: SortKey }
export const DEFAULT_FILTERS: Filters = { date: 'all', sort: 'soon' }

const DATES: { k: DateKey; label: string }[] = [
  { k: 'all', label: 'Any time' }, { k: 'today', label: 'Today' },
  { k: 'week', label: 'This week' }, { k: 'month', label: 'This month' },
]

/**
 * The date window, and nothing else.
 *
 * The brief that built this originally also asked for contest type and
 * difficulty. Neither exists: Contest has no type column, every contest is
 * rated (a rating row is written for every eligible participant of every
 * one), and a contest spans all four subjects by design, so a derived
 * difficulty band would come out the same for all of them and filter
 * nothing. Status is the tab bar, and sort is a select in the toolbar —
 * both used to be repeated down here as a second set of controls that
 * changed the same state.
 *
 * Sheet only, so there is exactly one place each control lives.
 */
export default function ContestFilters({
  value, onChange, open, onClose, activeCount,
}: {
  value: Filters; onChange: (f: Filters) => void
  open: boolean; onClose: () => void; activeCount: number
}) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return }
      if (e.key !== 'Tab') return
      const focusable = panelRef.current?.querySelectorAll<HTMLElement>('button:not([disabled])')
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
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="ctx-modal-wrap" role="dialog" aria-modal="true" aria-label="Contest filters">
      <div className="ctx-modal-scrim" onClick={onClose} />
      <div className="ctx-modal" ref={panelRef}>
        <div className="ctx-modal-head">
          <h2>Filters</h2>
          <button ref={closeRef} type="button" className="ctx-modal-close" onClick={onClose} aria-label="Close filters">×</button>
        </div>

        <div className="ctx-fgroup">
          <span className="ctx-flabel" id="ctx-date-label">Date</span>
          <div className="ctx-fchips" role="group" aria-labelledby="ctx-date-label">
            {DATES.map(d => (
              <button
                key={d.k}
                type="button"
                className={`ctx-chip ${value.date === d.k ? 'is-on' : ''}`}
                aria-pressed={value.date === d.k}
                onClick={() => onChange({ ...value, date: d.k })}
              >{d.label}</button>
            ))}
          </div>
        </div>

        <div className="ctx-modal-foot">
          <button type="button" className="ctx-go" onClick={() => onChange(DEFAULT_FILTERS)}>
            Reset{activeCount > 0 ? ` (${activeCount})` : ''}
          </button>
          <button type="button" className="ctx-go is-primary" onClick={onClose}>Show contests</button>
        </div>
      </div>
    </div>
  )
}
