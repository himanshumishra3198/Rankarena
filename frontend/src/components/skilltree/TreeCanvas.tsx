import { useMemo, useRef, useState } from 'react'
import {
  branchAnchors, curve, leafPositions, stemAnchors, stemPath, TRUNK, VIEW,
} from '../../lib/tree/layout'
import type { Point } from '../../lib/tree/layout'
import { leafTone, type LearningCategory, type SkillNode } from '../../lib/skillTree'
import { SUBJECT_LABEL } from '../../lib/practice'

/**
 * The tree, drawn.
 *
 * One SVG for the wood — trunk, branches, stems — and real HTML buttons
 * positioned over it for everything a student can touch. The split matters:
 * an SVG `<path>` is not a control, and a tree made of them would be a
 * picture with click handlers. Leaves are buttons, so they focus, tab,
 * announce themselves and take a visible focus ring for free.
 *
 * Geometry comes from `lib/tree/layout`, which reads the curriculum and
 * never the student. Mastery decides only how a leaf is *painted*, so the
 * tree a candidate learned the shape of keeps that shape as they improve.
 *
 * The branches are grouping, not prerequisites. Nothing here is locked and
 * no edge means "do this first".
 */

export interface TreeCanvasProps {
  /** Subject branches, in curriculum order. */
  subjects: { subject: string; label: string; categories: LearningCategory[]; assessed: number; total: number }[]
  /** Every concept on this exam, by id. */
  byId: Map<string, SkillNode>
  /** Null shows the whole exam; a subject shows that branch expanded. */
  expanded: string | null
  selected: string | null
  onExpand: (subject: string | null) => void
  onSelect: (conceptId: string) => void
  /** Concept ids matching the current search, highlighted in place. */
  matches: Set<string> | null
}

export default function TreeCanvas({
  subjects, byId, expanded, selected, onExpand, onSelect, matches,
}: TreeCanvasProps) {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)

  const open = expanded ? subjects.find(s => s.subject === expanded) ?? null : null

  /* Layout is memoised on the curriculum alone. Mastery changing must not
     recompute a single coordinate. */
  const layout = useMemo(() => {
    if (open) return expandedLayout(open)
    return examLayout(subjects)
  }, [open, subjects])

  function reset() {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }

  return (
    <div className="tr-wrap">
      <div className="tr-tools" role="group" aria-label="View controls">
        <button type="button" className="tr-tool" onClick={() => setZoom(z => Math.min(2.2, z + 0.2))} aria-label="Zoom in">+</button>
        <button type="button" className="tr-tool" onClick={() => setZoom(z => Math.max(0.6, z - 0.2))} aria-label="Zoom out">−</button>
        <button type="button" className="tr-tool tr-tool-wide" onClick={reset}>Fit view</button>
        {expanded && (
          <button type="button" className="tr-tool tr-tool-wide" onClick={() => { onExpand(null); reset() }}>
            Whole tree
          </button>
        )}
      </div>

      <div
        className="tr-canvas"
        onPointerDown={e => {
          if ((e.target as HTMLElement).closest('button')) return
          drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
          ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        }}
        onPointerMove={e => {
          if (!drag.current) return
          setPan({
            x: drag.current.px + (e.clientX - drag.current.x),
            y: drag.current.py + (e.clientY - drag.current.y),
          })
        }}
        onPointerUp={() => { drag.current = null }}
      >
        <div
          className="tr-stage"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
          <svg
            className="tr-svg"
            viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}
            role="presentation"
            aria-hidden="true"
          >
            {/* The canopy: a wash behind each branch, so a subject reads as
                a region rather than a line with things on it. */}
            {layout.canopies.map(c => (
              <ellipse key={c.id} className="tr-canopy" cx={c.x} cy={c.y} rx={c.rx} ry={c.ry} />
            ))}

            {/* Roots, then trunk. Drawn as tapering strokes rather than
                rectangles — the whole point of the thing. */}
            {layout.roots.map((d, i) => (
              <path key={i} className="tr-root" d={d} />
            ))}
            <path className="tr-trunk" d={layout.trunk} />

            {layout.branches.map(b => (
              <g key={b.id} className={`tr-branch-g is-${b.tone}`}>
                <path className="tr-branch" d={curve(b.from, b.c1, b.c2, b.to)} />
                {b.stems.map(s => (
                  <path key={s.id} className="tr-stem" d={stemPath(s.from, s.to)} />
                ))}
              </g>
            ))}

            {/* The twig that carries each leaf, so no leaf floats. */}
            {layout.twigs.map((t, i) => (
              <path key={i} className="tr-twig" d={t} />
            ))}
          </svg>

          {/* ── Controls, over the drawing ─────────────────────────── */}
          {layout.branches.map(b => (
            <button
              key={b.id}
              type="button"
              className={`tr-node tr-subject ${expanded === b.id ? 'is-open' : ''}`}
              /* Sits just below where its stems leave the branch, so the
                 label is under its own foliage rather than buried in it. */
              style={pos({ x: b.to.x, y: b.to.y + 34 })}
              aria-expanded={expanded === b.id}
              onClick={() => onExpand(expanded === b.id ? null : b.id)}
            >
              <span className="tr-node-label">{b.label}</span>
              <span className="tr-node-meta">{b.assessed} of {b.total} assessed</span>
            </button>
          ))}

          {/* Exam-level foliage. Real state, drawn small; the subject node
              beside it is the control. */}
          {layout.dots.map(d => {
            const n = byId.get(d.conceptId)
            if (!n) return null
            const dim = matches !== null && !matches.has(d.conceptId)
            return (
              <span
                key={d.conceptId}
                className={`tr-dotleaf is-${leafTone(n)} ${n.revisionDue ? 'is-due' : ''} ${dim ? 'is-dim' : ''}`}
                style={{ ...pos(d), ['--leaf-tilt' as string]: `${d.angle}rad` }}
                title={`${n.label} — ${n.attempts === 0 ? 'not assessed' : `${n.masteryScore} / 100`}`}
                aria-hidden="true"
              />
            )
          })}

          {/* The category name sits above its stem tip, clear of the leaves
              that climb to it. */}
          {layout.stems.map(s => (
            <span key={s.id} className="tr-stem-label" style={pos({ x: s.to.x, y: s.to.y - 30 })}>
              <span className="tr-stem-name">{s.label}</span>
              <span className="tr-stem-meta">{s.count} concepts</span>
            </span>
          ))}

          {layout.leaves.map(l => {
            const n = byId.get(l.conceptId)
            if (!n) return null
            const tone = leafTone(n)
            const dim = matches !== null && !matches.has(l.conceptId)
            return (
              <button
                key={l.conceptId}
                type="button"
                className={[
                  'tr-leaf',
                  `is-${tone}`,
                  n.revisionDue ? 'is-due' : '',
                  selected === l.conceptId ? 'is-selected' : '',
                  dim ? 'is-dim' : '',
                  n.questionsAvailable === 0 ? 'is-empty' : '',
                ].join(' ')}
                style={{ ...pos(l), ['--leaf-tilt' as string]: `${l.angle}rad` }}
                aria-pressed={selected === l.conceptId}
                onClick={() => onSelect(l.conceptId)}
              >
                <span className="tr-leaf-shape" aria-hidden="true" />
                <span className="tr-leaf-text">
                  <span className="tr-leaf-name">{n.label}</span>
                  <span className="tr-leaf-state">
                    {n.attempts === 0 ? 'Not assessed' : `${n.masteryScore} / 100`}
                    {n.revisionDue && ' · due'}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function pos(p: { x: number; y: number }): React.CSSProperties {
  return { left: `${(p.x / VIEW.width) * 100}%`, top: `${(p.y / VIEW.height) * 100}%` }
}

interface Laid {
  trunk: string
  roots: string[]
  canopies: { id: string; x: number; y: number; rx: number; ry: number }[]
  branches: {
    id: string; label: string; assessed: number; total: number; tone: string
    from: { x: number; y: number }; to: { x: number; y: number }
    c1: { x: number; y: number }; c2: { x: number; y: number }
    stems: { id: string; from: { x: number; y: number }; to: { x: number; y: number } }[]
  }[]
  stems: { id: string; label: string; count: number; to: { x: number; y: number } }[]
  leaves: { conceptId: string; x: number; y: number; side: -1 | 1; angle: number }[]
  twigs: string[]
  /** Exam-level foliage: one per concept, coloured, not interactive. */
  dots: { conceptId: string; x: number; y: number; angle: number }[]
}

/** Roots spreading below the base — drawn once, shared by both views. */
function roots(): string[] {
  const { x, y } = TRUNK.base
  return [
    `M ${x} ${y} C ${x - 40} ${y + 8}, ${x - 90} ${y + 6}, ${x - 150} ${y + 16}`,
    `M ${x} ${y} C ${x + 40} ${y + 8}, ${x + 92} ${y + 6}, ${x + 156} ${y + 14}`,
    `M ${x} ${y} C ${x - 18} ${y + 12}, ${x - 46} ${y + 16}, ${x - 72} ${y + 18}`,
    `M ${x} ${y} C ${x + 20} ${y + 12}, ${x + 48} ${y + 16}, ${x + 78} ${y + 18}`,
  ]
}

const trunkPath = `M ${TRUNK.base.x} ${TRUNK.base.y} C ${TRUNK.base.x - 8} ${TRUNK.base.y - 70}, ${TRUNK.fork.x + 6} ${TRUNK.fork.y + 70}, ${TRUNK.fork.x} ${TRUNK.fork.y}`

/** The whole exam: trunk, one branch per subject, category stems as labels. */
function examLayout(subjects: TreeCanvasProps['subjects']): Laid {
  const anchors = branchAnchors(subjects.length)
  const branches: Laid['branches'] = []
  const stems: Laid['stems'] = []
  const canopies: Laid['canopies'] = []

  const dots: Laid['dots'] = []

  subjects.forEach((s, i) => {
    const a = anchors[i]
    const cats = stemAnchors(s.categories.length, a.to, 0.58)
    branches.push({
      id: s.subject,
      label: s.label,
      assessed: s.assessed,
      total: s.total,
      tone: toneFor(s.assessed, s.total),
      from: TRUNK.fork,
      to: a.to,
      c1: a.c1,
      c2: a.c2,
      stems: cats.map((c, j) => ({ id: `${s.subject}-${j}`, from: a.to, to: c.to })),
    })
    canopies.push({ id: s.subject, x: a.to.x, y: a.to.y - 62, rx: 126, ry: 96 })

    /* No category labels at this zoom: three of them around one subject
       collided with each other and with the subject's own name. The
       foliage carries the information instead — one small leaf per
       concept, coloured by the engine's state — so a glance at a branch
       says how much of that subject has been measured. Names appear when
       the subject is expanded, where there is room for them. */
    s.categories.forEach((cat, j) => {
      const anchor = cats[j]
      if (!anchor) return
      for (const leaf of leafPositions(cat.conceptIds, a.to, anchor.to, 0.52)) {
        dots.push({ conceptId: leaf.conceptId, x: leaf.x, y: leaf.y, angle: leaf.angle })
      }
    })
  })

  return { trunk: trunkPath, roots: roots(), canopies, branches, stems, leaves: [], twigs: [], dots }
}

/**
 * One subject, with every concept on it as a leaf.
 *
 * Categories spread across the canvas rather than fanning from one point:
 * three stems from a single origin put their tips close enough that twelve
 * labelled leaves piled on top of each other. Each category gets a third of
 * the width and its leaves climb its own stem, which is both legible and
 * closer to how a branch actually divides.
 */
function expandedLayout(s: TreeCanvasProps['subjects'][number]): Laid {
  const origin = { x: 500, y: 424 }
  const n = s.categories.length
  const stems: Laid['stems'] = []
  const leaves: Laid['leaves'] = []
  const twigs: string[] = []
  const canopies: Laid['canopies'] = []
  const branchStems: { id: string; from: Point; to: Point }[] = []

  const margin = 182
  const span = VIEW.width - margin * 2

  s.categories.forEach((cat, j) => {
    const t = n === 1 ? 0.5 : j / (n - 1)
    const tip = { x: margin + span * t, y: 150 + (j % 2 === 0 ? 0 : 26) }
    stems.push({ id: cat.id, label: cat.label, count: cat.conceptIds.length, to: tip })
    branchStems.push({ id: cat.id, from: origin, to: tip })
    canopies.push({ id: cat.id, x: tip.x, y: tip.y + 86, rx: 158, ry: 150 })

    /* Leaves start part-way up the stem. Near the origin all three stems
       are still bunched together, so leaves placed there collided across
       categories however wide the fan at the top. */
    const base = {
      x: origin.x + (tip.x - origin.x) * 0.46,
      y: origin.y + (tip.y - origin.y) * 0.46,
    }
    for (const leaf of leafPositions(cat.conceptIds, base, tip, 1.15)) {
      leaves.push(leaf)
      twigs.push(nearestTwig(origin, tip, leaf))
    }
  })

  return {
    dots: [],
    trunk: `M ${TRUNK.base.x} ${TRUNK.base.y} C ${TRUNK.base.x - 6} ${TRUNK.base.y - 40}, ${origin.x + 4} ${origin.y + 48}, ${origin.x} ${origin.y}`,
    roots: roots(),
    canopies,
    branches: [{
      id: s.subject,
      label: s.label,
      assessed: s.assessed,
      total: s.total,
      tone: toneFor(s.assessed, s.total),
      from: TRUNK.base,
      to: origin,
      c1: TRUNK.base,
      c2: origin,
      stems: branchStems,
    }],
    stems,
    leaves,
    twigs,
  }
}

/** A twig from the nearest point on the stem out to the leaf, so no leaf floats. */
function nearestTwig(from: Point, to: Point, leaf: { x: number; y: number }): string {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const len2 = dx * dx + dy * dy || 1
  const t = Math.max(0, Math.min(1, ((leaf.x - from.x) * dx + (leaf.y - from.y) * dy) / len2))
  const px = from.x + dx * t
  const py = from.y + dy * t
  return `M ${px} ${py} L ${leaf.x} ${leaf.y}`
}

/** How alive a branch looks: the share of its concepts with any evidence. */
function toneFor(assessed: number, total: number): string {
  if (total === 0 || assessed === 0) return 'bare'
  const share = assessed / total
  return share >= 0.66 ? 'full' : share >= 0.25 ? 'growing' : 'sparse'
}

export { SUBJECT_LABEL }
