import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../lib/api'
import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import MinimalFooter from '../components/MinimalFooter'
import TreeCanvas from '../components/skilltree/TreeCanvas'
import ConceptDetail from '../components/skilltree/ConceptDetail'
import { EXAM_KEYS, type Exam } from '../lib/types'
import { examLabel } from '../components/ExamBadge'
import { SUBJECT_LABEL } from '../lib/practice'
import {
  leafTone,
  STATE_LABEL,
  type SkillNode,
  type SkillTreeResponse,
} from '../lib/skillTree'

/**
 * The skill tree: the syllabus drawn as a tree you can grow.
 *
 * A map rather than a list of past activity. Every concept the syllabus
 * names is here — including the ones whose questions have not been released
 * yet, which say so rather than being absent, because a map that omits what
 * is not built yet is a map you cannot plan from.
 *
 * ── What the drawing means, and does not ───────────────────────────────
 *
 * Branches are curriculum grouping: "these belong to the same part of the
 * syllabus". They are **not** prerequisites. Nothing is locked, no concept
 * waits on another, and the order along a stem carries no meaning. The
 * roadmap asks for prerequisite edges and says in the same breath that they
 * must come from subject experts; until they do, drawing them would be a
 * confident-looking fiction candidates would plan around.
 *
 * Leaf colour comes from the engine's own state and nothing else. An
 * unassessed concept is neutral — never a withered leaf, which would read
 * as a measured zero. Revision is drawn as a separate ring, because "due"
 * says nothing about how well a concept is known.
 *
 * Positions come from `lib/tree/layout`, which reads the curriculum and
 * never the student, so the tree keeps its shape as mastery moves.
 */

type Phase = 'loading' | 'failed' | 'ready'
type View = 'tree' | 'list'

export default function SkillTree() {
  usePageMeta('Skill tree — RankArenas', 'Every concept in the syllabus, and where you stand on it.')

  const [phase, setPhase] = useState<Phase>('loading')
  const [data, setData] = useState<SkillTreeResponse | null>(null)
  const [exam, setExam] = useState<string | null>(null)
  const [view, setView] = useState<View>('tree')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [dueOnly, setDueOnly] = useState(false)

  /**
   * Fetches, and does not touch `phase`.
   *
   * `phase` starts at 'loading', so the mount call has nothing to raise;
   * an exam switch and a retry raise it from their own handlers. Setting it
   * here would be a synchronous setState inside the mount effect, which
   * costs a cascading render for nothing.
   */
  const load = useCallback((which: Exam | null) => {
    // A promise chain rather than an async body: every write happens in a
    // callback, so there is no synchronous setState for the mount effect
    // below to trip over.
    return api
      .get<SkillTreeResponse>('/skill-tree', { params: which ? { exam: which } : {} })
      .then(r => {
        setData(r.data)
        setExam(r.data.exam)
        setPhase('ready')
      })
      .catch(() => setPhase('failed'))
  }, [])

  useEffect(() => { void load(null) }, [load])

  /** Switching exam clears everything that belonged to the old one. */
  function chooseExam(next: Exam) {
    if (next === exam) return
    setExpanded(null)
    setSelectedId(null)
    setQuery('')
    setDueOnly(false)
    setPhase('loading')
    void load(next)
  }

  const byId = useMemo(() => {
    const m = new Map<string, SkillNode>()
    for (const s of data?.sections ?? []) for (const n of s.concepts) m.set(n.conceptId, n)
    return m
  }, [data])

  const subjects = useMemo(
    () => (data?.sections ?? []).map(s => ({
      subject: s.subject,
      label: SUBJECT_LABEL[s.subject] ?? s.subject,
      categories: s.categories,
      assessed: s.summary.assessed,
      total: s.summary.total,
    })),
    [data],
  )

  /* Search highlights in place rather than filtering the tree away: a map
     with most of it removed is no longer a map. */
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q && !dueOnly) return null
    const out = new Set<string>()
    for (const n of byId.values()) {
      if (dueOnly && !n.revisionDue) continue
      if (q && !n.label.toLowerCase().includes(q)) continue
      out.add(n.conceptId)
    }
    return out
  }, [query, dueOnly, byId])

  const selected = selectedId ? byId.get(selectedId) ?? null : null

  if (phase === 'loading') {
    return (
      <Shell>
        <div className="db-skel" style={{ height: 120, marginBottom: 16 }} />
        <div className="db-skel" style={{ height: 460 }} />
      </Shell>
    )
  }
  if (phase === 'failed' || !data) {
    return (
      <Shell>
        <div className="mk-empty" style={{ marginTop: 40 }}>
          <p className="mk-empty-title">The skill tree could not be loaded.</p>
          <button
            className="lp-btn lp-btn-primary lp-btn-sm"
            onClick={() => { setPhase('loading'); void load(exam as Exam) }}
          >
            Try again
          </button>
        </div>
      </Shell>
    )
  }

  const o = data.overall
  const empty = o.concepts === 0

  return (
    <Shell>
      <header className="tr-head">
        <div>
          <h1 className="tr-title">Your learning tree</h1>
          <p className="tr-sub">Explore a subject to see its concepts and build mastery.</p>
        </div>
        <div className="tr-exam" role="group" aria-label="Examination">
          {EXAM_KEYS.map(e => (
            <button
              key={e}
              type="button"
              className={`tr-exam-btn ${exam === e ? 'is-on' : ''}`}
              aria-pressed={exam === e}
              onClick={() => chooseExam(e)}
            >
              {examLabel(e)}
            </button>
          ))}
        </div>
      </header>

      {empty ? (
        /* An exam with no syllabus entered yet. Said plainly: an empty trunk
           would imply the tree had failed to load. */
        <section className="tr-empty">
          <h2 className="tr-empty-title">No concepts for {data.examLabel} yet</h2>
          <p className="tr-empty-body">
            The tree is built from the question bank's taxonomy. Once {data.examLabel} questions are
            released and tagged, every concept appears here with your standing on it.
          </p>
          <Link className="tr-empty-link" to="/mocks">Browse mock tests <span aria-hidden="true">→</span></Link>
        </section>
      ) : (
        <>
          <div className="tr-stats">
            <Stat value={`${o.assessed} / ${o.concepts}`} label="Concepts assessed" />
            <Stat value={String(o.mastered)} label="Mastered" />
            <Stat
              value={o.averageMastery === null ? '—' : String(o.averageMastery)}
              label="Average mastery"
              note={o.assessed > 0 ? `across ${o.assessed} assessed, out of 100` : 'nothing assessed yet'}
            />
            {/* Named for what it is. It was labelled "Syllabus seen", which it
                is not: meeting a question is not covering a concept, and the
                denominator is the bank's size, not the syllabus's. */}
            <Stat
              value={`${o.questionsSeen}`}
              label="Questions met"
              note={`of ${o.questionsAvailable} released`}
            />
            {o.revisionDue > 0 && (
              <button
                type="button"
                className={`tr-stat tr-stat-btn ${dueOnly ? 'is-on' : ''}`}
                aria-pressed={dueOnly}
                onClick={() => setDueOnly(d => !d)}
              >
                <b>{o.revisionDue}</b>
                <span>Revision due</span>
                <small>{dueOnly ? 'showing only these' : 'tap to highlight'}</small>
              </button>
            )}
          </div>

          <div className="tr-bar">
            <label className="tr-search">
              <span className="dq-sr">Search concepts</span>
              <input
                type="search"
                value={query}
                placeholder="Search a concept…"
                onChange={e => setQuery(e.target.value)}
              />
            </label>
            <div className="tr-views" role="group" aria-label="View">
              {(['tree', 'list'] as const).map(v => (
                <button
                  key={v}
                  type="button"
                  className={`tr-view-btn ${view === v ? 'is-on' : ''}`}
                  aria-pressed={view === v}
                  onClick={() => setView(v)}
                >
                  {v === 'tree' ? 'Tree' : 'List'}
                </button>
              ))}
            </div>
          </div>

          <div className="tr-layout">
            {view === 'tree' ? (
              <>
                {/* Desktop and tablet: the drawn tree. */}
                <div className="tr-only-wide">
                  <TreeCanvas
                    subjects={subjects}
                    byId={byId}
                    expanded={expanded}
                    selected={selectedId}
                    onExpand={setExpanded}
                    onSelect={setSelectedId}
                    matches={matches}
                  />
                </div>
                {/* Mobile: a vertical tree built for the shape of the screen,
                    not the desktop canvas shrunk. */}
                <div className="tr-only-narrow">
                  <VerticalTree
                    subjects={subjects}
                    byId={byId}
                    expanded={expanded}
                    selected={selectedId}
                    matches={matches}
                    onExpand={setExpanded}
                    onSelect={setSelectedId}
                  />
                </div>
              </>
            ) : (
              <ListView
                sections={data.sections}
                byId={byId}
                matches={matches}
                selected={selectedId}
                onSelect={setSelectedId}
              />
            )}

            {selected && (
              <ConceptDetail
                node={selected}
                onClose={() => setSelectedId(null)}
              />
            )}
          </div>

          <p className="tr-legend">
            <Dot tone="neutral" /> Not assessed
            <Dot tone="early" /> Learning
            <Dot tone="growing" /> Developing
            <Dot tone="strong" /> Mastered
            <span className="tr-legend-note">
              Branches group the syllabus. Nothing is locked — any concept can be practised at any time.
            </span>
          </p>
        </>
      )}
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="lp db-page">
      <LandingNav active="Skill Tree" />
      <main className="lp-shell tr-page">{children}</main>
      <MinimalFooter />
    </div>
  )
}

function Stat({ value, label, note }: { value: string; label: string; note?: string }) {
  return (
    <div className="tr-stat">
      <b>{value}</b>
      <span>{label}</span>
      {note && <small>{note}</small>}
    </div>
  )
}

function Dot({ tone }: { tone: string }) {
  return <i className={`tr-dot is-${tone}`} aria-hidden="true" />
}

/**
 * Mobile: a vertical trunk with branches that open one at a time.
 *
 * Deliberately not the desktop canvas scaled down — at 390px that produces
 * leaves too small to read and too small to hit. The botanical structure
 * survives as indentation and connecting rails.
 */
function VerticalTree({
  subjects, byId, expanded, selected, matches, onExpand, onSelect,
}: {
  subjects: { subject: string; label: string; categories: SkillTreeResponse['sections'][number]['categories']; assessed: number; total: number }[]
  byId: Map<string, SkillNode>
  expanded: string | null
  selected: string | null
  matches: Set<string> | null
  onExpand: (s: string | null) => void
  onSelect: (id: string) => void
}) {
  return (
    <ol className="vt">
      {subjects.map(s => {
        const open = expanded === s.subject
        return (
          <li key={s.subject} className={`vt-branch ${open ? 'is-open' : ''}`}>
            <button
              type="button"
              className="vt-subject"
              aria-expanded={open}
              onClick={() => onExpand(open ? null : s.subject)}
            >
              <span className="vt-subject-name">{s.label}</span>
              <span className="vt-subject-meta">{s.assessed} / {s.total} assessed</span>
              <span className="vt-chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
            </button>

            {open && (
              <ol className="vt-cats">
                {s.categories.map(cat => (
                  <li key={cat.id} className="vt-cat">
                    <p className="vt-cat-head">
                      <span className="vt-cat-name">{cat.label}</span>
                      <span className="vt-cat-meta">{cat.conceptIds.length} concepts</span>
                    </p>
                    <ol className="vt-leaves">
                      {cat.conceptIds.map(id => {
                        const n = byId.get(id)
                        if (!n) return null
                        const dim = matches !== null && !matches.has(id)
                        return (
                          <li key={id}>
                            <button
                              type="button"
                              className={[
                                'vt-leaf', `is-${leafTone(n)}`,
                                n.revisionDue ? 'is-due' : '',
                                selected === id ? 'is-selected' : '',
                                dim ? 'is-dim' : '',
                              ].join(' ')}
                              aria-pressed={selected === id}
                              onClick={() => onSelect(id)}
                            >
                              <span className="vt-leaf-shape" aria-hidden="true" />
                              <span className="vt-leaf-name">{n.label}</span>
                              <span className="vt-leaf-state">
                                {n.attempts === 0 ? 'Not assessed' : `${n.masteryScore} / 100`}
                                {n.revisionDue && ' · due'}
                              </span>
                            </button>
                          </li>
                        )
                      })}
                    </ol>
                  </li>
                ))}
              </ol>
            )}
          </li>
        )
      })}
    </ol>
  )
}

/** The accessible alternative: the same tree as nested lists. */
function ListView({
  sections, byId, matches, selected, onSelect,
}: {
  sections: SkillTreeResponse['sections']
  byId: Map<string, SkillNode>
  matches: Set<string> | null
  selected: string | null
  onSelect: (id: string) => void
}) {
  return (
    <div className="tr-list">
      {sections.map(s => (
        <section key={s.subject} className="tr-list-sec">
          <h2 className="tr-list-subject">
            {SUBJECT_LABEL[s.subject] ?? s.subject}
            <span className="tr-list-meta">{s.summary.assessed} of {s.summary.total} assessed</span>
          </h2>
          {s.categories.map(cat => (
            <div key={cat.id} className="tr-list-cat">
              <h3 className="tr-list-cat-name">{cat.label}</h3>
              <ul className="tr-list-items">
                {cat.conceptIds.map(id => {
                  const n = byId.get(id)
                  if (!n) return null
                  const dim = matches !== null && !matches.has(id)
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        className={`tr-row ${selected === id ? 'is-selected' : ''} ${dim ? 'is-dim' : ''}`}
                        aria-pressed={selected === id}
                        onClick={() => onSelect(id)}
                      >
                        <i className={`tr-dot is-${leafTone(n)}`} aria-hidden="true" />
                        <span className="tr-row-name">{n.label}</span>
                        <span className="tr-row-state">
                          {n.attempts === 0 ? STATE_LABEL.NOT_ASSESSED : `${n.masteryScore} / 100`}
                        </span>
                        {n.revisionDue && <span className="tr-row-due">Revision due</span>}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}
