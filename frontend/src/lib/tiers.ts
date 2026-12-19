/**
 * The rating ladder, and what each band is called.
 *
 * Two colours per tier because the platform has two grounds. `fg` is the
 * Codeforces palette the app has always used, and it is built for a light
 * page — on the arena's dark surface three of the seven fall below AA for
 * normal text: Expert's pure blue measures 2.16:1, Candidate Master 2.91:1
 * and Pupil 3.62:1. `dark` is the same hue brought up to at least 7:1 on
 * that ground, so a rating stays readable and still reads as its tier.
 *
 * Measured against #10131A — `--lp-surface` composited over `--lp-bg`,
 * which is what a table row actually sits on.
 */
export const TIERS = [
  { min: 0,    max: 1200, label: 'Newbie',           bg: '#cfd3d7', fg: '#808080', dark: '#9aa6b8' },
  { min: 1200, max: 1400, label: 'Pupil',            bg: '#77ff77', fg: '#008000', dark: '#5fd35f' },
  { min: 1400, max: 1600, label: 'Specialist',       bg: '#77ddbb', fg: '#03a89e', dark: '#2fd3c6' },
  { min: 1600, max: 1900, label: 'Expert',           bg: '#aaaaff', fg: '#0000ff', dark: '#8aa4ff' },
  { min: 1900, max: 2100, label: 'Candidate Master', bg: '#ff88ff', fg: '#aa00aa', dark: '#e78ae7' },
  { min: 2100, max: 2300, label: 'Master',           bg: '#ffbb55', fg: '#ff8c00', dark: '#ffab38' },
  { min: 2300, max: 9999, label: 'Grandmaster',      bg: '#ff7777', fg: '#ff0000', dark: '#ff7a7a' },
]

export function getTier(rating: number) {
  return TIERS.find(t => rating >= t.min && rating < t.max) ?? TIERS[TIERS.length - 1]
}
