import type { Subject } from "../../generated/prisma/enums";
import { addDays } from "./day";

/**
 * Streaks and milestones.
 *
 * Deliberately modest. The brief asks for lightweight gamification and
 * explicitly rules out a drill leaderboard for the first version, and the
 * reason is sound: drills are personalised, so two candidates' numbers are
 * not comparable and ranking them would reward whoever got the easier
 * questions. Everything here is a candidate measured against themselves.
 *
 * Kept entirely apart from `user_ratings`. A drill cannot move a rating and a
 * rating cannot move a streak.
 */

export interface StreakState {
  currentStreak: number;
  longestStreak: number;
  lastCompletedDate: string | null;
}

/**
 * The streak after completing a drill on `day`.
 *
 * Idempotent in the only way that matters: completing a drill on a day
 * already recorded returns the state unchanged, so a retried request, a
 * second tab or a double-tapped last question cannot advance a streak twice.
 *
 * A missed day ends the streak when the next drill is completed, and does
 * nothing before that — nothing sweeps at midnight to break it, because a
 * candidate's streak is a property of their drills and not of a cron job.
 */
export function advanceStreak(state: StreakState, day: string): StreakState {
  if (state.lastCompletedDate === day) return state;

  const continues = state.lastCompletedDate === addDays(day, -1);
  const currentStreak = continues ? state.currentStreak + 1 : 1;
  return {
    currentStreak,
    longestStreak: Math.max(state.longestStreak, currentStreak),
    lastCompletedDate: day,
  };
}

/**
 * The streak as it should read today, for display.
 *
 * The stored `currentStreak` is the streak as of the last completed drill. A
 * candidate who finished yesterday and has not finished today is still on
 * that streak — today is not over. One who last finished three days ago is
 * not, and showing them "7 days" would be a lie the moment they looked.
 */
export function streakAsOf(state: StreakState, today: string): number {
  if (!state.lastCompletedDate) return 0;
  if (state.lastCompletedDate === today || state.lastCompletedDate === addDays(today, -1)) {
    return state.currentStreak;
  }
  return 0;
}

export interface AchievementDef {
  code: string;
  label: string;
  description: string;
  /** Emoji, matching how the dashboard's existing achievement row reads. */
  icon: string;
}

export interface AchievementContext {
  totalDrillsCompleted: number;
  totalQuestionsAttempted: number;
  currentStreak: number;
  longestStreak: number;
  conceptsMastered: number;
  /** Accuracy of the drill just completed, 0-100, or null outside completion. */
  lastDrillAccuracy: number | null;
  /** Whether the drill just completed had every question right. */
  perfectDrill: boolean;
  /** Mastered concepts per section, for the subject-specific badges. */
  masteredBySubject: Partial<Record<Subject, number>>;
}

/**
 * The milestones, and what earns each.
 *
 * A predicate per badge rather than a column per badge: adding one is an
 * entry in this list, and the unlocked set is a JSON map on the stats row —
 * so a new badge is awarded retroactively on the next completion to anybody
 * who already qualifies, with no backfill.
 */
export const ACHIEVEMENTS: (AchievementDef & { earned: (c: AchievementContext) => boolean })[] = [
  {
    code: "FIRST_DRILL",
    label: "First Drill",
    description: "Completed your first daily drill.",
    icon: "🎯",
    earned: (c) => c.totalDrillsCompleted >= 1,
  },
  {
    code: "STREAK_7",
    label: "7-Day Streak",
    description: "A drill a day for a week.",
    icon: "🔥",
    earned: (c) => c.longestStreak >= 7,
  },
  {
    code: "STREAK_30",
    label: "30-Day Streak",
    description: "A drill a day for a month.",
    icon: "🏔️",
    earned: (c) => c.longestStreak >= 30,
  },
  {
    code: "SOLVED_100",
    label: "100 Questions",
    description: "A hundred drill questions attempted.",
    icon: "💯",
    earned: (c) => c.totalQuestionsAttempted >= 100,
  },
  {
    code: "SOLVED_1000",
    label: "1,000 Questions",
    description: "A thousand drill questions attempted.",
    icon: "🏆",
    earned: (c) => c.totalQuestionsAttempted >= 1000,
  },
  {
    code: "PERFECT_DRILL",
    label: "Perfect Drill",
    description: "Every question in a drill, right.",
    icon: "⭐",
    earned: (c) => c.perfectDrill,
  },
  {
    code: "CONCEPTS_5",
    label: "Five Concepts Mastered",
    description: "Five concepts at 81 or above.",
    icon: "📚",
    earned: (c) => c.conceptsMastered >= 5,
  },
  {
    // Named for the section rather than the exam, so it means the same thing
    // whichever exam's Quant section earned it.
    code: "QUANT_MASTER",
    label: "Arithmetic Master",
    description: "Three quantitative concepts mastered.",
    icon: "🧮",
    earned: (c) => (c.masteredBySubject.QUANT ?? 0) + (c.masteredBySubject.QA ?? 0) >= 3,
  },
  {
    code: "REASONING_EXPERT",
    label: "Reasoning Expert",
    description: "Three reasoning concepts mastered.",
    icon: "🧩",
    earned: (c) => (c.masteredBySubject.REASONING ?? 0) + (c.masteredBySubject.DILR ?? 0) >= 3,
  },
  {
    code: "VERBAL_EXPERT",
    label: "Verbal Expert",
    description: "Three verbal concepts mastered.",
    icon: "✍️",
    earned: (c) => (c.masteredBySubject.ENGLISH ?? 0) + (c.masteredBySubject.VARC ?? 0) >= 3,
  },
];

export type UnlockedAchievements = Record<string, string>;

/**
 * Which badges are newly earned.
 *
 * Already-held badges are never re-awarded and never removed: a streak badge
 * earned in March is not taken back in April when the streak breaks, because
 * it records something that happened.
 */
export function newAchievements(
  held: UnlockedAchievements,
  context: AchievementContext,
  now: Date,
): UnlockedAchievements {
  const fresh: UnlockedAchievements = {};
  for (const a of ACHIEVEMENTS) {
    if (held[a.code]) continue;
    if (a.earned(context)) fresh[a.code] = now.toISOString();
  }
  return fresh;
}

/** The catalogue, for the achievements panel to render locked ones too. */
export function achievementCatalogue(): AchievementDef[] {
  return ACHIEVEMENTS.map(({ code, label, description, icon }) => ({ code, label, description, icon }));
}

/** The mastery score at which a concept counts as mastered, per the brief's bands. */
export const MASTERED_AT = 81;
