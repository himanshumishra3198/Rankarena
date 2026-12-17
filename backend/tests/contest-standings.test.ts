/// <reference types="node" />
/**
 * Standings of a finished contest are public, and they come from Postgres.
 *
 * Two defects sit behind these.
 *
 * "View standings" pointed at `/result`, which is a personal result and an
 * answer key: it refuses anyone who has not submitted. Opening a contest you
 * skipped — or one nobody entered — answered "Not submitted yet" and stopped.
 *
 * And the leaderboard lived only in a Redis sorted set written on submit.
 * That is the live board, not the record of how a contest finished: a key
 * that is evicted takes the standings with it, and `/result` then reported
 * `rank: null` and `totalParticipants: 0` to a candidate whose placing was in
 * `rating_history` the whole time. A contest nobody entered has no key at
 * all, which read as an empty board rather than as an empty contest.
 *
 * These exercise the Postgres path directly: nothing here writes to Redis, so
 * every contest below is in exactly the state a contest with a lost key is.
 *
 *   npm test          (backend/)
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import prisma from "../src/lib/prisma";
import redis from "../src/lib/redis";
import { contestStandings, settledPlacing } from "../src/lib/contestStandings";

const MARKER = `standings-test-${randomUUID()}`;
const contestIds: string[] = [];
const userIds: string[] = [];

async function makeUser(name: string, rating: number) {
  const u = await prisma.user.create({
    data: { email: `${MARKER}-${name}@example.invalid`, name: `${MARKER} ${name}`, rating, emailVerified: true },
    select: { id: true },
  });
  userIds.push(u.id);
  return u.id;
}

/** A contest that finished an hour ago. */
async function makeContest(title: string) {
  const c = await prisma.contest.create({
    data: {
      title: `${MARKER} ${title}`,
      startTime: new Date(Date.now() - 3 * 3_600_000),
      durationMinutes: 60,
      status: "ENDED",
    },
    select: { id: true },
  });
  contestIds.push(c.id);
  return c.id;
}

const register = (userId: string, contestId: string, submitted: boolean, score = 0, isTest = false) =>
  prisma.participation.create({
    data: {
      userId, contestId, isTest, score,
      submittedAt: submitted ? new Date(Date.now() - 2 * 3_600_000) : null,
    },
  });

const settle = (contestId: string, rows: { userId: string; rank: number; field: number; from: number; to: number }[]) =>
  prisma.ratingHistory.createMany({
    data: rows.map(r => ({
      userId: r.userId, contestId, exam: "SSC_CGL" as const,
      oldRating: r.from, newRating: r.to, rank: r.rank, totalParticipants: r.field,
    })),
  });

let winner = "";
let runnerUp = "";
let absentee = "";

describe("contest standings", () => {
  before(async () => {
    assert.ok(process.env.DATABASE_URL);
    winner = await makeUser("winner", 1550);
    runnerUp = await makeUser("runner", 1400);
    absentee = await makeUser("absentee", 1500);
  });

  after(async () => {
    await prisma.ratingHistory.deleteMany({ where: { contestId: { in: contestIds } } });
    await prisma.participation.deleteMany({ where: { contestId: { in: contestIds } } });
    await prisma.contest.deleteMany({ where: { id: { in: contestIds } } });
    await prisma.ratingHistory.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.participation.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
    await redis.quit();
  });

  it("reads a settled contest out of Postgres, with no Redis key present", async () => {
    const id = await makeContest("settled");
    await register(winner, id, true, 55);
    await register(runnerUp, id, true, 42);
    await settle(id, [
      { userId: winner, rank: 1, field: 2, from: 1500, to: 1550 },
      { userId: runnerUp, rank: 2, field: 2, from: 1450, to: 1400 },
    ]);

    // Exactly the state of a contest whose cached board has gone.
    assert.equal(await redis.zcard(`contest:${id}:leaderboard`), 0);

    const s = await contestStandings(id);
    assert.equal(s.source, "settled");
    assert.equal(s.settled, true);
    assert.equal(s.totalRanked, 2);
    assert.deepEqual(s.entries.map(e => e.rank), [1, 2]);
    assert.equal(s.entries[0].userId, winner);
    assert.equal(s.entries[0].score, 55);
    assert.equal(s.entries[0].delta, 50);
    assert.equal(s.entries[1].delta, -50);
  });

  it("separates registrations from ranked finishers", async () => {
    const id = await makeContest("absentee");
    await register(winner, id, true, 61);
    await register(absentee, id, false);
    await settle(id, [{ userId: winner, rank: 1, field: 1, from: 1550, to: 1550 }]);

    const s = await contestStandings(id);
    assert.equal(s.totalRanked, 1, "only the submission is ranked");
    assert.equal(s.totalRegistered, 2, "both registrations are counted");
  });

  it("reports a zero delta as zero rather than as absent", async () => {
    // A one-person field moves nobody's rating, and null would read as
    // "unsettled" on a contest that has settled.
    const id = await makeContest("solo");
    await register(winner, id, true, 18);
    await settle(id, [{ userId: winner, rank: 1, field: 1, from: 1500, to: 1500 }]);

    const s = await contestStandings(id);
    assert.equal(s.entries[0].delta, 0);
    assert.notEqual(s.entries[0].delta, null);
  });

  it("says a contest nobody entered is empty, not that it failed", async () => {
    const id = await makeContest("deserted");

    const s = await contestStandings(id);
    assert.deepEqual(s.entries, []);
    assert.equal(s.totalRanked, 0);
    assert.equal(s.totalRegistered, 0);
    assert.equal(s.settled, false);
    // `source` is what tells the caller which nothing this is.
    assert.equal(s.source, "none");
  });

  it("distinguishes nobody-registered from nobody-submitted", async () => {
    const id = await makeContest("nosubmits");
    await register(absentee, id, false);

    const s = await contestStandings(id);
    assert.equal(s.totalRanked, 0);
    assert.equal(s.totalRegistered, 1);
    assert.equal(s.source, "none");
  });

  it("leaves admin test runs out of the registered count", async () => {
    const id = await makeContest("testrun");
    const admin = await makeUser("admin", 1500);
    await register(winner, id, true, 30);
    await register(admin, id, true, 99, true);
    await settle(id, [{ userId: winner, rank: 1, field: 1, from: 1500, to: 1500 }]);

    const s = await contestStandings(id);
    assert.equal(s.totalRegistered, 1, "a test run is not a registration");
    assert.equal(s.totalRanked, 1);
    assert.ok(!s.entries.some(e => e.userId === admin));
  });

  it("never returns an answer, a draft or a question", async () => {
    const id = await makeContest("noleak");
    await register(winner, id, true, 55);
    await settle(id, [{ userId: winner, rank: 1, field: 1, from: 1500, to: 1500 }]);

    const s = await contestStandings(id);
    const keys = Object.keys(s.entries[0]).sort();
    assert.deepEqual(keys, ["delta", "name", "rank", "rating", "score", "userId"]);
  });

  it("limits how many placings it returns", async () => {
    const id = await makeContest("capped");
    await register(winner, id, true, 55);
    await register(runnerUp, id, true, 42);
    await settle(id, [
      { userId: winner, rank: 1, field: 2, from: 1500, to: 1550 },
      { userId: runnerUp, rank: 2, field: 2, from: 1450, to: 1400 },
    ]);

    const s = await contestStandings(id, 1);
    assert.equal(s.entries.length, 1);
    // The cap is on the page, not on the count.
    assert.equal(s.totalRanked, 2);
  });

  // In the same suite as the standings: the cleanup below drops the shared
  // users, and a second top-level describe runs after it.
  it("settledPlacing recovers a placing that Redis no longer has", async () => {
    const id = await makeContest("placing");
    await register(runnerUp, id, true, 42);
    await settle(id, [{ userId: runnerUp, rank: 2, field: 7, from: 1450, to: 1400 }]);

    assert.equal(await redis.zcard(`contest:${id}:leaderboard`), 0);
    const p = await settledPlacing(id, runnerUp);
    assert.deepEqual(p, { rank: 2, totalParticipants: 7 });
  });

  it("settledPlacing is null for somebody the contest never settled with", async () => {
    const id = await makeContest("notmine");
    await register(winner, id, true, 10);
    await settle(id, [{ userId: winner, rank: 1, field: 1, from: 1500, to: 1500 }]);

    assert.equal(await settledPlacing(id, absentee), null);
  });
});
