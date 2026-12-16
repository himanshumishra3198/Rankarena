/**
 * Where each subject card sits on the examination overview.
 *
 * The one rule: **position comes from the subject's index in the
 * curriculum, never from the student's progress.** A tree whose branches
 * rearrange when a mastery score moves is a tree nobody can learn the shape
 * of — you would lose the thing you found last week. Mastery decides how a
 * card is tinted; this decides where it is.
 *
 * Pure arithmetic over a fixed viewBox, so the same subject list always
 * produces the same coordinates and the layout can be asserted in a test
 * rather than eyeballed.
 *
 * The previous version of this file also positioned category stems and
 * individual concept leaves on one canvas. That view is gone: fifty labels
 * on a single drawing needed zoom to read and collided outright, so the
 * syllabus moved to a structured roadmap where rows are in normal flow and
 * cannot overlap at all.
 */

export interface Point { x: number; y: number }

export const VIEW = { width: 1000, height: 520 }

export const CARD = { width: 272, height: 76 }

/** Two columns either side of the trunk. */
export const COLUMN = { left: 196, right: 804 }

export const ROW = { top: 148, gap: 150 }

export interface Slot {
  side: 'left' | 'right'
  row: number
  /** Card centre. */
  cx: number
  cy: number
}

/**
 * The slot for the i-th subject: alternating sides, filling rows downward.
 *
 * SSC's four sections make two rows of two; CAT's three make a row of two
 * and a single card on the left. Neither can collide, because the columns
 * are fixed and the rows are a constant apart.
 */
export function slotFor(i: number): Slot {
  const side: 'left' | 'right' = i % 2 === 0 ? 'left' : 'right'
  const row = Math.floor(i / 2)
  return {
    side,
    row,
    cx: side === 'left' ? COLUMN.left : COLUMN.right,
    cy: ROW.top + row * ROW.gap,
  }
}

/** Where the trunk starts and ends for a given number of subjects. */
export function trunkSpan(count: number): { top: number; bottom: number } {
  const rows = Math.max(1, Math.ceil(count / 2))
  return {
    // Level with the top cards: a trunk rising past them reads as an aerial.
    top: ROW.top + 52,
    bottom: ROW.top + (rows - 1) * ROW.gap + 128,
  }
}

/**
 * The connector from the trunk to one card's inner edge.
 *
 * Leaves the trunk below the card and curves up to it, so no two connectors
 * cross: each one occupies its own band of the canvas.
 */
export function connector(slot: Slot): string {
  const trunkX = VIEW.width / 2
  const edge = slot.side === 'left' ? slot.cx + CARD.width / 2 : slot.cx - CARD.width / 2
  const pull = slot.side === 'left' ? -70 : 70
  const leave = slot.cy + 72
  return `M ${trunkX} ${leave} C ${trunkX + pull} ${leave}, ${edge - pull * 0.77} ${slot.cy + 46}, ${edge} ${slot.cy}`
}

/** As a percentage of the viewBox, for positioning HTML over the SVG. */
export function percent(p: Point): { left: string; top: string } {
  return { left: `${(p.x / VIEW.width) * 100}%`, top: `${(p.y / VIEW.height) * 100}%` }
}
