import prisma from "./prisma";
import redis from "./redis";

/**
 * The standings of a contest, read from whichever store actually holds them.
 *
 * The leaderboard has always lived in a Redis sorted set, written on submit.
 * That works while a contest is running and it is what the live board reads.
 * It is not the record of how a contest finished:
 *
 *   - A contest that nobody entered has no key at all, so every read of it
 *     came back as an empty array indistinguishable from an error.
 *   - A key that is evicted, or lost to a flush, takes the standings of a
 *     settled contest with it. `/result` reported `rank: null` and
 *     `totalParticipants: 0` to a candidate whose placing was sitting in
 *     Postgres the whole time.
 *
 * `rating_history` is the durable record: `computeContestRatings` writes one
 * row per eligible participant at settle time, carrying rank, field size and
 * the rating either side. For a finished contest that is the authority, and
 * this module prefers it. Redis remains the authority while the clock is
 * still running, which is the only time it is more current than Postgres.
 *
 * Nothing here reads an answer, a draft or a question. Standings are public
 * once a contest is over; the answer key is a separate endpoint with its own
 * embargo.
 */

export interface StandingEntry {
  rank: number;
  userId: string;
  name: string;
  /** Display rating now, for the tier colour — not the rating at the time. */
  rating: number;
  score: number;
  /** The rating this contest moved, or null while unsettled. */
  delta: number | null;
}

export interface Standings {
  entries: StandingEntry[];
  /** Participants who were actually ranked: submitted, and not a test run. */
  totalRanked: number;
  /** Everyone who registered, whether or not they sat it. */
  totalRegistered: number;
  /** True once rating rows exist — the contest has been closed out. */
  settled: boolean;
  /** Where the entries came from, so a caller can explain an empty list. */
  source: "settled" | "live" | "none";
}

/** Registrations, excluding admin test runs, which never reach a board. */
async function registeredCount(contestId: string): Promise<number> {
  return prisma.participation.count({ where: { contestId, isTest: false } });
}

/**
 * Settled standings from `rating_history`, ordered by the rank it recorded.
 *
 * Scores come from the participation rows rather than the rating table,
 * which does not store them — the ordering is still the settled one.
 */
async function fromSettled(contestId: string): Promise<StandingEntry[]> {
  const rows = await prisma.ratingHistory.findMany({
    where: { contestId },
    orderBy: { rank: "asc" },
    select: {
      userId: true, rank: true, oldRating: true, newRating: true,
      user: { select: { name: true, rating: true } },
    },
  });
  if (rows.length === 0) return [];

  const scores = await prisma.participation.findMany({
    where: { contestId, userId: { in: rows.map((r) => r.userId) } },
    select: { userId: true, score: true },
  });
  const scoreOf = new Map(scores.map((s) => [s.userId, Number(s.score)]));

  return rows.map((r) => ({
    rank: r.rank,
    userId: r.userId,
    name: r.user.name,
    rating: r.user.rating,
    score: scoreOf.get(r.userId) ?? 0,
    delta: r.newRating - r.oldRating,
  }));
}

/**
 * The live board, from Redis.
 *
 * The sorted set holds a composite key — `score * 1e10 - submittedAt` — which
 * orders correctly but is not a score, so the numbers come from Postgres and
 * only the ordering comes from Redis.
 */
async function fromLive(contestId: string, limit: number): Promise<StandingEntry[]> {
  const raw = await redis.zrevrange(`contest:${contestId}:leaderboard`, 0, limit - 1);
  if (raw.length === 0) return [];

  const [users, scores] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: raw } }, select: { id: true, name: true, rating: true } }),
    prisma.participation.findMany({
      where: { contestId, userId: { in: raw } },
      select: { userId: true, score: true },
    }),
  ]);
  const userOf = new Map(users.map((u) => [u.id, u]));
  const scoreOf = new Map(scores.map((s) => [s.userId, Number(s.score)]));

  return raw.map((userId, i) => ({
    rank: i + 1,
    userId,
    name: userOf.get(userId)?.name ?? "Unknown",
    rating: userOf.get(userId)?.rating ?? 0,
    score: scoreOf.get(userId) ?? 0,
    // Nothing has settled yet, so there is no delta to report — and guessing
    // one mid-contest would be a number that changes under the reader.
    delta: null,
  }));
}

/**
 * Standings for one contest.
 *
 * Settled rows win when they exist; otherwise the live board; otherwise an
 * empty list that says so through `source` rather than through its length,
 * so a caller can tell "nobody entered" from "nothing loaded".
 */
export async function contestStandings(
  contestId: string,
  limit = 200,
): Promise<Standings> {
  const [settledEntries, totalRegistered] = await Promise.all([
    fromSettled(contestId),
    registeredCount(contestId),
  ]);

  if (settledEntries.length > 0) {
    return {
      entries: settledEntries.slice(0, limit),
      totalRanked: settledEntries.length,
      totalRegistered,
      settled: true,
      source: "settled",
    };
  }

  const live = await fromLive(contestId, limit);
  return {
    entries: live,
    totalRanked: live.length,
    totalRegistered,
    settled: false,
    source: live.length > 0 ? "live" : "none",
  };
}

/**
 * One candidate's settled placing, or null when the contest has not settled
 * with them in it. Used where Redis was the only source and a lost key read
 * as "no rank" rather than as a lost key.
 */
export async function settledPlacing(
  contestId: string,
  userId: string,
): Promise<{ rank: number; totalParticipants: number } | null> {
  const row = await prisma.ratingHistory.findUnique({
    where: { userId_contestId: { userId, contestId } },
    select: { rank: true, totalParticipants: true },
  });
  return row ?? null;
}
