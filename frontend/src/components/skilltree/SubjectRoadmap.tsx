import { leafTone, type LearningCategory, type SkillNode } from '../../lib/skillTree'

/**
 * One subject's roadmap: a rail, categories on it, concepts inside them.
 *
 * Structured rather than botanical. Twelve labelled leaves scattered on a
 * canvas needed zoom to read and collided however the geometry was tuned;
 * a rail with consistently sized rows reads at a glance and cannot
 * overlap, because nothing is absolutely positioned.
 *
 * The connectors are grouping and nothing else — no concept waits on
 * another and nothing is locked. One category is open at a time so the
 * page stays short enough to scan.
 */
export default function SubjectRoadmap({
  label, summary, categories, byId, openCategory, selected, matches, onToggle, onSelect, onBack,
}: {
  label: string
  summary: { assessed: number; total: number; revisionDue: number }
  categories: LearningCategory[]
  byId: Map<string, SkillNode>
  openCategory: string | null
  selected: string | null
  matches: Set<string> | null
  onToggle: (id: string) => void
  onSelect: (conceptId: string) => void
  onBack: () => void
}) {
  return (
    <div className="rm">
      <div className="rm-top">
        <button type="button" className="rm-back" onClick={onBack}>
          <span aria-hidden="true">‹</span> All subjects
        </button>
        <h2 className="rm-title">{label}</h2>
        <p className="rm-meta">
          {summary.assessed} of {summary.total} assessed
          {summary.revisionDue > 0 && <span className="rm-due"> · {summary.revisionDue} revision due</span>}
        </p>
      </div>

      <ol className="rm-rail">
        {categories.map(cat => {
          const open = openCategory === cat.id
          /* A search match inside a collapsed group would otherwise be
             invisible, so the group opens itself to show it. */
          const hasMatch = matches !== null && cat.conceptIds.some(id => matches.has(id))
          const show = open || hasMatch
          return (
            <li key={cat.id} className={`rm-cat ${show ? 'is-open' : ''}`}>
              <button
                type="button"
                className="rm-cat-head"
                aria-expanded={show}
                onClick={() => onToggle(cat.id)}
              >
                <span className="rm-cat-text">
                  <span className="rm-cat-name">{cat.label}</span>
                  <span className="rm-cat-meta">
                    {cat.conceptIds.length} concept{cat.conceptIds.length === 1 ? '' : 's'}
                    {cat.summary.assessed > 0 && ` · ${cat.summary.assessed} assessed`}
                  </span>
                </span>
                <span className="rm-cat-sign" aria-hidden="true">{show ? '−' : '+'}</span>
              </button>

              {show && (
                <ol className="rm-concepts">
                  {cat.conceptIds.map(id => {
                    const n = byId.get(id)
                    if (!n) return null
                    const dim = matches !== null && !matches.has(id)
                    return (
                      <li key={id}>
                        <button
                          type="button"
                          className={[
                            'rm-concept',
                            selected === id ? 'is-selected' : '',
                            dim ? 'is-dim' : '',
                          ].join(' ')}
                          aria-pressed={selected === id}
                          onClick={() => onSelect(id)}
                        >
                          <i className={`rm-pip is-${leafTone(n)}`} aria-hidden="true" />
                          <span className="rm-concept-name">{n.label}</span>
                          {/* One status, not four figures. The detail panel
                              holds exposure, attempts and the rest. */}
                          <span className="rm-concept-status">
                            {n.attempts === 0 ? 'Not assessed' : `${n.masteryScore} / 100`}
                            {n.revisionDue && <span className="rm-concept-due"> · Revision due</span>}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ol>
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
