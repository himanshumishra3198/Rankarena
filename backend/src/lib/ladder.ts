import { Prisma } from "../generated/prisma/client";
import prisma from "./prisma";
import type { Exam } from "../generated/prisma/enums";

/**
 * Who is on a ladder, and where.
 *
 * One definition, because the leaderboard had three. The table ranked
 * everyone holding a `user_ratings` row for the exam; the personal card read
 * `stats.globalRank`, a whole-platform placing over `users.rating`; and the
 * tier histogram counted a third population. On production that was 34, 38
 * and 34 — all computed correctly, all answering different questions, shown
 * side by side without labels.
 *
 * The population itself was wrong too. `user_ratings` was backfilled from
 * every account by the per-exam migration, whose own comment says it
 * included "candidates still on the default 1500 who have never sat a
 * contest, so that the leaderboard's population is unchanged". Twenty-eight
 * of the thirty-four SSC rows had never been rated: a seed value listed as
 * an earned one. A rating is earned by being in a settled contest, and
 * `rating_history` is the record of that, so a row there is what puts
 * somebody on the ladder.
 *
 * Nothing here writes. `user_ratings` keeps its seeded rows, every rating
 * and every completed standing is untouched — this decides who is *listed*,
 * not what anybody's rating is.
 */

export type Period = "all" | "week" | "month";

export function parsePeriod(v: unknown): Period {
  return v === "week" || v === "month" ? v : "all";
}

/** The start of the window, or null for all time. */
export function periodStart(period: Period, now = Date.now()): Date | null {
  if (period === "week") return new Date(now - 7 * 86_400_000);
  if (period === "month") return new Date(now - 30 * 86_400_000);
  return null;
}

/**
 * The eligibility predicate, as SQL.
 *
 * Doubles as the period filter: a weekly board is the people who were rated
 * inside the week, which is the same EXISTS with a narrower window. Written
 * once so the rows, the total, the self lookup and the histogram cannot
 * describe different fields.
 *
 * Expects the users table aliased `u`.
 */
export function eligibleSql(exam: Exam, since: Date | null): Prisma.Sql {
  const window = since ? Prisma.sql`AND rh.created_at >= ${since}` : Prisma.empty;
  return Prisma.sql`EXISTS (
    SELECT 1 FROM rating_history rh
     WHERE rh.user_id = u.id AND rh.exam = ${exam}::"Exam" ${window})`;
}

/** The same predicate for Prisma's query builder, where raw SQL is overkill. */
export function eligibleWhere(exam: Exam, since: Date | null) {
  return {
    role: "STUDENT" as const,
    ratingHistory: {
      some: { exam, ...(since ? { createdAt: { gte: since } } : {}) },
    },
  };
}

export interface Placing {
  /** False when this candidate has never been rated on this ladder. */
  rated: boolean;
  /** Competition rank — ties share a place and the next rank skips. */
  rank: number | null;
  /** Everybody eligible on this ladder, in this window. */
  total: number;
  rating: number | null;
  /** Rated contests on this ladder, over the whole of their history. */
  contests: number;
}

/**
 * One candidate's canonical placing, by id.
 *
 * This is what "Find my rank" resolves against and what the personal strip
 * shows, so neither can drift from the table: the rank is the count of
 * eligible candidates rated strictly above them, plus one — which is
 * `RANK()` stated the other way round, and therefore the same number the
 * table prints beside their name.
 *
 * Never falls back to a display name. Two accounts share a display name on
 * production, and a lookup by name would hand one of them the other's rank.
 */
export async function placingFor(
  userId: string,
  exam: Exam,
  period: Period = "all",
): Promise<Placing> {
  const since = periodStart(period);

  const [row, total] = await Promise.all([
    prisma.userRating.findUnique({
      where: { userId_exam: { userId, exam } },
      select: { rating: true },
    }),
    prisma.user.count({ where: eligibleWhere(exam, since) }),
  ]);

  const contests = await prisma.ratingHistory.count({ where: { userId, exam } });
  // Eligibility is the whole question: a seeded `user_ratings` row is not a
  // placing, and neither is a rating earned outside the chosen window.
  const eligible = since
    ? (await prisma.ratingHistory.count({ where: { userId, exam, createdAt: { gte: since } } })) > 0
    : contests > 0;

  if (!row || !eligible) {
    return { rated: false, rank: null, total, rating: row?.rating ?? null, contests };
  }

  const above = await prisma.user.count({
    where: { ...eligibleWhere(exam, since), examRatings: { some: { exam, rating: { gt: row.rating } } } },
  });

  return { rated: true, rank: above + 1, total, rating: row.rating, contests };
}
