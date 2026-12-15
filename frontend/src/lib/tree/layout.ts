/**
 * Where every node sits, decided by the curriculum and nothing else.
 *
 * The one rule this module exists to keep: **positions come from the shape
 * of the syllabus, never from the student's progress**. A tree whose
 * branches rearrange when a mastery score moves is a tree nobody can learn
 * the shape of — you would lose the thing you had found last week. Mastery
 * decides how a leaf is *drawn*; the curriculum decides where it *is*.
 *
 * Everything here is pure arithmetic over a fixed viewBox, so the same
 * curriculum always produces the same coordinates and the layout can be
 * asserted in a test rather than eyeballed.
 */

export interface Point { x: number; y: number }

export interface LeafPosition extends Point {
  conceptId: string
  /** Leaves alternate sides of their stem; the shape is mirrored for -1. */
  side: -1 | 1
  /** Radians. Leaves tilt away from the stem so they read as foliage. */
  angle: number
}

export interface StemLayout {
  id: string
  label: string
  /** Where the stem meets its parent branch. */
  from: Point
  /** The stem's tip, where its leaves cluster. */
  to: Point
  leaves: LeafPosition[]
}

export interface BranchLayout {
  id: string
  label: string
  from: Point
  to: Point
  /** Control points for the cubic that draws this branch. */
  c1: Point
  c2: Point
  stems: StemLayout[]
}

export const VIEW = { width: 1000, height: 560 }

/** The trunk's base and the fork where branches leave it. */
export const TRUNK = {
  base: { x: 500, y: 498 } as Point,
  fork: { x: 500, y: 344 } as Point,
}

/**
 * Subject branches fanning from the fork.
 *
 * Spread across the canvas and staggered in height so the four do not form
 * a row of equal arms — a real tree is not symmetrical, and the stagger is
 * what stops this reading as a flowchart. Deterministic in the subject's
 * index, so adding CAT's three sections simply uses a narrower fan.
 */
export function branchAnchors(count: number): { to: Point; c1: Point; c2: Point }[] {
  if (count <= 0) return []
  const out: { to: Point; c1: Point; c2: Point }[] = []
  // Wide enough that the outermost subject label is not clipped by the
  // canvas edge once it is centred on its node.
  const margin = 208
  const span = VIEW.width - margin * 2
  for (let i = 0; i < count; i++) {
    // Evenly spaced, then nudged: odd branches sit a little higher.
    const t = count === 1 ? 0.5 : i / (count - 1)
    const x = margin + span * t
    const lift = i % 2 === 0 ? 0 : -42
    const y = 246 + lift
    const dir = x < TRUNK.fork.x ? -1 : 1
    out.push({
      to: { x, y },
      // Control points pull the curve out of the fork sideways first, then
      // up — the taper a branch leaving a trunk actually has.
      c1: { x: TRUNK.fork.x + dir * 40, y: TRUNK.fork.y - 20 },
      c2: { x: x - dir * 70, y: y + 86 },
    })
  }
  return out
}

/**
 * Category stems rising from a subject node.
 *
 * Fanned around vertical rather than stacked, so three stems from one point
 * look like a branch dividing instead of a bracket.
 */
export function stemAnchors(count: number, origin: Point, scale = 1): { to: Point }[] {
  if (count <= 0) return []
  const out: { to: Point }[] = []
  // A wide fan: three stems at 54° sat their tips close enough that the
  // labels on them overlapped. Real branches diverge more than that.
  const spreadDeg = count === 1 ? 0 : 88
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0.5 : i / (count - 1)
    const deg = -spreadDeg / 2 + spreadDeg * t
    const rad = (deg * Math.PI) / 180
    const length = (142 + (i % 2 === 0 ? 0 : 30)) * scale
    out.push({
      to: {
        x: origin.x + Math.sin(rad) * length,
        y: origin.y - Math.cos(rad) * length,
      },
    })
  }
  return out
}

/**
 * Leaves along the last stretch of a stem.
 *
 * Alternating sides and climbing toward the tip, which is how leaves sit on
 * a real stem and also the arrangement that keeps labels from colliding.
 */
export function leafPositions(
  conceptIds: string[],
  from: Point,
  to: Point,
  scale = 1,
): LeafPosition[] {
  const n = conceptIds.length
  if (n === 0) return []
  const dx = to.x - from.x
  const dy = to.y - from.y
  const len = Math.hypot(dx, dy) || 1
  // Unit normal, for pushing leaves off the stem.
  const nx = -dy / len
  const ny = dx / len
  const reach = 62 * scale

  return conceptIds.map((conceptId, i) => {
    // Spread along the upper two-thirds: the base of a stem is bare.
    // Stops short of the tip, which belongs to the category's own label.
    const t = n === 1 ? 0.66 : 0.3 + (0.54 * i) / Math.max(n - 1, 1)
    const side: -1 | 1 = i % 2 === 0 ? -1 : 1
    const off = reach * (0.72 + 0.28 * ((i % 3) / 2))
    return {
      conceptId,
      side,
      x: from.x + dx * t + nx * off * side,
      y: from.y + dy * t + ny * off * side,
      angle: Math.atan2(dy, dx) + side * 0.42,
    }
  })
}

/** A cubic path through the four points, for an SVG `d` attribute. */
export function curve(from: Point, c1: Point, c2: Point, to: Point): string {
  return `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`
}

/**
 * A stem drawn as a gentle arc rather than a straight line.
 *
 * The bow is proportional to length and always away from vertical, so stems
 * on the left of a subject bend left and those on the right bend right.
 */
export function stemPath(from: Point, to: Point): string {
  const mx = (from.x + to.x) / 2
  const my = (from.y + to.y) / 2
  const bow = (to.x - from.x) * 0.22
  return `M ${from.x} ${from.y} Q ${mx + bow} ${my}, ${to.x} ${to.y}`
}
