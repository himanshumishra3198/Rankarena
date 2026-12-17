import { TABS, type Tab } from '../../lib/contests'

const LABEL: Record<Tab, string> = {
  upcoming: 'Upcoming', live: 'Live', past: 'Past', mine: 'My contests',
}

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
          {LABEL[t]}
          <span className="ctx-tab-n">{counts[t]}</span>
        </button>
      ))}
    </div>
  )
}
