import type { DrillResult } from '../../lib/drills'

/**
 * The states a progress segment can be in.
 *
 * In their own module rather than beside the component: a file that exports
 * both a component and a helper loses fast refresh, and these are imported
 * by the summary page as well as the room.
 */
export type SegmentState = 'correct' | 'incorrect' | 'skipped' | 'upcoming'

export interface Segment {
  position: number
  state: SegmentState
  /**
   * Whether this is the question on screen.
   *
   * Separate from the state rather than one of its values: a segment can be
   * both answered and current, and the mockups mark "you are here" with a
   * ring *over* the verdict colour. Collapsing the two would lose the
   * candidate's position the moment they answered — which is also the
   * accessibility problem, since position must not depend on hue alone.
   */
  current?: boolean
  /** The concept, so the label says what the question was about. */
  label: string
}

/** Maps a stored verdict to a segment state. */
export function segmentState(result: DrillResult | undefined): SegmentState {
  if (result === 'CORRECT') return 'correct'
  if (result === 'INCORRECT') return 'incorrect'
  if (result === 'SKIPPED') return 'skipped'
  return 'upcoming'
}
