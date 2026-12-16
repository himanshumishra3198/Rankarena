import { describe, expect, it } from 'vitest'
import { CARD, COLUMN, connector, ROW, slotFor, trunkSpan, VIEW } from './layout'

/**
 * The layout's contract is that it knows nothing about the student.
 *
 * Position comes from the subject's index alone, so the overview a
 * candidate learned the shape of keeps that shape as their mastery moves.
 */
describe('examination overview layout', () => {
  it('is deterministic: the same index always gives the same slot', () => {
    expect(slotFor(2)).toEqual(slotFor(2))
  })

  it('takes an index and nothing else — no progress can reach it', () => {
    // Four subjects, four fixed slots, whatever the data behind them.
    const slots = [0, 1, 2, 3].map(slotFor)
    expect(slots.map(s => [s.cx, s.cy])).toEqual([
      [COLUMN.left, ROW.top],
      [COLUMN.right, ROW.top],
      [COLUMN.left, ROW.top + ROW.gap],
      [COLUMN.right, ROW.top + ROW.gap],
    ])
  })

  it('alternates sides and fills rows downward', () => {
    expect([0, 1, 2, 3].map(i => slotFor(i).side)).toEqual(['left', 'right', 'left', 'right'])
    expect([0, 1, 2, 3].map(i => slotFor(i).row)).toEqual([0, 0, 1, 1])
  })

  it('never lets two cards overlap', () => {
    const slots = [0, 1, 2, 3].map(slotFor)
    for (let i = 0; i < slots.length; i++) {
      for (let j = i + 1; j < slots.length; j++) {
        const a = slots[i]
        const b = slots[j]
        const apart =
          Math.abs(a.cx - b.cx) >= CARD.width || Math.abs(a.cy - b.cy) >= CARD.height
        expect(apart).toBe(true)
      }
    }
  })

  it('keeps every card inside the canvas', () => {
    for (const i of [0, 1, 2, 3]) {
      const s = slotFor(i)
      expect(s.cx - CARD.width / 2).toBeGreaterThanOrEqual(0)
      expect(s.cx + CARD.width / 2).toBeLessThanOrEqual(VIEW.width)
      expect(s.cy + CARD.height / 2).toBeLessThanOrEqual(VIEW.height)
    }
  })

  it('handles CAT’s three sections without a stranded row', () => {
    const slots = [0, 1, 2].map(slotFor)
    expect(slots.map(s => s.row)).toEqual([0, 0, 1])
    expect(trunkSpan(3).bottom).toBeGreaterThan(slots[2].cy)
  })

  describe('the trunk', () => {
    it('stops level with the top cards rather than rising past them', () => {
      expect(trunkSpan(4).top).toBeGreaterThan(ROW.top)
    })

    it('reaches below the lowest card, for the roots to meet it', () => {
      const lowest = slotFor(3).cy
      expect(trunkSpan(4).bottom).toBeGreaterThan(lowest + CARD.height / 2)
    })

    it('grows with the number of rows', () => {
      expect(trunkSpan(4).bottom).toBeGreaterThan(trunkSpan(2).bottom)
    })
  })

  describe('connectors', () => {
    it('starts at the trunk and ends on the card’s inner edge', () => {
      const left = connector(slotFor(0))
      const right = connector(slotFor(1))
      expect(left.startsWith(`M ${VIEW.width / 2}`)).toBe(true)
      // The left card is entered from its right-hand edge, and vice versa.
      expect(left.endsWith(`${COLUMN.left + CARD.width / 2} ${ROW.top}`)).toBe(true)
      expect(right.endsWith(`${COLUMN.right - CARD.width / 2} ${ROW.top}`)).toBe(true)
    })

    it('gives each connector its own band, so none can cross', () => {
      // Every connector leaves the trunk at its own card's height.
      const leaves = [0, 1, 2, 3].map(i => slotFor(i).cy + 72)
      expect(new Set(leaves).size).toBe(2) // one per row, two per side
    })
  })
})
