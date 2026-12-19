import { Router, Response } from "express";
import prisma from "../lib/prisma";
import { Prisma } from "../generated/prisma/client";
import { authenticate, AuthRequest } from "../middleware/auth";
import { parseExam } from "../lib/exams";
import { eligibleSql, eligibleWhere, parsePeriod, periodStart, placingFor } from "../lib/ladder";

const router = Router();

// User's current rating + history
router.get("/users/:id/rating", authenticate, async (req: AuthRequest, res: Response) => {
  const id = req.params.id as string;
  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, name: true, rating: true },
  });
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const history = await prisma.ratingHistory.findMany({
    where: { userId: id },
    orderBy: { createdAt: "asc" },
    select: {
      oldRating: true,
      newRating: true,
      rank: true,
      totalParticipants: true,
      createdAt: true,
      contest: { select: { id: true, title: true } },
    },
  });

  res.json({ ...user, history });
});

// Global rating leaderboard — ?period=week|month|all (default: all)
/**
 * The ranking, paginated.
 *
 * Rank comes from a window function rather than the row's position in the
 * page, which is what makes search work: looking somebody up has to report
 * where they sit in the whole field, not where they landed in a filtered
 * list of one. RANK() also settles ties the same way everywhere — equal
 * ratings share a place and the next rank skips — so the frontend never has
 * to invent a tie-break of its own.
 *
 * `offset` is accepted alongside `page` so a caller can ask for a window
 * around a known rank ("the six people nearest me") without arithmetic on
 * page boundaries.
 */
router.get("/leaderboard", async (req, res: Response) => {
  const period = parsePeriod(req.query.period);
  const since = periodStart(period);

  const limit = Math.min(Math.max(Number(req.query.limit) || 25, 1), 100);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const offset = req.query.offset !== undefined
    ? Math.max(Number(req.query.offset) || 0, 0)
    : (page - 1) * limit;

  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 60) : "";
  const minRating = Number(req.query.minRating) || 0;

  // Which ladder. Defaulted rather than required, so a client that predates
  // CAT keeps getting the SSC board it has always got, with the same people
  // in the same order.
  const exam = parseExam(req.query.exam);

  /* Who is on the ladder.
     Holding a `user_ratings` row is not enough: the per-exam migration
     backfilled one for every account from `users.rating`, so 28 of the 34
     SSC rows were seeded 1500s belonging to people who had never sat a
     contest. A rating is earned in a settled contest, and `rating_history`
     is the record of that. The same predicate carries the period window, so
     a weekly board is the people rated inside the week. */
  const eligible = eligibleSql(exam, since);
  const searchFilter = q ? Prisma.sql`AND r.name ILIKE ${"%" + q + "%"}` : Prisma.empty;
  const ratingFilter = minRating > 0 ? Prisma.sql`AND r.rating >= ${minRating}` : Prisma.empty;
  const changeWindow = since
    ? Prisma.sql`AND rh.created_at >= ${since}`
    : Prisma.empty;

  const ranked = Prisma.sql`
    WITH base AS (
      SELECT u.id, u.name, ur.rating
      FROM users u
      JOIN user_ratings ur ON ur.user_id = u.id AND ur.exam = ${exam}::"Exam"
      WHERE u.role = 'STUDENT' AND ${eligible}
    ),
    ranked AS (
      SELECT b.*, RANK() OVER (ORDER BY b.rating DESC) AS rank FROM base b
    )
  `;

  const [rows, totals] = await Promise.all([
    prisma.$queryRaw<{
      id: string; name: string; rating: number; rank: bigint;
      contests: number; best_rank: number | null;
      period_change: number | null; last_change: number | null;
    }[]>`
      ${ranked}
      SELECT r.id, r.name, r.rating, r.rank,
        (SELECT COUNT(*) FROM rating_history rh
          WHERE rh.user_id = r.id AND rh.exam = ${exam}::"Exam")::int AS contests,
        (SELECT MIN(rh.rank) FROM rating_history rh
          WHERE rh.user_id = r.id AND rh.exam = ${exam}::"Exam")::int AS best_rank,
        (SELECT COALESCE(SUM(rh.new_rating - rh.old_rating), 0)
           FROM rating_history rh
          WHERE rh.user_id = r.id AND rh.exam = ${exam}::"Exam" ${changeWindow})::int AS period_change,
        -- The most recent settled contest on this ladder, whatever the
        -- window: "what did your last contest do" is a different question
        -- from "what did this month do", and one column was answering both.
        (SELECT (rh.new_rating - rh.old_rating)
           FROM rating_history rh
          WHERE rh.user_id = r.id AND rh.exam = ${exam}::"Exam"
          ORDER BY rh.created_at DESC LIMIT 1)::int AS last_change
      FROM ranked r
      WHERE TRUE ${searchFilter} ${ratingFilter}
      ORDER BY r.rank ASC, r.name ASC
      LIMIT ${limit} OFFSET ${offset}
    `,
    prisma.$queryRaw<{ matched: bigint; ranked_total: bigint }[]>`
      ${ranked}
      SELECT
        (SELECT COUNT(*) FROM ranked r WHERE TRUE ${searchFilter} ${ratingFilter})::bigint AS matched,
        (SELECT COUNT(*) FROM ranked)::bigint AS ranked_total
    `,
  ]);

  const matched = Number(totals[0]?.matched ?? 0);
  const rankedTotal = Number(totals[0]?.ranked_total ?? 0);

  res.json({
    entries: rows.map((r) => ({
      rank: Number(r.rank),
      id: r.id,
      name: r.name,
      rating: r.rating,
      /* Two deltas, named. One column called "Change" was showing the sum
         over the whole window — a lifetime total on the Overall board — next
         to a personal card showing the last contest's delta. On the audited
         account those were −100 and −50: both right, neither labelled. */
      lastChange: r.last_change,
      periodChange: since ? r.period_change : null,
      contests: r.contests,
      bestRank: r.best_rank,
    })),
    total: matched,
    rankedTotal,
    page, pageSize: limit, offset,
    pageCount: Math.max(Math.ceil(matched / limit), 1),
    exam, period,
  });
});

/**
 * How many rated students sit in each tier.
 *
 * The bands are the ones in the client's tiers.ts, passed in by the caller
 * so there is still only one place that defines them. Anything that does not
 * parse is ignored rather than silently bucketed somewhere wrong.
 */
router.get("/distribution", async (req, res: Response) => {
  const raw = typeof req.query.bands === "string" ? req.query.bands : "";
  const bands = raw
    .split(",")
    .map((b) => b.split(":").map(Number))
    .filter((p) => p.length === 2 && p.every((n) => Number.isFinite(n)))
    .map(([min, max]) => ({ min, max }));

  if (bands.length === 0) {
    res.status(400).json({ error: "bands is required, as min:max pairs" });
    return;
  }

  // Counted over the same population the table ranks, on the same ladder and
  // in the same window. Counting every `user_ratings` row drew a histogram
  // with a 28-high spike at 1500 made entirely of seeded accounts that are
  // not on the board.
  const exam = parseExam(req.query.exam);
  const period = parsePeriod(req.query.period);
  const since = periodStart(period);
  const eligible = eligibleWhere(exam, since);

  const counts = await Promise.all(
    bands.map((b) =>
      prisma.user.count({
        where: { ...eligible, examRatings: { some: { exam, rating: { gte: b.min, lt: b.max } } } },
      }),
    ),
  );
  const total = await prisma.user.count({ where: eligible });

  res.json({ total, exam, period, buckets: bands.map((b, i) => ({ ...b, count: counts[i] })) });
});

/**
 * Where the authenticated caller sits on a ladder.
 *
 * The one source for the personal strip and for Find my rank, so neither can
 * disagree with the table. The card used to read `stats.globalRank` — a
 * whole-platform placing over `users.rating`, which on production said
 * "#38 of 38" beside a table of 34, and reported an SSC position while CAT
 * was selected.
 *
 * Resolution is by authenticated id. Two accounts on production share a
 * display name, so a lookup by name could hand one of them the other's rank.
 */
router.get("/leaderboard/me", authenticate, async (req: AuthRequest, res: Response) => {
  const exam = parseExam(req.query.exam);
  const period = parsePeriod(req.query.period);
  const pageSize = Math.min(Math.max(Number(req.query.limit) || 25, 1), 100);

  const placing = await placingFor(req.user!.id, exam, period);

  res.json({
    exam, period,
    ...placing,
    // The page the table has to be on for their row to be visible, so the
    // client jumps rather than guessing from a stale rank.
    page: placing.rank ? Math.ceil(placing.rank / pageSize) : null,
    pageSize,
  });
});

export default router;
