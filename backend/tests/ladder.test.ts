/// <reference types="node" />
/**
 * Who is on a ladder, and where — pinned.
 *
 * The leaderboard carried three populations at once. The table ranked
 * everyone holding a `user_ratings` row for the exam; the personal card read
 * a whole-platform placing over `users.rating`; the histogram counted a
 * third. On production that read 34, 38 and 34.
 *
 * The population itself was wrong too: the per-exam migration backfilled a
 * `user_ratings` row from every account, so 28 of the 34 SSC rows were
 * seeded 1500s belonging to people who had never sat a contest — a default
 * presented as an earned rating.
 *
 * These assert the one definition: a rating is earned in a settled contest,
 * `rating_history` is the record of that, and a row there is what puts
 * somebody on the ladder. Nothing here writes to a real account.
 *
 *   npm test          (backend/)
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import prisma from "../src/lib/prisma";
import redis from "../src/lib/redis";
import { eligibleWhere, parsePeriod, periodStart, placingFor } from "../src/lib/ladder";

const MARKER = `ladder-test-${randomUUID()}`;
const userIds: string[] = [];
const contestIds: string[] = [];
const DAY = 86_400_000;

async function makeContest(exam: "SSC_CGL" | "CAT") {
  const c = await prisma.contest.create({
    data: {
      title: `${MARKER} ${exam}`,
      startTime: new Date(Date.now() - 20 * DAY),
      durationMinutes: 60, status: "ENDED", exam,
    },
    select: { id: true },
  });
  contestIds.push(c.id);
  return c.id;
}

/** An account holding a rating on a ladder, with or without the history. */
async function candidate(
  label: string, exam: "SSC_CGL" | "CAT", rating: number,
  opts: { contestId?: string; agoDays?: number } = {},
) {
  const u = await prisma.user.create({
    data: { email: `${MARKER}-${label}@example.invalid`, name: `${MARKER} ${label}`, emailVerified: true, rating },
    select: { id: true },
  });
  userIds.push(u.id);
  await prisma.userRating.create({ data: { userId: u.id, exam, rating } });
  if (opts.contestId) {
    await prisma.ratingHistory.create({
      data: {
        userId: u.id, contestId: opts.contestId, exam,
        oldRating: rating + 50, newRating: rating, rank: 1, totalParticipants: 2,
        createdAt: new Date(Date.now() - (opts.agoDays ?? 10) * DAY),
      },
    });
  }
  return u.id;
}

let ssc = "";
let cat = "";
let rated1600 = "";
let ratedTieA = "";
let ratedTieB = "";
let seeded = "";
let recent = "";

describe("ladder eligibility and placing", () => {
  before(async () => {
    assert.ok(process.env.DATABASE_URL);
    ssc = await makeContest("SSC_CGL");
    cat = await makeContest("CAT");

    /* Ratings well above anything else in the database, because `placingFor`
       ranks against the whole ladder by design — that is the point of it.
       Putting these accounts at the top makes the absolute ranks below
       deterministic without the test needing a database to itself. */
    rated1600 = await candidate("top", "SSC_CGL", 9000, { contestId: ssc });
    ratedTieA = await candidate("tieA", "SSC_CGL", 8500, { contestId: ssc });
    ratedTieB = await candidate("tieB", "SSC_CGL", 8500, { contestId: ssc });
    // A `user_ratings` row and no history: exactly what the migration left.
    seeded = await candidate("seeded", "SSC_CGL", 8500);
    // Rated inside the last week, so the weekly board is not empty.
    recent = await candidate("recent", "SSC_CGL", 8000, { contestId: ssc, agoDays: 2 });
  });

  after(async () => {
    await prisma.ratingHistory.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.participation.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.userRating.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.contest.deleteMany({ where: { id: { in: contestIds } } });
    await prisma.$disconnect();
    await redis.quit();
  });

  const ours = (exam: "SSC_CGL" | "CAT", since: Date | null) => ({
    ...eligibleWhere(exam, since),
    id: { in: userIds },
  });

  it("a seeded rating is not a place on the ladder", async () => {
    const listed = await prisma.user.findMany({ where: ours("SSC_CGL", null), select: { id: true } });
    const ids = listed.map(u => u.id);
    assert.ok(!ids.includes(seeded), "an account with no rated contest must not be listed");
    assert.equal(ids.length, 4, "the four rated accounts, and only those");
  });

  it("reports the seeded account as unrated rather than ranking it", async () => {
    const p = await placingFor(seeded, "SSC_CGL");
    assert.equal(p.rated, false);
    assert.equal(p.rank, null);
    assert.equal(p.contests, 0);
    // The rating is still reported — it exists, it just was not earned.
    assert.equal(p.rating, 8500);
  });

  it("ranks by competition rules: ties share a place and the next skips", async () => {
    const a = await placingFor(ratedTieA, "SSC_CGL");
    const b = await placingFor(ratedTieB, "SSC_CGL");
    assert.equal(a.rank, b.rank, "equal ratings share a rank");
    const below = await placingFor(recent, "SSC_CGL");
    assert.equal(below.rank! - a.rank!, 2, "the rank after a two-way tie skips one");
  });

  it("gives the same denominator to everybody on the ladder", async () => {
    const top = await placingFor(rated1600, "SSC_CGL");
    const low = await placingFor(recent, "SSC_CGL");
    assert.equal(top.total, low.total, "one denominator for the whole ladder");
    assert.equal(top.rank, 1, "the highest rating on the ladder is first");
  });

  it("keeps the two examinations apart", async () => {
    const onCat = await placingFor(rated1600, "CAT");
    assert.equal(onCat.rated, false, "an SSC rating is not a CAT placing");
    assert.equal(onCat.rank, null);
    assert.equal(onCat.rating, null, "and there is no CAT rating to report");
  });

  it("narrows to the people rated inside a period", async () => {
    const week = await prisma.user.findMany({
      where: ours("SSC_CGL", periodStart("week")), select: { id: true },
    });
    assert.deepEqual(week.map(u => u.id), [recent], "only the account rated this week");
  });

  it("reports no place in a period the candidate sat out, without losing their rating", async () => {
    const p = await placingFor(rated1600, "SSC_CGL", "week");
    assert.equal(p.rated, false);
    assert.equal(p.rank, null);
    assert.equal(p.rating, 9000, "their rating is unchanged; only their eligibility this week is not");
  });

  it("counts a month-long window separately from a week", async () => {
    const month = await prisma.user.count({ where: ours("SSC_CGL", periodStart("month")) });
    const week = await prisma.user.count({ where: ours("SSC_CGL", periodStart("week")) });
    assert.equal(month, 4);
    assert.equal(week, 1);
  });

  it("never writes — the seeded rating row survives untouched", async () => {
    const row = await prisma.userRating.findUnique({
      where: { userId_exam: { userId: seeded, exam: "SSC_CGL" } },
      select: { rating: true },
    });
    assert.equal(row?.rating, 8500, "excluding somebody from a listing must not change their record");
  });
});

describe("parsePeriod", () => {
  it("accepts only the three real windows", () => {
    assert.equal(parsePeriod("week"), "week");
    assert.equal(parsePeriod("month"), "month");
    assert.equal(parsePeriod("all"), "all");
    assert.equal(parsePeriod("year"), "all");
    assert.equal(parsePeriod(undefined), "all");
  });

  it("maps each window to a real boundary", () => {
    const now = Date.UTC(2026, 11, 17, 12, 0, 0);
    assert.equal(periodStart("all", now), null);
    assert.equal(periodStart("week", now)!.getTime(), now - 7 * DAY);
    assert.equal(periodStart("month", now)!.getTime(), now - 30 * DAY);
  });
});
