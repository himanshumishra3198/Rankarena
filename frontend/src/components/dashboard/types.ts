import type { RatingPoint } from '../RatingChart'

/** Exactly what GET /profile returns — the dashboard's single source. */
export interface ProfileData {
  user: {
    id: string; name: string; role: string; rating: number; createdAt: string
    preferredExam?: string | null
  }
  /**
   * Rating and placing within one exam. The only ranking that compares like
   * with like — `stats.globalRank` counts every student on the platform
   * whatever they are sitting.
   */
  /** `rank` is null for a ladder this candidate has never been rated on. */
  examRatings: { exam: string; rating: number; rated?: boolean; rank: number | null; total: number; contests: number }[]
  ratingHistory: RatingPoint[]
  heatmap: Record<string, number>
  stats: {
    totalContests: number
    totalMocks: number
    totalDrills: number
    drillSolved: number
    weekly: {
      solved: number
      days: number
      accuracy: number | null
      prevSolved: number
      prevAccuracy: number | null
    }
    totalSolved: number
    activeDays: number
    bestRank: number | null
    maxRating: number
    maxStreak: number
    currentStreak: number
    globalRank: number | null
    totalRanked: number
  }
  subjectStats: Record<string, { correct: number; wrong: number; skipped: number }>
  topicStats: { topic: string; subject: string; correct: number; wrong: number; skipped: number }[]
  verdictTotals: { correct: number; wrong: number; skipped: number; total: number }
}
