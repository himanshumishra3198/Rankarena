/**
 * Calibration against a real database.
 *
 * The pure tests in `difficulty.test.ts` cover the maths. What they cannot
 * cover is the part that actually decides what candidates are asked: whether
 * the job finds every attempt, counts each one once, re-marks a paper the way
 * the paper was marked, and leaves an admin's judgement alone.
 *
 * Every pass here is scoped to this fixture's own questions. The bank is
 * shared with the other suites, and a job that rewrote their difficulties
 * would make their failures impossible to read.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import prisma from "../src/lib/prisma";
import redis from "../src/lib/redis";
import {
  calibrateDifficulty,
  gatherEvidence,
  seedHeuristicDifficulty,
} from "../src/lib/drills/calibrateDifficulty";
import { bustDrillPool } from "../src/lib/drills/pool";
import { istDay } from "../src/lib/drills/day";

const MARKER = `difficulty-${randomUUID()}`;

/** The fixture's questions, by the role each one plays. */
const Q: Record<string, string> = {};
let contestId = "";
let mockTestId = "";
const userIds: string[] = [];

async function makeQuestion(
  key: string,
  over: Partial<{
    difficulty: "EASY" | "MEDIUM" | "HARD";
    difficultySource: "IMPORTED" | "HEURISTIC" | "CALIBRATED" | "ADMIN";
    questionType: "STANDARD" | "MSQ" | "TITA";
    answerConfig: unknown;
    correctOption: string | null;
    subject: "QUANT" | "REASONING" | "ENGLISH" | "GK";
    topic: string | null;
    text: string;
  }> = {},
) {
  const q = await prisma.question.create({
    data: {
      text: over.text ?? `${MARKER} ${key}`,
      optionA: "alpha",
      optionB: "beta",
      optionC: "gamma",
      optionD: "delta",
      correctOption: over.correctOption === undefined ? "B" : over.correctOption,
      ...(over.answerConfig !== undefined ? { answerConfig: over.answerConfig as never } : {}),
      questionType: over.questionType ?? "STANDARD",
      exam: "SSC_CGL",
      subject: over.subject ?? "QUANT",
      topic: over.topic === undefined ? "Percentage" : over.topic,
      difficulty: over.difficulty ?? "MEDIUM",
      ...(over.difficultySource ? { difficultySource: over.difficultySource } : {}),
    },
    select: { id: true },
  });
  Q[key] = q.id;
  return q.id;
}

async function user(): Promise<string> {
  const u = await prisma.user.create({
    data: { name: "Cal", email: `${MARKER}-${userIds.length}@example.invalid` },
    select: { id: true },
  });
  userIds.push(u.id);
  return u.id;
}

/** n submitted mock attempts, each answering the given map. */
async function sitMock(answers: Record<string, string>, times: Record<string, number> = {}) {
  await prisma.mockAttempt.create({
    data: {
      userId: await user(),
      mockTestId,
      answers,
      timeSpent: times,
      submittedAt: new Date(),
      score: 0,
    },
  });
}

async function sitContest(answers: Record<string, string>) {
  await prisma.participation.create({
    data: { userId: await user(), contestId, answers, submittedAt: new Date(), score: 0 },
  });
}

const ids = () => Object.values(Q);

describe("difficulty calibration", () => {
  before(async () => {
    assert.ok(process.env.DATABASE_URL);

    await makeQuestion("easy"); // will measure as easy
    await makeQuestion("hard"); // will measure as hard
    await makeQuestion("thin"); // two attempts, not enough to say anything
    await makeQuestion("boundary"); // lands exactly on a threshold
    await makeQuestion("adminSet", { difficulty: "EASY", difficultySource: "ADMIN" });
    await makeQuestion("skipped"); // answered rarely, walked past often
    await makeQuestion("msq", {
      questionType: "MSQ",
      correctOption: null,
      answerConfig: { correct: ["A", "C"], partial: false },
    });

    const contest = await prisma.contest.create({
      data: {
        title: `${MARKER} contest`,
        startTime: new Date(Date.now() - 7 * 86_400_000),
        durationMinutes: 60,
        status: "ENDED",
        exam: "SSC_CGL",
      },
      select: { id: true },
    });
    contestId = contest.id;

    const mock = await prisma.mockTest.create({
      data: {
        title: `${MARKER} mock`,
        durationMinutes: 60,
        exam: "SSC_CGL",
        subject: "QUANT",
        isPublished: true,
      },
      select: { id: true },
    });
    mockTestId = mock.id;
  });

  after(async () => {
    await prisma.participation.deleteMany({ where: { contestId } });
    await prisma.mockAttempt.deleteMany({ where: { mockTestId } });
    await prisma.contest.deleteMany({ where: { id: contestId } });
    await prisma.mockTest.deleteMany({ where: { id: mockTestId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.questionStats.deleteMany({ where: { questionId: { in: ids() } } });
    await prisma.question.deleteMany({ where: { id: { in: ids() } } });
    await bustDrillPool();
    await prisma.$disconnect();
    await redis.quit().catch(() => {});
  });

  describe("gathering the evidence", () => {
    it("counts mock and contest attempts against the same question", async () => {
      // Six right in a mock, four wrong in a contest. One question, ten
      // attempts, from two different kinds of paper.
      for (let i = 0; i < 6; i++) await sitMock({ [Q.easy]: "B" }, { [Q.easy]: 30 });
      for (let i = 0; i < 4; i++) await sitContest({ [Q.easy]: "C" });

      const tallies = await gatherEvidence();
      const t = tallies.get(Q.easy);
      assert.ok(t, "the question should appear in the tallies");
      assert.equal(t.correct, 6);
      assert.equal(t.wrong, 4);
      assert.equal(t.skipped, 0);
    });

    it("re-marks a multiple-select answer the way the paper marked it", async () => {
      // The key is A and C together. Only the full set is right, because
      // `partial` is off — exactly as the submission scored it on the day.
      await sitMock({ [Q.msq]: ["A", "C"] as never });
      await sitMock({ [Q.msq]: ["A"] as never });
      await sitMock({ [Q.msq]: ["A", "B", "C"] as never });

      const t = (await gatherEvidence()).get(Q.msq);
      assert.equal(t?.correct, 1);
      assert.equal(t?.wrong, 2);
    });

    it("counts a blank answer as a skip, not as a wrong answer", async () => {
      await sitMock({ [Q.skipped]: "" });
      await sitMock({ [Q.skipped]: "" });
      await sitMock({ [Q.skipped]: "B" });

      const t = (await gatherEvidence()).get(Q.skipped);
      assert.equal(t?.skipped, 2);
      assert.equal(t?.correct, 1);
      assert.equal(t?.wrong, 0);
    });

    it("averages the time only over the attempts that recorded one", async () => {
      // Six of the ten attempts on `easy` carried 30 seconds; the contest
      // four carried nothing. An average over all ten would read 18s and be
      // wrong about every one of them.
      await calibrateDifficulty({ apply: true, only: ids() });
      const stats = await prisma.questionStats.findUnique({ where: { questionId: Q.easy } });
      assert.equal(stats?.avgSeconds, 30);
    });
  });

  describe("acting on it", () => {
    it("moves a question the data is clear about", async () => {
      // 60% on `easy` so far, which is MEDIUM. Push it clear of the line.
      for (let i = 0; i < 10; i++) await sitMock({ [Q.easy]: "B" });

      const outcome = await calibrateDifficulty({ apply: true, only: ids() });
      const after = await prisma.question.findUnique({
        where: { id: Q.easy },
        select: { difficulty: true, difficultySource: true },
      });
      assert.equal(after?.difficulty, "EASY", "16 of 20 correct is an easy question");
      assert.equal(after?.difficultySource, "CALIBRATED");
      assert.ok(outcome.changes.some((c) => c.questionId === Q.easy && c.rate === 80));
    });

    it("moves a question nobody can do", async () => {
      for (let i = 0; i < 2; i++) await sitMock({ [Q.hard]: "B" });
      for (let i = 0; i < 10; i++) await sitMock({ [Q.hard]: "D" });

      await calibrateDifficulty({ apply: true, only: ids() });
      const after = await prisma.question.findUnique({
        where: { id: Q.hard },
        select: { difficulty: true, difficultySource: true },
      });
      assert.equal(after?.difficulty, "HARD");
      assert.equal(after?.difficultySource, "CALIBRATED");
    });

    it("leaves a question with two attempts exactly where it was", async () => {
      await sitMock({ [Q.thin]: "B" });
      await sitMock({ [Q.thin]: "B" });

      await calibrateDifficulty({ apply: true, only: ids() });
      const after = await prisma.question.findUnique({
        where: { id: Q.thin },
        select: { difficulty: true, difficultySource: true },
      });
      assert.equal(after?.difficulty, "MEDIUM");
      assert.equal(after?.difficultySource, "IMPORTED", "two attempts is not a measurement");

      // But the attempts are still recorded, so the panel can show that the
      // question is being seen and how it is going.
      const stats = await prisma.questionStats.findUnique({ where: { questionId: Q.thin } });
      assert.equal(stats?.answered, 2);
      assert.equal(stats?.correctRate, 100);
      assert.equal(stats?.suggested, null, "not enough evidence to suggest a band");
    });

    it("does not move a question sitting on a threshold", async () => {
      // Seven of ten, which is exactly the easy line. Moving here would flip
      // back on the next pass and keep flipping.
      for (let i = 0; i < 7; i++) await sitMock({ [Q.boundary]: "B" });
      for (let i = 0; i < 3; i++) await sitMock({ [Q.boundary]: "A" });

      await calibrateDifficulty({ apply: true, only: ids() });
      const after = await prisma.question.findUnique({
        where: { id: Q.boundary },
        select: { difficulty: true, difficultySource: true },
      });
      assert.equal(after?.difficulty, "MEDIUM");
      assert.equal(after?.difficultySource, "IMPORTED");

      // The suggestion is still recorded, which is what makes the admin
      // report able to show a question hovering on a boundary.
      const stats = await prisma.questionStats.findUnique({ where: { questionId: Q.boundary } });
      assert.equal(stats?.suggested, "EASY");
      assert.equal(stats?.correctRate, 70);
    });

    it("never overwrites a difficulty a person set", async () => {
      // Marked EASY by an admin; measuring 10%.
      for (let i = 0; i < 10; i++) await sitMock({ [Q.adminSet]: "D" });

      const outcome = await calibrateDifficulty({ apply: true, only: ids() });
      const after = await prisma.question.findUnique({
        where: { id: Q.adminSet },
        select: { difficulty: true, difficultySource: true },
      });
      assert.equal(after?.difficulty, "EASY", "the admin's judgement stands");
      assert.equal(after?.difficultySource, "ADMIN");

      // And the disagreement is reported, because it is the one thing here
      // that genuinely needs a human to look at it.
      const d = outcome.disagreements.find((x) => x.questionId === Q.adminSet);
      assert.ok(d, "a disagreement this large should be surfaced");
      assert.equal(d.admin, "EASY");
      assert.equal(d.suggested, "HARD");
      assert.equal(outcome.adminOverrides >= 1, true);
    });

    it("stamps a band the evidence confirms, even though it did not move", async () => {
      // `confirm` is created HARD and measures HARD. Nothing moves, but the
      // value stops being an importer's default and starts being a fact —
      // and the admin report counts the two separately.
      await makeQuestion("confirm", { difficulty: "HARD" });
      for (let i = 0; i < 9; i++) await sitMock({ [Q.confirm]: "A" });
      await sitMock({ [Q.confirm]: "B" });

      const outcome = await calibrateDifficulty({ apply: true, only: ids() });
      assert.ok(outcome.confirmed >= 1);
      assert.ok(
        !outcome.changes.some((c) => c.questionId === Q.confirm),
        "a confirmation is not a change",
      );

      const after = await prisma.question.findUnique({
        where: { id: Q.confirm },
        select: { difficulty: true, difficultySource: true },
      });
      assert.equal(after?.difficulty, "HARD");
      assert.equal(after?.difficultySource, "CALIBRATED");
    });

    it("does not re-stamp a confirmation that was already recorded", async () => {
      // Otherwise every six-hourly sweep would rewrite the same rows forever.
      const second = await calibrateDifficulty({ apply: true, only: ids() });
      assert.equal(second.confirmed, 0);
    });

    it("confirms nothing an admin set", async () => {
      // `adminSet` measures HARD against a stored EASY, so it is a
      // disagreement rather than a confirmation — but even where an admin's
      // band agrees with the data, the stamp stays ADMIN, because that is
      // what stops the next sweep from moving it.
      const after = await prisma.question.findUnique({
        where: { id: Q.adminSet },
        select: { difficultySource: true },
      });
      assert.equal(after?.difficultySource, "ADMIN");
    });

    it("is idempotent — a second pass changes nothing", async () => {
      const first = await calibrateDifficulty({ apply: true, only: ids() });
      const second = await calibrateDifficulty({ apply: true, only: ids() });
      assert.equal(second.changed, 0, "the first pass already settled every band");
      assert.equal(first.measured, second.measured);
    });

    it("counts each attempt once however many times it runs", async () => {
      const before = await prisma.questionStats.findUnique({ where: { questionId: Q.easy } });
      await calibrateDifficulty({ apply: true, only: ids() });
      const after = await prisma.questionStats.findUnique({ where: { questionId: Q.easy } });
      assert.equal(after?.answered, before?.answered);
      assert.equal(after?.correct, before?.correct);
    });

    it("writes nothing on a dry run", async () => {
      await prisma.question.update({
        where: { id: Q.thin },
        data: { difficulty: "MEDIUM", difficultySource: "IMPORTED" },
      });
      for (let i = 0; i < 10; i++) await sitMock({ [Q.thin]: "B" });

      const dry = await calibrateDifficulty({ apply: false, only: ids() });
      assert.ok(dry.changes.some((c) => c.questionId === Q.thin), "it should report the change");

      const after = await prisma.question.findUnique({
        where: { id: Q.thin },
        select: { difficulty: true },
      });
      assert.equal(after?.difficulty, "MEDIUM", "but not make it");
    });
  });

  describe("drill attempts", () => {
    it("are counted from the stored verdict, not re-marked", async () => {
      // A drill records whether the candidate was right at the moment they
      // answered, against the snapshot they actually saw. Re-marking it
      // against today's question would mis-count any question edited since.
      const uid = await user();
      const drill = await prisma.dailyDrill.create({
        data: {
          userId: uid,
          exam: "SSC_CGL",
          drillDate: istDay(new Date()),
          totalQuestions: 1,
          status: "COMPLETED",
        },
        select: { id: true },
      });
      const dq = await prisma.dailyDrillQuestion.create({
        data: {
          drillId: drill.id,
          questionId: Q.msq,
          position: 1,
          conceptId: "quant/percentage",
          difficultyAtAssignment: "MEDIUM",
          snapshot: { text: "snap" },
          selectionReason: "WEAKNESS",
        },
        select: { id: true },
      });
      await prisma.drillQuestionAttempt.create({
        data: {
          drillQuestionId: dq.id,
          answer: "ZZZ",
          result: "CORRECT",
          timeTakenSeconds: 12,
        },
      });

      const t = (await gatherEvidence()).get(Q.msq);
      // One more correct than the three mock attempts left it with, even
      // though "ZZZ" is not an answer to today's version of the question.
      assert.equal(t?.correct, 2);
    });
  });

  describe("the provisional seed", () => {
    it("estimates a question nobody has judged", async () => {
      const short = await makeQuestion("short", {
        subject: "ENGLISH",
        topic: "Synonyms & Antonyms",
        text: "Select the synonym of CANDID.",
      });
      await seedHeuristicDifficulty(true, ids());
      const after = await prisma.question.findUnique({
        where: { id: short },
        select: { difficulty: true, difficultySource: true },
      });
      assert.equal(after?.difficulty, "EASY");
      assert.equal(after?.difficultySource, "HEURISTIC");
    });

    it("leaves a question already measured alone", async () => {
      // `easy` is CALIBRATED by now. A guess from its wording must not
      // replace twenty real attempts.
      await seedHeuristicDifficulty(true, ids());
      const after = await prisma.question.findUnique({
        where: { id: Q.easy },
        select: { difficulty: true, difficultySource: true },
      });
      assert.equal(after?.difficultySource, "CALIBRATED");
    });

    it("leaves a difficulty somebody already chose alone", async () => {
      // An IMPORTED row that is not MEDIUM predates provenance tracking but
      // was still somebody's reading of the question — better than a guess
      // from its stem.
      const chosen = await makeQuestion("chosen", {
        difficulty: "HARD",
        subject: "ENGLISH",
        topic: "Synonyms & Antonyms",
        text: "Select the synonym of TERSE.",
      });
      await seedHeuristicDifficulty(true, ids());
      const after = await prisma.question.findUnique({
        where: { id: chosen },
        select: { difficulty: true, difficultySource: true },
      });
      assert.equal(after?.difficulty, "HARD", "a short easy-topic stem would have estimated EASY");
      assert.equal(after?.difficultySource, "IMPORTED", "still open to real evidence");
    });
  });
});
