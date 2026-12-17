import { TABS, type Tab } from '../../lib/contests'

const LABEL: Record<Tab, string> = {
  upcoming: 'Upcoming', live: 'Live', past: 'Past', mine: 'My contests',
}
/* "My contests" is the one label long enough to wrap the bar onto a second
   row at 360px. The short form is swapped in by CSS at that width — only one
   of the two is ever displayed, so assistive technology reads one label. */
const SHORT: Partial<Record<Tab, string>> = { mine: 'Mine' }

/**
 * The four states of the catalogue.
 *
 * Counts come from the loaded list, so a badge cannot disagree with the tab
 * it sits on. They wrap rather than scroll on a narrow screen — a tab off
 * the right edge is a tab nobody finds.
 *
 * Live carries a marker as well as its count, because a dot alone is colour
 * carrying meaning.
 */
export default function ArenaTabs({
  value, counts, onChange, signedIn,
}: {
  value: Tab
  counts: Record<Tab, number>
  onChange: (t: Tab) => void
  signedIn: boolean
}) {
  return (
    <div className="ctx-tabs" role="tablist" aria-label="Contest status">
      {TABS.filter(t => signedIn || t !== 'mine').map(t => (
        <button
          key={t}
          type="button"
          role="tab"
          aria-selected={value === t}
          className={`ctx-tab ${value === t ? 'is-on' : ''} ${t === 'live' && counts.live > 0 ? 'has-live' : ''}`}
          onClick={() => onChange(t)}
        >
          {t === 'live' && counts.live > 0 && <i className="ctx-dot" aria-hidden="true" />}
          {/* Short form first so the long one can be hidden by an adjacent
              sibling selector — a tab with no short form keeps its name
              rather than being left as a bare number. */}
          {SHORT[t] && <span className="ctx-tab-short">{SHORT[t]}</span>}
          <span className="ctx-tab-long">{LABEL[t]}</span>
          <span className="ctx-tab-n">{counts[t]}</span>
        </button>
      ))}
    </div>
  )
}
