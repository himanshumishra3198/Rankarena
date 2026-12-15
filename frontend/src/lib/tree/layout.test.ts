import { describe, expect, it } from 'vitest'
import {
  branchAnchors,
  leafPositions,
  stemAnchors,
  TRUNK,
  VIEW,
} from './layout'

/**
 * The layout's contract is that it knows nothing about the student.
 *
 * Positions come from the curriculum's shape alone, so a tree a candidate
 * learned the look of last week has the same look this week, with the same
 * concept in the same place — whatever their mastery has done in between.
 */
describe('tree layout', () => {
  describe('subject branches', () => {
    it('is deterministic: the same count always gives the same points', () => {
      expect(branchAnchors(4)).toEqual(branchAnchors(4))
    })

    it('fans four SSC branches across the canvas without leaving it', () => {
      const four = branchAnchors(4)
      expect(four).toHaveLength(4)
      for (const b of four) {
        expect(b.to.x).toBeGreaterThanOrEqual(0)
        expect(b.to.x).toBeLessThanOrEqual(VIEW.width)
        expect(b.to.y).toBeGreaterThan(0)
        // Branches end above the fork — they grow upward, like a tree.
        expect(b.to.y).toBeLessThan(TRUNK.fork.y)
      }
    })

    it('staggers neighbouring branches so they are not a row of equal arms', () => {
      const [a, b] = branchAnchors(4)
      expect(a.to.y).not.toBe(b.to.y)
    })

    it('narrows the fan for CAT’s three sections', () => {
      const three = branchAnchors(3)
      expect(three).toHaveLength(3)
      expect(three[0].to.x).toBeLessThan(three[2].to.x)
    })

    it('handles a subject list that is empty', () => {
      expect(branchAnchors(0)).toEqual([])
    })
  })

  describe('category stems', () => {
    const origin = { x: 500, y: 400 }

    it('rises from its subject rather than hanging below it', () => {
      for (const s of stemAnchors(3, origin)) {
        expect(s.to.y).toBeLessThan(origin.y)
      }
    })

    it('fans left to right in curriculum order', () => {
      const [a, b, c] = stemAnchors(3, origin)
      expect(a.to.x).toBeLessThan(b.to.x)
      expect(b.to.x).toBeLessThan(c.to.x)
    })

    it('puts a lone stem straight up', () => {
      const [only] = stemAnchors(1, origin)
      expect(only.to.x).toBeCloseTo(origin.x, 5)
    })
  })

  describe('leaves', () => {
    const from = { x: 500, y: 400 }
    const to = { x: 560, y: 260 }

    it('alternates sides of the stem', () => {
      const leaves = leafPositions(['a', 'b', 'c', 'd'], from, to)
      expect(leaves.map(l => l.side)).toEqual([-1, 1, -1, 1])
    })

    it('keeps the base of the stem bare', () => {
      const [first] = leafPositions(['a', 'b', 'c', 'd'], from, to)
      // Nothing sits at the very bottom of the stem, where it joins.
      expect(first.y).toBeLessThan(from.y)
    })

    it('does not move when mastery does — it takes only ids and geometry', () => {
      const once = leafPositions(['a', 'b', 'c'], from, to)
      const again = leafPositions(['a', 'b', 'c'], from, to)
      expect(once).toEqual(again)
    })

    it('keeps a concept in the same place when a sibling changes', () => {
      // Positions are indexed by order in the curriculum, so the third leaf
      // is the third leaf regardless of what the first two are called.
      const a = leafPositions(['x', 'y', 'z'], from, to)
      const b = leafPositions(['p', 'q', 'z'], from, to)
      expect(a[2].x).toBe(b[2].x)
      expect(a[2].y).toBe(b[2].y)
    })

    it('renders nothing for an empty category', () => {
      expect(leafPositions([], from, to)).toEqual([])
    })
  })
})
